package online

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

type fixture struct {
	*Server
	url string
}

func serve(t *testing.T, db string) *fixture {
	t.Helper()
	s, err := Open(db, []string{"north", "south", "west"})
	if err != nil {
		t.Fatal(err)
	}
	h := httptest.NewServer(s)
	t.Cleanup(func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
		h.Close()
	})
	return &fixture{s, h.URL}
}

func (f *fixture) session(t *testing.T, school string, cookie *http.Cookie) (profile, *http.Cookie) {
	t.Helper()
	req, err := http.NewRequest("GET", f.url+"/api/session?school="+school, nil)
	if err != nil {
		t.Fatal(err)
	}
	if cookie != nil {
		req.AddCookie(cookie)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != 200 || res.Header.Get("Cache-Control") != "no-store" {
		t.Fatal(res.Status)
	}
	var p profile
	if err := json.NewDecoder(res.Body).Decode(&p); err != nil {
		t.Fatal(err)
	}
	if cookie == nil {
		if len(res.Cookies()) != 1 {
			t.Fatal("未收到访客凭证")
		}
		cookie = res.Cookies()[0]
	}
	return p, cookie
}

func (f *fixture) counts(t *testing.T) map[string]int {
	t.Helper()
	res, err := http.Get(f.url + "/api/online")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var counts map[string]int
	if err := json.NewDecoder(res.Body).Decode(&counts); err != nil {
		t.Fatal(err)
	}
	if len(counts) != 3 || len(res.Cookies()) != 0 {
		t.Fatal(counts, len(res.Cookies()))
	}
	return counts
}

func (f *fixture) connect(t *testing.T, school string, cookie *http.Cookie) *websocket.Conn {
	t.Helper()
	return f.dial(t, websocket.DefaultDialer, school, cookie)
}

func (f *fixture) dial(t *testing.T, dialer *websocket.Dialer, school string, cookie *http.Cookie) *websocket.Conn {
	t.Helper()
	headers := http.Header{"Origin": {f.url}, "Cookie": {cookie.Name + "=" + cookie.Value}}
	socket, _, err := dialer.Dial("ws"+strings.TrimPrefix(f.url, "http")+"/api/ws?school="+school, headers)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { socket.Close() })
	return socket
}

func message(kind, name, scene string, x float64) packet {
	return packet{Type: kind, Name: name, Scene: scene, Action: "idle", X: &x, Y: new(float64),
		Z: new(float64), Yaw: new(float64), Pitch: new(float64), Flying: new(bool)}
}

func send(t *testing.T, c *websocket.Conn, m any) {
	t.Helper()
	if err := c.WriteJSON(m); err != nil {
		t.Fatal(err)
	}
}

type received struct {
	snapshot
	identity
	Scope    string `json:"scope"`
	Text     string `json:"text"`
	Message  string `json:"message"`
	Code     string `json:"code"`
	Occupied bool   `json:"occupied"`
}

// 允许略过较早的状态帧，但不允许忽略泄露到其他场景的聊天或失败响应。
func expect(t *testing.T, c *websocket.Conn, kind string, check func(received) bool) received {
	t.Helper()
	if err := c.SetReadDeadline(time.Now().Add(4 * time.Second)); err != nil {
		t.Fatal(err)
	}
	for {
		var got received
		if err := c.ReadJSON(&got); err != nil {
			t.Fatalf("等待 %s 失败: %v", kind, err)
		}
		if got.Type == kind && (check == nil || check(got)) {
			return got
		}
		if got.Type != "state" {
			t.Fatalf("期待 %s，收到 %+v", kind, got)
		}
	}
}

func enter(t *testing.T, c *websocket.Conn, name, scene string, x float64) received {
	t.Helper()
	send(t, c, message("join", name, scene, x))
	w := expect(t, c, "welcome", nil)
	if w.ID == "" || w.Name != strings.TrimSpace(name) || !strings.HasPrefix(w.Color, "#") {
		t.Fatal(w)
	}
	return w
}

func TestSessionAndOrigin(t *testing.T) {
	f := serve(t, ":memory:")
	counts := f.counts(t)
	if counts["north"] != 0 || counts["west"] != 0 || counts["south"] != 0 {
		t.Fatal(counts)
	}
	var n int
	if err := f.db.QueryRow("SELECT count(*) FROM players").Scan(&n); err != nil || n != 0 {
		t.Fatal("首页不应创建访客", n, err)
	}
	start := time.Now().UnixMilli()
	p, cookie := f.session(t, "north", nil)
	if p.ServerTime < start || p.ServerTime > time.Now().UnixMilli() {
		t.Fatal("会话须返回 Unix 毫秒时钟", p.ServerTime)
	}
	if p.Name != "" || p.Saved != nil || p.Online != 0 || len(p.Color) != 7 ||
		!cookie.HttpOnly || cookie.SameSite != http.SameSiteStrictMode || cookie.Path != "/api" || cookie.MaxAge <= 0 {
		t.Fatal("新访客凭证或资料错误")
	}
	for _, tc := range []struct {
		method, path, origin string
		code                 int
	}{
		{"GET", "/api/ws?school=north", "", 403},
		{"GET", "/api/ws?school=north", f.url + ".invalid", 403},
		{"GET", "/api/ws?school=north", "null", 403},
		{"GET", "/api/ws?school=north", f.url, 401},
		{"GET", "/api/session?school=north", "https://elsewhere.example", 403},
		{"GET", "/api/session?school=unknown", "", 400},
		{"GET", "/api/other", "", 404},
		{"GET", "/api/chat?school=north", f.url, 404},
		{"GET", "/api/history?school=north", f.url, 404},
		{"POST", "/api/session?school=north", f.url, 405},
	} {
		r, err := http.NewRequest(tc.method, f.url+tc.path, nil)
		if err != nil {
			t.Fatal(err)
		}
		if tc.origin != "" {
			r.Header.Set("Origin", tc.origin)
		}
		res, err := http.DefaultClient.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != tc.code {
			t.Errorf("%v，得到 %s", tc, res.Status)
		}
	}
	req := httptest.NewRequest("GET", "http://campus.local/api/session?school=north", nil)
	req.Header.Set("X-Forwarded-Proto", "https")
	req.RemoteAddr = "127.0.0.1:45888"
	recorder := httptest.NewRecorder()
	f.ServeHTTP(recorder, req)
	if !recorder.Result().Cookies()[0].Secure {
		t.Fatal("本机 HTTPS 反代须发送 Secure 凭证")
	}
}

func TestRoomsActionsAndNearbyChat(t *testing.T) {
	f := serve(t, ":memory:")
	_, guest := f.session(t, "north", nil)
	a, b := f.connect(t, "north", guest), f.connect(t, "north", guest)
	wa := enter(t, a, " 小明 ", "main/walk", 0)
	wb := enter(t, b, "小明分身", "main/walk", .25)
	if wa.Occupied || !wb.Occupied || wa.ID == wb.ID || wa.ID == guest.Value || wa.Color != wb.Color {
		t.Fatal("同浏览器多个标签必须拥有独立的连接 ID 和出生点冲突判断")
	}
	send(t, b, message("travel", "", "main/walk", 1.5))
	connect := func(school, name, scene string, x float64) *websocket.Conn {
		_, token := f.session(t, school, nil)
		c := f.connect(t, school, token)
		enter(t, c, name, scene, x)
		return c
	}
	other := connect("west", "异校", "main/walk", 0)
	inside := connect("north", "室内", "main/inside/box-1/2", 30)
	far := connect("north", "远处", "main/walk", 100.01)
	if counts := f.counts(t); counts["north"] != 4 || counts["west"] != 1 {
		t.Fatal(counts)
	}
	expect(t, a, "state", func(m received) bool {
		return m.Online == 4 && m.Scene == "main/walk" && len(m.Players) == 2
	})
	expect(t, inside, "state", func(m received) bool {
		return m.Online == 4 && len(m.Players) == 1 && m.Players[0].Name == "室内"
	})
	pose := message("move", "", "main/walk", .1)
	pose.Action = "wave"
	send(t, a, pose)
	expect(t, b, "state", func(m received) bool {
		for _, p := range m.Players {
			if p.ID == wa.ID && p.Action == "wave" && p.X == .1 {
				return true
			}
		}
		return false
	})
	send(t, a, message("move", "", "main/walk", 0))
	send(t, a, map[string]string{"type": "chat", "scope": "nearby", "scene": "main/walk", "name": "冒名", "id": wb.ID, "text": "  你好 <朋友>！  "})
	for _, c := range []*websocket.Conn{a, b} {
		m := expect(t, c, "chat", nil)
		if m.Scope != "nearby" || m.Name != wa.Name || m.ID != wa.ID || m.Text != "你好 <朋友>！" || m.Scene != "main/walk" {
			t.Fatal(m)
		}
	}
	for c, scene := range map[*websocket.Conn]string{other: "main/walk", far: "main/walk", inside: "main/inside/box-1/2"} {
		send(t, c, map[string]string{"type": "chat", "scope": "nearby", "scene": scene, "text": "本地回显"})
		if m := expect(t, c, "chat", nil); m.Text != "本地回显" {
			t.Fatal("聊天越界", m)
		}
	}
	// 远处玩家距离 b 不到 100 米，b 应收到其回显。
	expect(t, b, "chat", nil)
	send(t, a, packet{Type: "chat", Scope: "school", Scene: "main/walk", Text: "全校集合"})
	for _, c := range []*websocket.Conn{a, b, far, inside} {
		got := expect(t, c, "chat", nil)
		if got.Scope != "school" || got.Text != "全校集合" || got.ID != wa.ID {
			t.Fatal("全校消息须送达同校所有场景", got)
		}
	}
	send(t, other, packet{Type: "chat", Scope: "school", Scene: "main/walk", Text: "异校回显"})
	if got := expect(t, other, "chat", nil); got.Text != "异校回显" {
		t.Fatal("全校消息泄露到其他学校", got)
	}
	trip := message("travel", "", "main/inside/box-1/2", 123)
	trip.Action = "sit"
	send(t, a, trip)
	expect(t, inside, "state", func(m received) bool {
		for _, p := range m.Players {
			if p.ID == wa.ID && p.Action == "sit" && p.X == 123 {
				return true
			}
		}
		return false
	})
	expect(t, b, "state", func(m received) bool { return m.Online == 4 && len(m.Players) == 2 })
	a.Close()
	expect(t, b, "state", func(m received) bool { return m.Online == 3 })
}

func TestValidationAndLimits(t *testing.T) {
	f := serve(t, ":memory:")
	_, guest := f.session(t, "south", nil)
	c := f.connect(t, "south", guest)
	bad := func(msg any) {
		t.Helper()
		send(t, c, msg)
		got := expect(t, c, "error", nil)
		if got.Message == "" {
			t.Fatal("缺少具体错误")
		}
		m, typed := msg.(packet)
		if typed && (m.Type == "move" || m.Type == "travel") != (got.Code == "position") {
			t.Fatal("位置错误应指示客户端重新校正", got)
		}
		if fields, ok := msg.(map[string]string); ok && fields["type"] == "chat" && got.Code != "chat" {
			t.Fatal("聊天错误应指示客户端保留草稿", got)
		}
	}
	bad(message("move", "", "main/outside", 0))
	for _, name := range []string{"   ", "夹\n断", "你好\u202e", strings.Repeat("甲", 13)} {
		bad(message("join", name, "main/outside", 0))
	}
	enter(t, c, strings.Repeat("同", 12), "main/outside", 0)
	bad(message("join", "重复", "main/outside", 0))
	bad(message("move", "", "main/outside", 90))
	bad(message("move", "", "main/inside", 0))
	bad(message("travel", "", "main/inside", 9999))
	bad(message("travel", "", "main/../inside", 0))
	bad(map[string]string{"type": "move", "scene": "main/outside", "action": "idle"})
	send(t, c, message("move", "", "main/outside", 0))
	bad(map[string]string{"type": "chat", "scene": "main/outside", "text": "没有频道"})
	bad(map[string]string{"type": "chat", "scope": "all", "scene": "main/outside", "text": "未知频道"})
	bad(map[string]string{"type": "chat", "scope": "nearby", "scene": "main/outside", "text": strings.Repeat("字", 101)})
	bad(map[string]string{"type": "chat", "scope": "nearby", "scene": "main/outside", "text": "今天\u200b见"})
	for i := range 4 {
		scope := []string{"nearby", "school"}[i%2]
		send(t, c, map[string]string{"type": "chat", "scope": scope, "scene": "main/outside", "text": fmt.Sprintf("消息 %d", i)})
		expect(t, c, "chat", nil)
	}
	bad(map[string]string{"type": "chat", "scope": "nearby", "scene": "main/outside", "text": "过快"})
	bad(message("unknown", "", "main/outside", 0))
	expectPose := message("move", "", "main/outside", .18)
	expectPose.Action = "run"
	send(t, c, expectPose)
	expect(t, c, "state", func(m received) bool {
		return len(m.Players) == 1 && m.Players[0].X == .18 && m.Players[0].Action == "run"
	})
}

func TestSaveAcrossSchoolsAndRestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "漫游存档", "测试 #1.db")
	f := serve(t, path)
	_, guest := f.session(t, "north", nil)
	c := f.connect(t, "north", guest)
	w := enter(t, c, "校友", "east/walk", -12)
	if err := f.flush(nil); err != nil {
		t.Fatal(err)
	}
	p, _ := f.session(t, "north", guest)
	if p.Saved == nil || p.Saved.X != -12 || p.Saved.Flying || p.Saved.Pitch != 0 {
		t.Fatal(p)
	}
	next := message("travel", "", "west/sky", 67)
	*next.Flying, *next.Y, *next.Pitch, *next.Yaw, next.Action = true, 40, -.12, .23, "fly"
	send(t, c, next)
	expect(t, c, "state", func(m received) bool { return m.Scene == "west/sky" })
	p, _ = f.session(t, "north", guest)
	if p.Saved == nil || p.Saved.Scene != "west/sky" {
		t.Fatal("刷新时须读取尚未批量落盘的位置", p)
	}
	p, _ = f.session(t, "west", guest)
	if p.Saved != nil || p.Name != "校友" || p.Color != w.Color {
		t.Fatal(p)
	}
	second := f.connect(t, "west", guest)
	enter(t, second, "校友", "main/outside", 0)
	c.Close()
	expect(t, second, "state", nil)
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	restarted := serve(t, path)
	p, _ = restarted.session(t, "north", guest)
	if p.Online != 0 || p.Saved == nil || p.Saved.Scene != "west/sky" || !p.Saved.Flying ||
		p.Saved.Yaw != .23 || p.Saved.Pitch != -.12 || p.Saved.Y != 40 || p.Saved.X != 67 || p.Name != "校友" || p.Color != w.Color {
		t.Fatal("停服重启后存档错误", p)
	}
	req, _ := http.NewRequest("GET", restarted.url+"/api/session?school=west", nil)
	req.AddCookie(guest)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	for _, field := range []string{`"scene":"main/outside"`, `"flying":false`, `"x":0`, `"y":0`, `"z":0`, `"pitch":0`, `"yaw":0`} {
		if !strings.Contains(string(body), field) {
			t.Fatal(field, string(body))
		}
	}
	if strings.Contains(string(body), guest.Value) || strings.Contains(string(body), guestKey(guest.Value)) {
		t.Fatal("JSON 响应中不应含访客凭证或存档键")
	}
}

func TestCompressedLimitAndBadMessage(t *testing.T) {
	f := serve(t, ":memory:")
	_, guest := f.session(t, "north", nil)
	c := f.dial(t, &websocket.Dialer{EnableCompression: true}, "north", guest)
	enter(t, c, "校友", "west/outside", 0)
	if err := c.WriteMessage(websocket.TextMessage, []byte("{")); err != nil {
		t.Fatal(err)
	}
	expect(t, c, "error", nil)
	send(t, c, map[string]string{"type": "chat", "scope": "nearby", "scene": "west/outside", "text": strings.Repeat("a", 32<<10)})
	for {
		_, _, err := c.ReadMessage()
		if err != nil {
			if !websocket.IsCloseError(err, websocket.CloseMessageTooBig) {
				t.Fatal(err)
			}
			return
		}
	}
}

func TestRetryFailedSave(t *testing.T) {
	f := serve(t, ":memory:")
	_, guest := f.session(t, "north", nil)
	c := f.connect(t, "north", guest)
	enter(t, c, "校友", "east/outside", 9)
	if _, err := f.db.Exec(`CREATE TRIGGER test_fail BEFORE INSERT ON player_positions
		BEGIN SELECT RAISE(ABORT, '测试写入失败'); END`); err != nil {
		t.Fatal(err)
	}
	if err := f.flush(nil); err == nil {
		t.Fatal("存档错误必须返回")
	}
	p, _ := f.session(t, "north", guest)
	if p.Saved == nil || p.Saved.X != 9 {
		t.Fatal("数据库故障时不可丢弃尚未写入的位置")
	}
	if _, err := f.db.Exec("DROP TRIGGER test_fail"); err != nil {
		t.Fatal(err)
	}
	if err := f.flush(nil); err != nil {
		t.Fatal(err)
	}
	var x float64
	if err := f.db.QueryRow("SELECT x FROM player_positions").Scan(&x); err != nil || x != 9 {
		t.Fatal(x, err)
	}
}

func TestMotionBudget(t *testing.T) {
	now := time.Now()
	for _, flying := range []bool{false, true} {
		var tracker motion
		from := pose{Flying: flying}
		for i := range 50 {
			to := from
			if flying {
				to.X += 1.97
				to.Y += 2.2
			} else {
				to.X += .96
			}
			if !tracker.legal(now.Add(time.Duration(i)*100*time.Millisecond), from, to) {
				t.Fatal("正常奔跑和飞行应合法", i, flying)
			}
			from = to
		}
		to := from
		to.Y += 128
		if tracker.legal(now.Add(5*time.Second), from, to) {
			t.Fatal("禁止仅凭 move 瞬移到高处")
		}
	}
}

func TestChatRequiresConfirmedLocation(t *testing.T) {
	f := serve(t, ":memory:")
	_, guest := f.session(t, "north", nil)
	a, b := f.connect(t, "north", guest), f.connect(t, "north", guest)
	const from, to = "main/outside", "main/inside/room/1"
	enter(t, a, "小甲", from, 0)
	enter(t, b, "小乙", from, 1)
	rejectChat := func(scene string) {
		t.Helper()
		m := map[string]string{"type": "chat", "scope": "nearby", "text": "不应发送"}
		if scene != "" {
			m["scene"] = scene
		}
		send(t, a, m)
		if got := expect(t, a, "error", nil); got.Code != "chat" {
			t.Fatal(got)
		}
	}
	rejectChat("")
	rejectChat(to)
	for _, bad := range []packet{
		message("move", "", from, 90),
		message("travel", "", to, 9999),
	} {
		send(t, a, bad)
		if got := expect(t, a, "error", nil); got.Code != "position" {
			t.Fatal(got)
		}
		rejectChat(from)
		rejectChat(to)
		send(t, b, map[string]string{"type": "chat", "scope": "nearby", "scene": from, "text": "只在原地"})
		expect(t, b, "chat", nil)
		// 同一坐标也算一次确认，位置拒绝后不能永久禁止聊天。
		send(t, a, message(bad.Type, "", from, 0))
		send(t, a, map[string]string{"type": "chat", "scope": "nearby", "scene": from, "text": "已恢复"})
		for _, c := range []*websocket.Conn{a, b} {
			if got := expect(t, c, "chat", nil); got.Text != "已恢复" {
				t.Fatal("位置未确认时不应收发旧地点的消息", got)
			}
		}
	}
}

func TestRenameInPlace(t *testing.T) {
	f := serve(t, ":memory:")
	_, guest := f.session(t, "west", nil)
	_, neighbour := f.session(t, "west", nil)
	a, b := f.connect(t, "west", guest), f.connect(t, "west", neighbour)
	const scene = "main/outside"
	before := enter(t, a, "原名", scene, 12)
	enter(t, b, "邻居", scene, 15)
	expect(t, b, "state", func(m received) bool { return m.Online == 2 })
	badName := func(name string) {
		t.Helper()
		send(t, a, map[string]string{"type": "rename", "name": name})
		if got := expect(t, a, "error", nil); got.Code != "name" || got.Message == "" {
			t.Fatal(got)
		}
	}
	badName(strings.Repeat("字", 13))
	send(t, a, map[string]string{"type": "rename", "name": "  新名字  "})
	updated := expect(t, a, "renamed", nil)
	if updated.ID != before.ID || updated.Color != before.Color || updated.Name != "新名字" {
		t.Fatal(updated)
	}
	for _, c := range []*websocket.Conn{a, b} {
		expect(t, c, "state", func(m received) bool {
			for _, row := range m.Players {
				if row.ID == before.ID && row.Name == "新名字" && row.X == 12 && row.Color == before.Color && m.Online == 2 {
					return true
				}
			}
			return false
		})
	}
	badName("过于频繁")
	p, _ := f.session(t, "west", guest)
	if p.Name != "新名字" || p.Online != 2 {
		t.Fatal(p)
	}
	send(t, a, map[string]string{"type": "chat", "scope": "nearby", "scene": scene, "text": "仍在线"})
	for _, c := range []*websocket.Conn{a, b} {
		if m := expect(t, c, "chat", nil); m.Name != "新名字" || m.ID != before.ID {
			t.Fatal(m)
		}
	}
}

func TestSnapshotRadius(t *testing.T) {
	f := serve(t, ":memory:")
	_, guest := f.session(t, "south", nil)
	a, b := f.connect(t, "south", guest), f.connect(t, "south", guest)
	const scene = "main/outside"
	wa := enter(t, a, "甲", scene, 0)
	wb := enter(t, b, "乙", scene, 100)
	pair := func(inRange bool) {
		t.Helper()
		for c, self := range map[*websocket.Conn]string{a: wa.ID, b: wb.ID} {
			expect(t, c, "state", func(m received) bool {
				if m.Online != 2 || m.Scene != scene {
					return false
				}
				if !inRange {
					return len(m.Players) == 1 && m.Players[0].ID == self
				}
				return len(m.Players) == 2 && m.Players[0].ID != m.Players[1].ID
			})
		}
	}
	pair(true) // 恰好 100 米
	send(t, b, message("move", "", scene, 100.001))
	pair(false)
	send(t, b, message("move", "", scene, 99.999))
	pair(true)
	jump := message("move", "", scene, 99.999)
	jump.Action = "jump"
	*jump.Y = 1
	send(t, b, jump)
	pair(false) // 水平距离仍然小于 100 米，但算上高度后已超出
	send(t, a, packet{Type: "chat", Scope: "nearby", Scene: scene, Text: "垂直距离超界"})
	expect(t, a, "chat", nil)
	send(t, b, message("move", "", scene, 100))
	pair(true)
	send(t, a, packet{Type: "chat", Scope: "nearby", Scene: scene, Text: "回声"})
	for _, c := range []*websocket.Conn{a, b} {
		got := expect(t, c, "chat", nil)
		if got.ID != wa.ID || got.Scope != "nearby" || got.Text != "回声" {
			t.Fatal("恰好 100 米处应当收到附近消息", got)
		}
	}
}

func TestSnapshotFrameReuse(t *testing.T) {
	// 三组彼此不可见的访客跨越位图的字节边界。
	var peers []*peer
	for i := range 15 {
		p := &peer{out: make(chan *websocket.PreparedMessage, 1)}
		p.ID = fmt.Sprintf("%02d", i)
		p.X = float64(i/5)*120 + float64(i%5)
		peers = append(peers, p)
	}
	check := func(want int) {
		t.Helper()
		broadcastScene("main/outside", peers, len(peers))
		groups := make(map[*websocket.PreparedMessage]int)
		for _, p := range peers {
			groups[<-p.out]++
		}
		if len(groups) != want {
			t.Fatalf("相同成员列表应共享帧，期望 %d 个，收到 %d 个", want, len(groups))
		}
		for _, n := range groups {
			if n != len(peers)/want {
				t.Fatal("每组成员数异常", n)
			}
		}
	}
	check(3)
	for _, p := range peers {
		p.X = 0
	}
	check(1)
}
