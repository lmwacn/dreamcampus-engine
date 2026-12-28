package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
)

// schools.json 是大厅、构建命令、静态路径和联机房间的共同来源。
// ID 写入 SQLite。改校名和页面路径时可以保留原 ID 和存档。
type school struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	Directory string   `json:"directory"`
	WebRoot   string   `json:"webRoot"`
	Cover     string   `json:"cover,omitempty"`
	CoverAlt  string   `json:"coverAlt,omitempty"`
	Public    []string `json:"public,omitempty"`
}

var schoolID = regexp.MustCompile(`^[a-z][a-z0-9-]{0,31}$`)
var coverExt = regexp.MustCompile(`\.(webp|png|jpeg|jpg|avif)$`)

func localPath(name string) bool {
	if !fs.ValidPath(name) || strings.ContainsAny(name, "\\:\x00\r\n") || !filepath.IsLocal(name) {
		return false
	}
	for _, part := range strings.Split(name, "/") {
		if strings.HasPrefix(part, ".") {
			return false
		}
	}
	return true
}

// public 只允许单一文件或指定目录下的 *.扩展名，不允许目录通配和裸星号。
func publicPattern(pattern string) bool {
	if !localPath(pattern) || strings.ContainsAny(pattern, "?[]") {
		return false
	}
	if !strings.Contains(pattern, "*") {
		return true
	}
	ext := path.Ext(pattern)
	return len(ext) > 1 && path.Base(pattern) == "*"+ext && strings.Count(pattern, "*") == 1
}

func loadSchools(root string) ([]school, error) {
	data, err := os.ReadFile(filepath.Join(root, "schools.json"))
	if err != nil {
		return nil, err
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	var list []school
	if err := dec.Decode(&list); err != nil {
		return nil, fmt.Errorf("学校配置格式错误: %w", err)
	}
	if dec.Decode(new(any)) != io.EOF {
		return nil, fmt.Errorf("学校配置应只有一个数组")
	}
	if len(list) == 0 {
		return nil, fmt.Errorf("请在 schools.json 注册至少一所学校")
	}
	seen := make(map[string]bool)
	for i, s := range list {
		if !schoolID.MatchString(s.ID) || s.ID == "api" || s.ID == "hall" || seen[s.ID] {
			return nil, fmt.Errorf("第 %d 项学校 ID %q 无效、重复或与系统路径冲突", i+1, s.ID)
		}
		seen[s.ID] = true
		if strings.TrimSpace(s.Name) == "" || !localPath(s.Directory) || !localPath(s.WebRoot) {
			return nil, fmt.Errorf("%s 需要校名和有效的相对路径 directory、webRoot", s.ID)
		}
		if s.Cover != "" && (!localPath(s.Cover) || !coverExt.MatchString(s.Cover)) {
			return nil, fmt.Errorf("%s 的封面路径或格式无效", s.ID)
		}
		for _, p := range s.Public {
			if !publicPattern(p) {
				return nil, fmt.Errorf("%s 的公开文件规则 %q 无效", s.ID, p)
			}
		}
	}
	return list, nil
}

func (s school) CoverURL() string {
	if s.Cover == "" {
		return ""
	}
	return "/hall/" + s.ID + path.Ext(s.Cover)
}

func selectSchool(list []school, id string) ([]school, error) {
	for _, s := range list {
		if s.ID == id {
			return []school{s}, nil
		}
	}
	return nil, fmt.Errorf("schools.json 中没有学校 %q", id)
}

func (s school) exposes(name string) bool {
	if !localPath(name) {
		return false
	}
	for _, pattern := range s.Public {
		if pattern == name || (path.Dir(pattern) == path.Dir(name) && path.Base(pattern) == "*"+path.Ext(name)) {
			return true
		}
	}
	return false
}

func checkSchools(root string, list []school) error {
	for _, s := range list {
		project := filepath.Join(root, s.Directory)
		if err := checkFile(filepath.Join(project, s.WebRoot), "index.html"); err != nil {
			return fmt.Errorf("请先构建 %s: %w", s.Name, err)
		}
		if s.Cover != "" {
			if err := checkFile(project, s.Cover); err != nil {
				return fmt.Errorf("请检查 %s 的封面: %w", s.Name, err)
			}
		}
		for _, p := range s.Public {
			if !strings.Contains(p, "*") {
				if err := checkFile(filepath.Join(project, s.WebRoot), p); err != nil {
					return fmt.Errorf("请检查 %s 的公开文件: %w", s.Name, err)
				}
			}
		}
	}
	return nil
}

func checkFile(root, name string) error {
	f, err := os.OpenInRoot(root, name)
	if err != nil {
		return err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("%s 不是常规文件", name)
	}
	return nil
}
