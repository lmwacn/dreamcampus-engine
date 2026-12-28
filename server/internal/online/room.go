package online

import (
	"encoding/json"
	"io"
	"log"
	"sort"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/gorilla/websocket"
)

const (
	messageLimit   = 2048
	snapshotRadius = 100
)

// 同一场景的连接共享帧缓存。协商了 permessage-deflate 时，每份快照只需压缩一次。
func frame(value any) *websocket.PreparedMessage {
	msg, err := websocket.NewPreparedMessage(websocket.TextMessage, encode(value))
	if err != nil {
		panic(err)
	}
	return msg
}

type school struct {
	members map[*peer]bool
	dirty   map[string]bool
	recount bool
}

type peer struct {
	key    saveKey
	game   *school
	socket *websocket.Conn
	out    chan *websocket.PreparedMessage
	done   chan struct{}
	once   sync.Once

	// 加入后的状态只在持有 Server.mu 时修改。
	player
	scene         string
	needsPosition bool
	// 各连接仅有一个读取协程，限额不在房间间共享。
	messages, chats, trips, renames budget
	motion                          motion
}

func (p *peer) stop() {
	p.once.Do(func() { close(p.done) })
}

// 房间锁内不等待网络。发送队列持续积压的连接交给客户端重连。
func (p *peer) send(data *websocket.PreparedMessage) {
	select {
	case p.out <- data:
	default:
		p.stop()
	}
}

func (p *peer) write(stop <-chan struct{}) {
	defer p.socket.Close()
	t := time.NewTicker(10 * time.Second)
	defer t.Stop()
	for {
		select {
		case <-stop:
			p.socket.WriteControl(websocket.CloseMessage,
				websocket.FormatCloseMessage(websocket.CloseGoingAway, "服务重启"), time.Now().Add(time.Second))
			return
		case <-p.done:
			return
		case <-t.C:
			if p.socket.WriteControl(websocket.PingMessage, nil, time.Now().Add(5*time.Second)) != nil {
				return
			}
		case data := <-p.out:
			if p.socket.SetWriteDeadline(time.Now().Add(5*time.Second)) != nil ||
				p.socket.WritePreparedMessage(data) != nil {
				return
			}
		}
	}
}

func (s *Server) servePeer(socket *websocket.Conn, game *school, key saveKey, color string) {
	p := &peer{
		key: key, game: game, socket: socket,
		out: make(chan *websocket.PreparedMessage, 32), done: make(chan struct{}),
		player: player{identity: identity{ID: randomID(12), Color: color}},
	}
	written := make(chan struct{})
	go func() {
		defer close(written)
		p.write(s.stop)
	}()
	socket.SetReadLimit(messageLimit)
	socket.SetPongHandler(func(string) error {
		if p.scene == "" {
			return nil
		}
		return socket.SetReadDeadline(time.Now().Add(30 * time.Second))
	})
	if socket.SetReadDeadline(time.Now().Add(10*time.Second)) == nil {
		s.read(p)
	}
	p.stop()
	if p.scene != "" {
		s.mu.Lock()
		delete(game.members, p)
		game.recount = true
		s.mu.Unlock()
		if err := s.flush(&p.key); err != nil {
			log.Printf("离线存档失败，将保留待写入位置: %v", err)
		}
	}
	<-written
}

func (s *Server) read(p *peer) {
	for {
		kind, stream, err := p.socket.NextReader()
		if err != nil {
			return
		}
		now := time.Now()
		if !p.messages.take(now, 24, 32, 1) {
			// 持续的无效消息也必须计费，防止恶意连接耗尽解析或回复队列。
			return
		}
		// SetReadLimit 针对线上的帧，解压后的正文也必须限制大小。
		data, err := io.ReadAll(io.LimitReader(stream, messageLimit+1))
		if err != nil {
			return
		}
		if len(data) > messageLimit {
			p.socket.WriteControl(websocket.CloseMessage,
				websocket.FormatCloseMessage(websocket.CloseMessageTooBig, "消息超过 2 KiB"), now.Add(time.Second))
			return
		}
		var m packet
		if kind != websocket.TextMessage || !utf8.Valid(data) || json.Unmarshal(data, &m) != nil {
			s.reject(p, m.Type, "请发送有效的 JSON 文本")
			continue
		}
		if problem := s.handle(p, m, now); problem != "" {
			s.reject(p, m.Type, problem)
		} else if m.Type == "join" {
			if p.socket.SetReadDeadline(now.Add(30*time.Second)) != nil {
				return
			}
		}
	}
}

func (s *Server) reject(p *peer, kind, problem string) {
	r := rejection(kind, problem)
	if r.Code == "position" {
		// 本地可能已经换楼、跳转或走远。确认新位置前，不用陈旧坐标收发聊天。
		s.mu.Lock()
		p.needsPosition = true
		s.mu.Unlock()
	}
	p.send(frame(r))
}

func (s *Server) setName(p *peer, m packet, now time.Time) string {
	name, ok := cleanText(m.Name, 12)
	if !ok {
		return "昵称须为 1 至 12 个可见字符"
	}
	if m.Type == "rename" && !p.renames.take(now, .2, 1, 1) {
		return "改名太快，请间隔 5 秒再试"
	}
	if _, err := s.db.Exec(`UPDATE players SET nickname=?,last_seen_at=unixepoch() WHERE id=?`,
		name, p.key.guest); err != nil {
		log.Printf("保存访客昵称失败: %v", err)
		return "暂时无法保存昵称，请稍后重试"
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	p.Name = name
	if m.Type == "rename" {
		p.send(frame(identityReply{Type: "renamed", identity: p.identity}))
		p.game.dirty[p.scene] = true
	}
	return ""
}

func (s *Server) handle(p *peer, m packet, now time.Time) string {
	if p.scene == "" && m.Type != "join" {
		return "请先输入昵称进入校园"
	}
	if m.Type == "rename" {
		return s.setName(p, m, now)
	}
	if m.Type == "chat" {
		if m.Scope != "nearby" && m.Scope != "school" {
			return "请选择附近或全校频道"
		}
		if m.Scene != p.scene || p.needsPosition {
			return "位置尚未同步，请稍后再发送"
		}
		text, ok := cleanText(m.Text, 100)
		if !ok {
			return "消息须为 1 至 100 个可见字符"
		}
		if !p.chats.take(now, 1, 4, 1) {
			return "聊天太快，请稍后再发"
		}
		// 发送者的位置与昵称只能由本连接读协程更新。先落盘再广播，写库不占房间锁。
		body := chat{Type: "chat", Scope: m.Scope, Scene: p.scene, Text: text, identity: p.identity}
		if err := s.saveChat(p.key.school, body, now); err != nil {
			log.Printf("写入聊天调试记录失败: %v", err)
			return "消息未发送，暂时无法保存，请稍后重试"
		}
		msg := frame(body)
		s.mu.Lock()
		defer s.mu.Unlock()
		for other := range p.game.members {
			if m.Scope == "school" || (!other.needsPosition && other.scene == p.scene &&
				distanceSquared(p.pose, other.pose) <= snapshotRadius*snapshotRadius) {
				other.send(msg)
			}
		}
		return ""
	}
	pos, ok := m.position()
	if !ok {
		return "位置、场景或动作无效"
	}
	switch m.Type {
	case "join":
		if p.scene != "" {
			return "已在校园中"
		}
		if problem := s.setName(p, m, now); problem != "" {
			return problem
		}
	case "travel":
		if !p.trips.take(now, 2, 5, 1) {
			return "切换地点太快，请稍后再试"
		}
		p.motion = motion{}
	case "move":
		if m.Scene != p.scene {
			return "请先切换到目标场景"
		}
		if !p.motion.legal(now, p.pose, pos) {
			return "移动速度超过校园限制"
		}
		if !p.needsPosition && p.pose == pos && p.Action == m.Action {
			return ""
		}
	default:
		return "未知消息"
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	p.needsPosition = false
	game := p.game
	if m.Type == "join" {
		occupied := false
		for other := range game.members {
			if other.scene == m.Scene && distanceSquared(pos, other.pose) < .85*.85 {
				occupied = true
				break
			}
		}
		p.send(frame(identityReply{"welcome", occupied, p.identity}))
		game.members[p] = true
		game.recount = true
	} else if p.scene != m.Scene {
		game.dirty[p.scene] = true
	}
	if p.scene != m.Scene || p.pose != pos {
		s.pending[p.key] = location{m.Scene, pos}
	}
	p.scene, p.pose, p.Action = m.Scene, pos, m.Action
	game.dirty[m.Scene] = true
	return ""
}

func distanceSquared(a, b pose) float64 {
	x, y, z := a.X-b.X, a.Y-b.Y, a.Z-b.Z
	return x*x + y*y + z*z
}

func broadcastScene(scene string, peers []*peer, online int) {
	sort.Slice(peers, func(i, j int) bool { return peers[i].ID < peers[j].ID })
	const limit = snapshotRadius * snapshotRadius
	rows := make([]player, 0, len(peers))
	// 若每个人距第一位玩家都不超过 50 米，任意两人就至多相距 100 米。
	// 这时只需扫描一次即可广播，无需两两比较。
	for _, p := range peers {
		if distanceSquared(p.pose, peers[0].pose) > limit/4 {
			break
		}
		rows = append(rows, p.player)
	}
	if len(rows) == len(peers) {
		data := frame(snapshot{"state", scene, online, rows})
		for _, p := range peers {
			p.send(data)
		}
		return
	}
	// 每一位对应排序后的一个连接。只在当前场景、当前帧内复用相同成员列表。
	frames := make(map[string]*websocket.PreparedMessage)
	mask := make([]byte, (len(peers)+7)/8)
	for _, p := range peers {
		clear(mask)
		rows = rows[:0]
		for i, other := range peers {
			if distanceSquared(p.pose, other.pose) <= limit {
				mask[i/8] |= 1 << (i % 8)
				rows = append(rows, other.player)
			}
		}
		data := frames[string(mask)]
		if data == nil {
			data = frame(snapshot{"state", scene, online, rows})
			frames[string(mask)] = data
		}
		p.send(data)
	}
}

// 人数变动时同步同校其他场景的计数。玩家走出范围时，双方都需要收到新的列表。
func (s *Server) broadcast() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, game := range s.games {
		if !game.recount && len(game.dirty) == 0 {
			continue
		}
		rooms := make(map[string][]*peer)
		for p := range game.members {
			if game.recount || game.dirty[p.scene] {
				rooms[p.scene] = append(rooms[p.scene], p)
			}
		}
		for scene, peers := range rooms {
			broadcastScene(scene, peers, len(game.members))
		}
		clear(game.dirty)
		game.recount = false
	}
}
