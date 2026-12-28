package main

import (
	"bytes"
	"database/sql"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"campus-server/internal/online"
)

func TestReview(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "campus.db")
	if err := run(dbPath, []string{"list"}, io.Discard); err == nil {
		t.Fatal("缺少数据库时应报错")
	}
	if _, err := os.Stat(dbPath); !os.IsNotExist(err) {
		t.Fatal("不能创建空数据库")
	}
	api, err := online.Open(dbPath, []string{"north"})
	if err != nil {
		t.Fatal(err)
	}
	if err = api.Close(); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec(`
		INSERT INTO players(id,color,created_at,last_seen_at) VALUES('guest','blue',1,1);
		INSERT INTO campus_photos VALUES
		('a','north','main/outside',0,0,0,0,0,.2,.5,0,'路边','pending','guest',1,x'1234'),
		('b','north','main/outside',0,0,0,0,0,.2,.5,0,'楼梯','private','guest',1,x'5678'),
		('c','north','main/outside',0,0,0,0,0,.2,.5,0,'山坡','pending','guest',1,x'9ABC')
	`); err != nil {
		t.Fatal(err)
	}
	cmd := func(ok bool, args ...string) string {
		t.Helper()
		var out bytes.Buffer
		if err := run(dbPath, args, &out); (err == nil) != ok {
			t.Fatalf("%v 期望成功 %v，实际 %v", args, ok, err)
		}
		return out.String()
	}
	list := cmd(true, "list")
	if !strings.Contains(list, "路边") || strings.Contains(list, "楼梯") {
		t.Fatal(list)
	}
	photo := filepath.Join(dir, "a.jpg")
	cmd(true, "export", "a", photo)
	cmd(false, "export", "b", photo)
	if data, err := os.ReadFile(photo); err != nil || !bytes.Equal(data, []byte{0x12, 0x34}) {
		t.Fatal(err, data)
	}
	cmd(false, "approve", "b")
	cmd(true, "approve", "a")
	cmd(false, "approve", "a")
	cmd(true, "reject", "c")
	cmd(false, "approve", "c")
	if got := cmd(true, "list", "public"); !strings.Contains(got, "路边") || strings.Contains(got, "山坡") {
		t.Fatal(got)
	}
	cmd(true, "hide", "a")
	if got := cmd(true, "list", "public"); got != "" {
		t.Fatal(got)
	}
	cmd(false, "approve", "a")
}
