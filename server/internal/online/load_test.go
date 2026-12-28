package online

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

type countedConn struct {
	net.Conn
	bytes *atomic.Int64
}

func (c countedConn) Read(buf []byte) (int, error) {
	n, err := c.Conn.Read(buf)
	c.bytes.Add(int64(n))
	return n, err
}

// 经过真实 HTTP 握手、Cookie、SQLite 与 TCP 收发。每个玩家在同一房间中
// 以 10 Hz 移动，所有客户端都须收到全体最终位置和同一条附近聊天。
func TestFiftyPlayers(t *testing.T) {
	const players, frames = 50, 25
	f := serve(t, filepath.Join(t.TempDir(), "players.db"))
	var wire atomic.Int64
	dialer := websocket.Dialer{
		EnableCompression: true,
		NetDialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			conn, err := (&net.Dialer{}).DialContext(ctx, network, addr)
			if err != nil {
				return nil, err
			}
			return countedConn{conn, &wire}, nil
		},
	}
	sockets := make([]*websocket.Conn, players)
	final := make(map[string]float64)
	for i := range sockets {
		_, cookie := f.session(t, "north", nil)
		c := f.dial(t, &dialer, "north", cookie)
		x := float64(i % 10)
		m := message("join", fmt.Sprintf("玩家%02d", i), "main/walk", x)
		*m.Z = float64(i / 10)
		send(t, c, m)
		w := expect(t, c, "welcome", nil)
		final[w.ID] = x + frames*.25
		sockets[i] = c
	}
	if len(final) != players || f.counts(t)["north"] != players {
		t.Fatal("并发访客身份或人数不匹配")
	}
	start := time.Now()
	wire.Store(0)
	var count, bytes atomic.Int64
	results := make(chan error, players)
	for _, c := range sockets {
		go func() {
			if err := c.SetReadDeadline(start.Add(15 * time.Second)); err != nil {
				results <- err
				return
			}
			latest, echo := false, false
			for !latest || !echo {
				_, raw, err := c.ReadMessage()
				if err != nil {
					results <- err
					return
				}
				bytes.Add(int64(len(raw)))
				var msg received
				if err := json.Unmarshal(raw, &msg); err != nil {
					results <- err
					return
				}
				switch msg.Type {
				case "state":
					count.Add(1)
					latest = msg.Online == players && len(msg.Players) == players
					for _, row := range msg.Players {
						if row.X != final[row.ID] || row.Action != "wave" {
							latest = false
							break
						}
					}
				case "chat":
					echo = msg.Scope == "nearby" && msg.Text == "大家好" && msg.Name == "玩家00"
				default:
					results <- fmt.Errorf("收到意外消息 %s: %s", msg.Type, msg.Message)
					return
				}
			}
			results <- nil
		}()
	}
	ticker := time.NewTicker(100 * time.Millisecond)
	defer ticker.Stop()
	for step := 1; step <= frames; step++ {
		<-ticker.C
		for i, c := range sockets {
			m := message("move", "", "main/walk", float64(i%10)+float64(step)*.25)
			*m.Z = float64(i / 10)
			m.Action = "walk"
			if step == frames {
				m.Action = "wave"
			}
			send(t, c, m)
		}
	}
	send(t, sockets[0], map[string]string{"type": "chat", "scope": "nearby", "scene": "main/walk", "text": "大家好"})
	for range sockets {
		if err := <-results; err != nil {
			t.Fatal(err)
		}
	}
	elapsed := time.Since(start)
	if wire.Load() >= bytes.Load()/2 {
		t.Fatal("密集房间未正常协商快照压缩", wire.Load(), bytes.Load())
	}
	t.Logf("%d 位访客，%d 次位置更新，%d 次快照投递，%d 位收到聊天和最终动作，JSON %.2f MiB，实际下行 %.2f MiB，耗时 %s",
		players, players*frames, count.Load(), players, float64(bytes.Load())/(1<<20), float64(wire.Load())/(1<<20), elapsed.Round(time.Millisecond))
}

// 按真实生产时钟检查 10 秒 ping、30 秒失联清理和 30 秒定时保存。
// 日常快速回归不等待真实的半分钟。
func TestHeartbeatAndPeriodicSave(t *testing.T) {
	if os.Getenv("CAMPUS_LONG_TEST") != "1" {
		t.Skip("设置 CAMPUS_LONG_TEST=1 执行真实时钟验证")
	}
	f := serve(t, filepath.Join(t.TempDir(), "heartbeat.db"))
	_, guest := f.session(t, "west", nil)
	active := f.connect(t, "west", guest)
	enter(t, active, "在线", "main/outside", 8)
	_, second := f.session(t, "west", nil)
	stale := f.connect(t, "west", second)
	enter(t, stale, "失联", "main/outside", 7)
	initial := time.Now()
	var pings atomic.Int32
	if err := stale.SetReadDeadline(initial.Add(36 * time.Second)); err != nil {
		t.Fatal(err)
	}
	stale.SetPingHandler(func(string) error { pings.Add(1); return nil })
	closed := make(chan error, 1)
	go func() {
		for {
			if _, _, err := stale.ReadMessage(); err != nil {
				closed <- err
				return
			}
		}
	}()
	if err := active.SetReadDeadline(initial.Add(36 * time.Second)); err != nil {
		t.Fatal(err)
	}
	for {
		var m snapshot
		if err := active.ReadJSON(&m); err != nil {
			t.Fatal(err)
		}
		if m.Type == "state" && m.Online == 1 && time.Since(initial) > 29*time.Second {
			break
		}
	}
	if err := <-closed; err == nil || pings.Load() < 2 {
		t.Fatal(err, pings.Load())
	}
	var x float64
	if err := f.db.QueryRow("SELECT x FROM player_positions WHERE player_id=?", guestKey(guest.Value)).Scan(&x); err != nil || x != 8 {
		t.Fatal("在线访客应已定时保存", x, err)
	}
	t.Logf("无 pong 连接在 %s 后离线，收到 %d 次 ping，健康连接仍在线并已自动保存", time.Since(initial).Round(time.Millisecond), pings.Load())
}
