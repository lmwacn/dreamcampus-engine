package online

import (
	"path/filepath"
	"testing"
	"time"
)

func TestChatLogPrivateAfterRestart(t *testing.T) {
	const retention = 180 * 24 * time.Hour
	path := filepath.Join(t.TempDir(), "campus.db")
	f := serve(t, path)
	_, guest := f.session(t, "north", nil)
	c := f.connect(t, "north", guest)
	const scene = "main/outside"
	enter(t, c, "同学", scene, 0)
	start := time.Now().UnixMilli()
	for _, scope := range []string{"nearby", "school"} {
		send(t, c, packet{Type: "chat", Scene: scene, Name: "冒名", Scope: scope, Text: " 测试消息 "})
		expect(t, c, "chat", nil)
	}
	end := time.Now().UnixMilli()
	if err := f.saveChat("north", chat{Scope: "school", Text: "停机期间过期"}, time.Now().Add(-retention)); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	restarted := serve(t, path)
	count := func(n int) {
		t.Helper()
		var got int
		if err := restarted.db.QueryRow("SELECT count(*) FROM chat_messages").Scan(&got); err != nil || got != n {
			t.Fatal("消息数量不符", n, got, err)
		}
	}
	count(2)
	for _, scope := range []string{"nearby", "school"} {
		var name, text string
		var room *string
		if err := restarted.db.QueryRow(`SELECT nickname,text,scene_id FROM chat_messages
			WHERE school_id=? AND scope=? AND sent_at_ms BETWEEN ? AND ?`, "north", scope, start, end).
			Scan(&name, &text, &room); err != nil {
			t.Fatal(err)
		}
		if name != "同学" || text != "测试消息" || (scope == "nearby" && (room == nil || *room != scene)) ||
			(scope == "school" && room != nil) {
			t.Fatal("聊天记录应与实际收到的消息一致，全校记录无需保留场景", name, text, room)
		}
	}
	// 原身份重连后只收到新消息，既不在入场时回放，也不支持查询记录。
	reconnected := restarted.connect(t, "north", guest)
	enter(t, reconnected, "同学", scene, 0)
	expect(t, reconnected, "state", nil)
	send(t, reconnected, packet{Type: "history", Scene: scene, Scope: "nearby"})
	expect(t, reconnected, "error", nil)
	send(t, reconnected, packet{Type: "chat", Scene: scene, Scope: "school", Text: "新消息"})
	if msg := expect(t, reconnected, "chat", nil); msg.Text != "新消息" {
		t.Fatal("禁止回放", msg)
	}
	count(3)
	if err := restarted.pruneChat(time.UnixMilli(start).Add(retention - time.Millisecond)); err != nil {
		t.Fatal(err)
	}
	count(3)
	if err := restarted.pruneChat(time.UnixMilli(end).Add(retention)); err != nil {
		t.Fatal(err)
	}
	count(1)
}

func TestChatWriteFailure(t *testing.T) {
	f := serve(t, ":memory:")
	_, guest := f.session(t, "north", nil)
	a, b := f.connect(t, "north", guest), f.connect(t, "north", guest)
	const scene = "main/outside"
	enter(t, a, "甲", scene, 0)
	enter(t, b, "乙", scene, 2)
	if _, err := f.db.Exec(`CREATE TRIGGER fail_message BEFORE INSERT ON chat_messages
		BEGIN SELECT RAISE(ABORT, '测试写入失败'); END`); err != nil {
		t.Fatal(err)
	}
	send(t, a, packet{Type: "chat", Scope: "school", Scene: scene, Text: "写入失败"})
	if err := expect(t, a, "error", nil); err.Code != "chat" || err.Message == "" {
		t.Fatal("保存失败必须通知发送者并保留草稿", err)
	}
	if _, err := f.db.Exec("DROP TRIGGER fail_message"); err != nil {
		t.Fatal(err)
	}
	send(t, a, packet{Type: "chat", Scope: "school", Scene: scene, Text: "重试成功"})
	expect(t, a, "chat", nil)
	if got := expect(t, b, "chat", nil); got.Text != "重试成功" {
		t.Fatal("保存失败的消息不得广播", got)
	}
}
