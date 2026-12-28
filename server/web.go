package main

import (
	"bytes"
	_ "embed"
	"errors"
	"html/template"
	"log"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

//go:embed hall/index.html
var hallPage string

var hall = template.Must(template.New("hall").Parse(hallPage))
var contentHash = regexp.MustCompile(`^[a-f0-9]{16}\.[a-z0-9]+$`)

// 只响应白名单中的常规文件，不提供目录列表。符号链接不能指向公开目录之外。
func publicFile(w http.ResponseWriter, r *http.Request, root, name string) {
	f, err := os.OpenInRoot(root, name)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) || errors.Is(err, os.ErrPermission) || errors.Is(err, os.ErrInvalid) {
			http.NotFound(w, r)
		} else {
			log.Printf("读取公开文件失败: %v", err)
			http.Error(w, "公开文件暂时无法读取", http.StatusInternalServerError)
		}
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		log.Printf("读取公开文件信息失败: %v", err)
		http.Error(w, "公开文件暂时无法读取", http.StatusInternalServerError)
		return
	}
	if !info.Mode().IsRegular() {
		http.NotFound(w, r)
		return
	}
	// 大厅封面的 URL 只含学校 ID，替换同一后缀的图片后也应及时更新。
	if path.Base(r.URL.Path) == info.Name() && contentHash.MatchString(info.Name()) && !strings.HasPrefix(r.URL.Path, "/hall/") {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "no-cache")
	}
	http.ServeContent(w, r, info.Name(), info.ModTime(), f)
}

func routes(root string, schools []school, api http.Handler) (http.Handler, error) {
	var index bytes.Buffer
	if err := hall.Execute(&index, schools); err != nil {
		return nil, err
	}
	mux := http.NewServeMux()
	mux.Handle("/api/", api)
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		http.ServeContent(w, r, "index.html", time.Time{}, bytes.NewReader(index.Bytes()))
	})
	for _, s := range schools {
		project := filepath.Join(root, s.Directory)
		web := filepath.Join(project, s.WebRoot)
		if s.Cover != "" {
			mux.HandleFunc("GET "+s.CoverURL(), func(w http.ResponseWriter, r *http.Request) {
				publicFile(w, r, project, s.Cover)
			})
		}
		prefix := "/" + s.ID + "/"
		mux.HandleFunc("GET "+prefix, func(w http.ResponseWriter, r *http.Request) {
			name := strings.TrimPrefix(r.URL.Path, prefix)
			if name == "" {
				name = "index.html"
			} else if !s.exposes(name) {
				http.NotFound(w, r)
				return
			}
			publicFile(w, r, web, name)
		})
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		mux.ServeHTTP(w, r)
	}), nil
}
