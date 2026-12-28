package online

import (
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"
)

const schema = `
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS players (
    id TEXT PRIMARY KEY,
    nickname TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS player_positions (
    player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    school_id TEXT NOT NULL,
    scene_id TEXT NOT NULL,
    x REAL NOT NULL, y REAL NOT NULL, z REAL NOT NULL,
    yaw REAL NOT NULL, pitch REAL NOT NULL, flying INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (player_id, school_id)
);
CREATE TABLE IF NOT EXISTS chat_messages (
    id INTEGER PRIMARY KEY,
    school_id TEXT NOT NULL,
    scope TEXT NOT NULL CHECK (scope IN ('nearby','school')),
    scene_id TEXT,
    nickname TEXT NOT NULL,
    text TEXT NOT NULL,
    sent_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_school_scope_time ON chat_messages(school_id, scope, sent_at_ms);
CREATE INDEX IF NOT EXISTS chat_expiration ON chat_messages(sent_at_ms);`

func openDB(path string) (*sql.DB, error) {
	if path == "" {
		return nil, errors.New("缺少数据库路径")
	}
	if path != ":memory:" {
		abs, err := filepath.Abs(path)
		if err != nil {
			return nil, err
		}
		if err := os.MkdirAll(filepath.Dir(abs), 0700); err != nil {
			return nil, err
		}
		file, err := os.OpenFile(abs, os.O_CREATE|os.O_RDWR, 0600)
		if err != nil {
			return nil, err
		}
		if err := file.Close(); err != nil {
			return nil, err
		}
		path = (&url.URL{Scheme: "file", Path: filepath.ToSlash(abs)}).String()
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	// 所有写入都为短事务，单个连接也确保内存库和 PRAGMA 始终一致。
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(schema); err != nil {
		db.Close()
		return nil, fmt.Errorf("初始化联机存档: %w", err)
	}
	return db, nil
}

type saveKey struct {
	guest, school string
}

type profile struct {
	ServerTime int64     `json:"serverTime"`
	Name       string    `json:"name"`
	Color      string    `json:"color"`
	Online     int       `json:"online"`
	Saved      *location `json:"saved"`
}

// 仅供服务主机上的管理员排错。无需保留访客凭证、跨会话标识、坐标或收件人列表。
func (s *Server) saveChat(school string, msg chat, now time.Time) error {
	var scene *string
	if msg.Scope == "nearby" {
		scene = &msg.Scene
	}
	_, err := s.db.Exec(`INSERT INTO chat_messages
		(school_id,scope,scene_id,nickname,text,sent_at_ms) VALUES (?,?,?,?,?,?)`,
		school, msg.Scope, scene, msg.Name, msg.Text, now.UnixMilli())
	return err
}

const chatRetention = 180 * 24 * time.Hour

func (s *Server) pruneChat(now time.Time) error {
	_, err := s.db.Exec(`DELETE FROM chat_messages WHERE sent_at_ms <= ?`, now.Add(-chatRetention).UnixMilli())
	return err
}

func randomID(bytes int) string {
	b := make([]byte, bytes)
	rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

// 凭证只保存在浏览器，数据库键以及每次连接使用的公开 ID 均无法直接用于登录。
func guestKey(token string) string {
	hash := sha256.Sum256([]byte(token))
	return base64.RawURLEncoding.EncodeToString(hash[:])
}

func (s *Server) newGuest() (profile, string, error) {
	colors := [...]string{"#2879CD", "#BC5447", "#158466", "#9B5FCD", "#D07B20", "#3B60A6", "#C25385", "#168997"}
	var pick [1]byte
	rand.Read(pick[:])
	p := profile{Color: colors[int(pick[0])%len(colors)]}
	token := randomID(32)
	_, err := s.db.Exec(`INSERT INTO players (id,color,created_at,last_seen_at) VALUES (?,?,unixepoch(),unixepoch())`,
		guestKey(token), p.Color)
	return p, token, err
}

func (s *Server) load(k saveKey) (profile, error) {
	var p profile
	err := s.db.QueryRow("SELECT nickname,color FROM players WHERE id=?", k.guest).Scan(&p.Name, &p.Color)
	if err != nil {
		return profile{}, err
	}
	// 先查待保存的位置。若刷新恰逢离线事务，记录要么还在内存，要么已提交到库。
	s.mu.Lock()
	pos, pending := s.pending[k]
	s.mu.Unlock()
	if !pending {
		err := s.db.QueryRow(`
			SELECT scene_id,x,y,z,yaw,pitch,flying FROM player_positions
			WHERE player_id=? AND school_id=?`, k.guest, k.school).
			Scan(&pos.Scene, &pos.X, &pos.Y, &pos.Z, &pos.Yaw, &pos.Pitch, &pos.Flying)
		if errors.Is(err, sql.ErrNoRows) {
			return p, nil
		}
		if err != nil {
			return profile{}, err
		}
	}
	p.Saved = &pos
	return p, nil
}

// 断线、定时保存和停服共用同一条写入通道。数据库忙时不占用房间锁。
// 多个标签同校漫游时，以最后收到的有效位置为准。
func (s *Server) flush(leaving *saveKey) error {
	s.saving.Lock()
	defer s.saving.Unlock()
	s.mu.Lock()
	batch := make(map[saveKey]location)
	if leaving == nil {
		for k, pos := range s.pending {
			batch[k] = pos
		}
	} else if pos, ok := s.pending[*leaving]; ok {
		batch[*leaving] = pos
	}
	s.mu.Unlock()
	if len(batch) == 0 && leaving == nil {
		return nil
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	now := time.Now().Unix()
	for k, p := range batch {
		if _, err := tx.Exec(`
			INSERT INTO player_positions (player_id,school_id,scene_id,x,y,z,yaw,pitch,flying,updated_at)
			VALUES (?,?,?,?,?,?,?,?,?,?)
			ON CONFLICT(player_id,school_id) DO UPDATE SET
			scene_id=excluded.scene_id,x=excluded.x,y=excluded.y,z=excluded.z,
			yaw=excluded.yaw,pitch=excluded.pitch,flying=excluded.flying,updated_at=excluded.updated_at`,
			k.guest, k.school, p.Scene, p.X, p.Y, p.Z, p.Yaw, p.Pitch, p.Flying, now); err != nil {
			return err
		}
	}
	if leaving != nil {
		if _, err := tx.Exec(`UPDATE players SET last_seen_at=? WHERE id=?`, now, leaving.guest); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	s.mu.Lock()
	for k, pos := range batch {
		if s.pending[k] == pos {
			delete(s.pending, k)
		}
	}
	s.mu.Unlock()
	return nil
}
