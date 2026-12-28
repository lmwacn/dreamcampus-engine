// Package online 负责校园访客、实时房间和 SQLite 存档。
// HTTP 与 WebSocket 在同源下工作，供单个 Go 进程挂到 /api/。
package online

import (
	"database/sql"
	"errors"
	"log"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

const (
	cookieName = "campus_guest"
	guestLife  = 365 * 24 * 3600
)

type Server struct {
	db      *sql.DB
	saving  sync.Mutex
	mu      sync.Mutex
	games   map[string]*school
	pending map[saveKey]location
	guests  budget
	photos  photoGate
	stop    chan struct{}
	wg      sync.WaitGroup
	once    sync.Once
	err     error
}

func Open(dbPath string, schoolIDs []string) (*Server, error) {
	db, err := openDB(dbPath)
	if err != nil {
		return nil, err
	}
	s := &Server{
		db:      db,
		games:   make(map[string]*school),
		pending: make(map[saveKey]location),
		stop:    make(chan struct{}),
	}
	if err := s.pruneChat(time.Now()); err != nil {
		return nil, errors.Join(err, db.Close())
	}
	if _, err := db.Exec(photoSchema); err != nil {
		return nil, errors.Join(err, db.Close())
	}
	for _, name := range schoolIDs {
		s.games[name] = &school{members: make(map[*peer]bool), dirty: make(map[string]bool)}
	}
	s.wg.Go(func() { s.periodic(100*time.Millisecond, s.broadcast) })
	s.wg.Go(func() {
		s.periodic(30*time.Second, func() {
			if err := s.flush(nil); err != nil {
				log.Printf("保存漫游位置失败，将保留待写入位置: %v", err)
			}
			if err := s.pruneChat(time.Now()); err != nil {
				log.Printf("清理过期聊天调试记录失败，下次将重试: %v", err)
			}
		})
	})
	return s, nil
}

func (s *Server) periodic(interval time.Duration, tick func()) {
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-s.stop:
			return
		case <-t.C:
			tick()
		}
	}
}

// Close 也负责释放已被 HTTP 劫持的 WebSocket，最后一次保存失败时返回错误。
func (s *Server) Close() error {
	s.once.Do(func() {
		s.mu.Lock()
		close(s.stop)
		s.mu.Unlock()
		s.wg.Wait()
		s.err = errors.Join(s.flush(nil), s.db.Close())
	})
	return s.err
}

// 本机反代须覆盖 X-Forwarded-Proto 并保留带端口的原始 Host。
func secure(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	return err == nil && net.ParseIP(host).IsLoopback() && r.Header.Get("X-Forwarded-Proto") == "https"
}

func sameOrigin(r *http.Request) bool {
	o, err := url.Parse(r.Header.Get("Origin"))
	if err != nil || o.User != nil || o.Path != "" || o.RawQuery != "" || o.Fragment != "" {
		return false
	}
	scheme := "http"
	if secure(r) {
		scheme = "https"
	}
	return o.Scheme == scheme && strings.EqualFold(o.Host, r.Host)
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	select {
	case <-s.stop:
		s.mu.Unlock()
		http.Error(w, "服务正在停止", http.StatusServiceUnavailable)
		return
	default:
		s.wg.Add(1)
		s.mu.Unlock()
	}
	defer s.wg.Done()
	w.Header().Set("Cache-Control", "no-store")
	if r.URL.Path == "/api/photos" {
		s.servePhotos(w, r)
		return
	}
	if r.URL.Path != "/api/session" && r.URL.Path != "/api/ws" && r.URL.Path != "/api/online" {
		http.NotFound(w, r)
		return
	}
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		http.Error(w, "仅支持 GET", http.StatusMethodNotAllowed)
		return
	}
	ws := r.URL.Path == "/api/ws"
	if ((ws || r.Header.Get("Origin") != "") && !sameOrigin(r)) || r.Header.Get("Sec-Fetch-Site") == "cross-site" {
		http.Error(w, "请从本站进入校园", http.StatusForbidden)
		return
	}
	if r.URL.Path == "/api/online" {
		counts := make(map[string]int, len(s.games))
		s.mu.Lock()
		for name, game := range s.games {
			counts[name] = len(game.members)
		}
		s.mu.Unlock()
		writeJSON(w, counts)
		return
	}
	k := saveKey{school: r.URL.Query().Get("school")}
	game, ok := s.games[k.school]
	if !ok {
		http.Error(w, "未知学校", http.StatusBadRequest)
		return
	}
	var p profile
	err := sql.ErrNoRows
	if cookie, e := r.Cookie(cookieName); e == nil && len(cookie.Value) == 43 {
		k.guest = guestKey(cookie.Value)
		p, err = s.load(k)
	}
	if errors.Is(err, sql.ErrNoRows) {
		if ws {
			http.Error(w, "请先建立访客会话", http.StatusUnauthorized)
			return
		}
		s.mu.Lock()
		allowed := s.guests.take(time.Now(), 30, 128, 1)
		s.mu.Unlock()
		if !allowed {
			http.Error(w, "新访客过多，请稍后再试", http.StatusTooManyRequests)
			return
		}
		var token string
		p, token, err = s.newGuest()
		if err == nil {
			http.SetCookie(w, &http.Cookie{
				Name: cookieName, Value: token, Path: "/api", HttpOnly: true, Secure: secure(r),
				SameSite: http.SameSiteStrictMode, MaxAge: guestLife,
			})
		}
	}
	if err != nil {
		log.Printf("读取校园访客存档失败: %v", err)
		http.Error(w, "无法读取访客存档", http.StatusInternalServerError)
		return
	}
	if ws {
		upgrader := websocket.Upgrader{HandshakeTimeout: 5 * time.Second, CheckOrigin: sameOrigin, EnableCompression: true}
		socket, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return // Upgrade 已经将具体的握手错误写到 HTTP 响应。
		}
		s.servePeer(socket, game, k, p.Color)
		return
	}
	s.mu.Lock()
	p.Online = len(game.members)
	s.mu.Unlock()
	p.ServerTime = time.Now().UnixMilli()
	writeJSON(w, p)
}

func writeJSON(w http.ResponseWriter, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if _, err := w.Write(encode(value)); err != nil {
		log.Printf("联机响应未送达: %v", err)
	}
}
