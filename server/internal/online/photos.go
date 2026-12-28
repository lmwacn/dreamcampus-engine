package online

import (
	"bytes"
	"database/sql"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	_ "image/png"
	"io"
	"log"
	"math"
	"mime/multipart"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/disintegration/imaging"
	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

// 图像与申请状态在同一笔事务里入库，学校网页和 CDN 都不读取原图。
// 审核工具只允许 pending → public。private 从未取得公开授权。
const photoSchema = `
CREATE TABLE IF NOT EXISTS campus_photos (
	id TEXT PRIMARY KEY,
	school_id TEXT NOT NULL, scene_id TEXT NOT NULL,
	x REAL NOT NULL, y REAL NOT NULL, z REAL NOT NULL,
	yaw REAL NOT NULL, pitch REAL NOT NULL,
	pin_x REAL NOT NULL, pin_y REAL NOT NULL,
	year INTEGER NOT NULL, note TEXT NOT NULL,
	status TEXT NOT NULL CHECK(status IN ('private','pending','public')),
	player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
	created_at INTEGER NOT NULL,
	image BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS photo_location ON campus_photos (school_id,scene_id,status,x);
CREATE INDEX IF NOT EXISTS photo_quota ON campus_photos (player_id,created_at);`

const (
	photoBytes = 10 << 20
	photoBody  = photoBytes + (32 << 10)
	photoRange = 20
)

type photoGate struct {
	uploads budget
	active  int
}

type photoSpot struct {
	saveKey
	location
}

// 访客可以同时打开几个标签页。只能选择本人已经入场且位置同步的窗口。
// 容忍最后一次位置上报与弹窗打开的时间差，按服务器实际位置判断可见距离。
func (s *Server) photoSpot(k saveKey, scene string, requested pose) (photoSpot, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var spot photoSpot
	nearest := 5.0 * 5.0
	for p := range s.games[k.school].members {
		if p.key == k && p.scene == scene && !p.needsPosition {
			if d := distanceSquared(p.pose, requested); d <= nearest {
				nearest = d
				spot = photoSpot{k, location{scene, p.pose}}
			}
		}
	}
	return spot, spot.guest != ""
}

func photoNumber(form url.Values, name string, low, high float64) (float64, bool) {
	v, err := strconv.ParseFloat(form.Get(name), 64)
	return v, len(form[name]) == 1 && err == nil && v >= low && v <= high
}

func (s *Server) servePhotos(w http.ResponseWriter, r *http.Request) {
	post := r.Method == http.MethodPost
	if !post && r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET, POST")
		http.Error(w, "仅支持读取和提交照片", http.StatusMethodNotAllowed)
		return
	}
	if ((post || r.Header.Get("Origin") != "") && !sameOrigin(r)) || r.Header.Get("Sec-Fetch-Site") == "cross-site" {
		http.Error(w, "请从本站进入校园", http.StatusForbidden)
		return
	}
	q := r.URL.Query()
	school, scene := q.Get("school"), q.Get("scene")
	x, okX := photoNumber(q, "x", -8192, 8192)
	y, okY := photoNumber(q, "y", -512, 512)
	z, okZ := photoNumber(q, "z", -8192, 8192)
	if s.games[school] == nil || scene == "" || len(q["scene"]) != 1 || len(q["school"]) != 1 || !okX || !okY || !okZ {
		http.Error(w, "请指定有效的学校和地点", http.StatusBadRequest)
		return
	}
	cookie, err := r.Cookie(cookieName)
	if err != nil || len(cookie.Value) != 43 {
		http.Error(w, "请先进入联机校园", http.StatusUnauthorized)
		return
	}
	spot, ok := s.photoSpot(saveKey{guestKey(cookie.Value), school}, scene, pose{X: x, Y: y, Z: z})
	if !ok {
		http.Error(w, "当前地点尚未同步，请重新进入联机校园或稍后再试", http.StatusForbidden)
		return
	}
	if post {
		s.submitPhoto(w, r, spot)
	} else {
		s.viewPhotos(w, r, spot)
	}
}

type photoInfo struct {
	ID       string  `json:"id"`
	URL      string  `json:"url"`
	Year     int     `json:"year"`
	Note     string  `json:"note"`
	Yaw      float64 `json:"yaw"`
	Pitch    float64 `json:"pitch"`
	PinX     float64 `json:"pinX"`
	PinY     float64 `json:"pinY"`
	Distance float64 `json:"distance"`
}

func photoFailure(w http.ResponseWriter, err error) {
	log.Printf("实景照片处理失败: %v", err)
	http.Error(w, "实景照片服务暂时不可用，请稍后重试", http.StatusInternalServerError)
}

func (s *Server) viewPhotos(w http.ResponseWriter, r *http.Request, p photoSpot) {
	// 列表与图片共用权限条件。地址不能用来绕过审核或带到另一校区。
	const visible = ` FROM campus_photos WHERE school_id=?1 AND scene_id=?2 AND status='public'
		AND x BETWEEN ?3-?6 AND ?3+?6 AND `
	const d2 = `((x-?3)*(x-?3)+(y-?4)*(y-?4)+(z-?5)*(z-?5))`
	const nearby = visible + d2 + `<=?6*?6`
	args := []any{p.school, p.Scene, p.X, p.Y, p.Z, photoRange}
	q := r.URL.Query()
	if id := q.Get("id"); id != "" {
		var data []byte
		err := s.db.QueryRowContext(r.Context(), "SELECT image"+nearby+" AND id=?7", append(args, id)...).Scan(&data)
		if errors.Is(err, sql.ErrNoRows) {
			http.NotFound(w, r)
			return
		}
		if err != nil {
			photoFailure(w, err)
			return
		}
		w.Header().Set("Content-Type", "image/jpeg")
		w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
		if _, err := w.Write(data); err != nil {
			log.Printf("实景照片未送达: %v", err)
		}
		return
	}
	rows, err := s.db.QueryContext(r.Context(), `SELECT id,year,note,yaw,pitch,pin_x,pin_y,`+d2+` AS distance2`+nearby+
		` ORDER BY distance2,created_at DESC,id LIMIT 12`, args...)
	if err != nil {
		photoFailure(w, err)
		return
	}
	defer rows.Close()
	list := make([]photoInfo, 0, 12)
	imageQuery := url.Values{"school": {p.school}, "scene": {p.Scene}, "x": {q.Get("x")}, "y": {q.Get("y")}, "z": {q.Get("z")}}
	for rows.Next() {
		var v photoInfo
		if err := rows.Scan(&v.ID, &v.Year, &v.Note, &v.Yaw, &v.Pitch, &v.PinX, &v.PinY, &v.Distance); err != nil {
			photoFailure(w, err)
			return
		}
		v.Distance = math.Sqrt(v.Distance)
		imageQuery.Set("id", v.ID)
		v.URL = "/api/photos?" + imageQuery.Encode()
		list = append(list, v)
	}
	if err := rows.Err(); err != nil {
		photoFailure(w, err)
		return
	}
	writeJSON(w, map[string]any{"photos": list})
}

func (s *Server) submitPhoto(w http.ResponseWriter, r *http.Request, p photoSpot) {
	s.mu.Lock()
	allowed := s.photos.active < 2 && s.photos.uploads.take(time.Now(), 1, 6, 1)
	if allowed {
		s.photos.active++
	}
	s.mu.Unlock()
	if !allowed {
		http.Error(w, "照片上传繁忙，请稍后重试", http.StatusTooManyRequests)
		return
	}
	defer func() { s.mu.Lock(); s.photos.active--; s.mu.Unlock() }()
	// 只约束上传请求体，不改变长连接的读写超时。
	if err := http.NewResponseController(w).SetReadDeadline(time.Now().Add(time.Minute)); err != nil && !errors.Is(err, http.ErrNotSupported) {
		photoFailure(w, err)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, photoBody)
	if err := r.ParseMultipartForm(photoBody); err != nil {
		var limit *http.MaxBytesError
		if errors.As(err, &limit) {
			http.Error(w, "照片不能超过 10 MB", http.StatusRequestEntityTooLarge)
		} else {
			http.Error(w, "无法读取上传表单", http.StatusBadRequest)
		}
		return
	}
	form := r.MultipartForm
	defer form.RemoveAll()
	if len(form.File) != 1 || len(form.File["file"]) != 1 {
		http.Error(w, "请选择一张实景照片", http.StatusBadRequest)
		return
	}
	meta, status, err := parsePhoto(form.Value)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	file := form.File["file"][0]
	if file.Size > photoBytes {
		http.Error(w, "照片不能超过 10 MB", http.StatusRequestEntityTooLarge)
		return
	}
	data, err := normalizePhoto(file)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	// 单条语句原子检查访客的日配额，防止多标签页同时上传绕过限制。
	id := randomID(16)
	result, err := s.db.ExecContext(r.Context(), `
		INSERT INTO campus_photos(id,school_id,scene_id,x,y,z,yaw,pitch,pin_x,pin_y,year,note,status,player_id,created_at,image)
		SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,unixepoch(),?
		WHERE (SELECT count(*) FROM campus_photos WHERE player_id=? AND created_at>unixepoch()-86400)<20`,
		id, p.school, p.Scene, p.X, p.Y, p.Z, meta.Yaw, meta.Pitch, meta.PinX, meta.PinY, meta.Year, meta.Note, status, p.guest, data, p.guest)
	if err != nil {
		photoFailure(w, err)
		return
	}
	n, err := result.RowsAffected()
	if err != nil {
		photoFailure(w, err)
		return
	}
	if n == 0 {
		http.Error(w, "每位访客 24 小时内最多提交 20 张照片", http.StatusTooManyRequests)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusCreated)
	writeJSON(w, map[string]string{"id": id, "status": status})
}

func parsePhoto(f url.Values) (photoInfo, string, error) {
	var v photoInfo
	for k, values := range f {
		switch k {
		case "yaw", "pitch", "pinX", "pinY", "year", "note", "share":
		default:
			return v, "", errors.New("含未知的照片字段")
		}
		if len(values) != 1 {
			return v, "", errors.New("含重复的照片字段")
		}
	}
	var okYaw, okPitch, okX, okY bool
	v.Yaw, okYaw = photoNumber(f, "yaw", -1e6, 1e6)
	v.Pitch, okPitch = photoNumber(f, "pitch", -math.Pi/2-.001, math.Pi/2+.001)
	v.PinX, okX = photoNumber(f, "pinX", 0, 1)
	v.PinY, okY = photoNumber(f, "pinY", 0, 1)
	if !okYaw || !okPitch || !okX || !okY {
		return v, "", errors.New("请确认拍摄方向和位置标记")
	}
	if y := f.Get("year"); y != "" {
		year, err := strconv.Atoi(y)
		if err != nil || year < 1900 || year > time.Now().Year() {
			return v, "", errors.New("拍摄年份无效")
		}
		v.Year = year
	}
	if note := strings.TrimSpace(f.Get("note")); note != "" {
		note = strings.NewReplacer("\r\n", " ", "\r", " ", "\n", " ").Replace(note)
		text, ok := cleanText(note, 200)
		if !ok || !utf8.ValidString(text) {
			return v, "", errors.New("照片说明须为 200 个字以内的可见文字")
		}
		v.Note = text
	}
	switch f.Get("share") {
	case "", "false":
		return v, "private", nil
	case "true":
		return v, "pending", nil
	default:
		return v, "", errors.New("公开选项无效")
	}
}

// 先检查实际格式和像素数再解码。JPEG 自动转正后统一重编码，舍弃原文件名、EXIF、GPS 和附加块。
func normalizePhoto(file *multipart.FileHeader) ([]byte, error) {
	f, err := file.Open()
	if err != nil {
		return nil, errors.New("无法打开照片")
	}
	defer f.Close()
	// 仅把本服务接受的格式交给解码器，避免调用依赖包额外注册的解析器。
	var head [16]byte
	if _, err := io.ReadFull(f, head[:]); err != nil {
		return nil, errors.New("照片内容不完整，请重新选择")
	}
	switch http.DetectContentType(head[:]) {
	case "image/jpeg", "image/png", "image/webp":
	default:
		return nil, errors.New("仅支持 JPEG、PNG 或 WebP 照片")
	}
	conf, format, err := image.DecodeConfig(io.NewSectionReader(f, 0, file.Size))
	if err != nil || (format != "png" && format != "jpeg" && format != "webp") {
		return nil, errors.New("请选择可读取的 JPEG、PNG 或 WebP 照片")
	}
	if conf.Width < 1 || conf.Height < 1 || conf.Width > 12000 || conf.Height > 12000 || conf.Width*conf.Height > 24_000_000 {
		return nil, errors.New("照片需在 2400 万像素以内，单边不超过 12000 像素")
	}
	if _, err = f.Seek(0, io.SeekStart); err != nil {
		return nil, errors.New("无法读取照片")
	}
	src, err := imaging.Decode(f, imaging.AutoOrientation(true))
	if err != nil {
		return nil, errors.New("照片内容不完整，请重新选择")
	}
	w, h := src.Bounds().Dx(), src.Bounds().Dy()
	if max(w, h) > 2048 {
		scale := 2048.0 / float64(max(w, h))
		w, h = max(1, int(math.Round(float64(w)*scale))), max(1, int(math.Round(float64(h)*scale)))
	}
	dst := image.NewRGBA(image.Rect(0, 0, w, h))
	draw.Draw(dst, dst.Bounds(), image.White, image.Point{}, draw.Src)
	draw.ApproxBiLinear.Scale(dst, dst.Bounds(), src, src.Bounds(), draw.Over, nil)
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, dst, &jpeg.Options{Quality: 88}); err != nil {
		return nil, fmt.Errorf("照片转码失败: %w", err)
	}
	return buf.Bytes(), nil
}
