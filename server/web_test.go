package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"campus-server/internal/online"
)

func put(t *testing.T, root, name, value string) {
	t.Helper()
	file := filepath.Join(root, name)
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte(value), 0600); err != nil {
		t.Fatal(err)
	}
}

func TestSchoolRoutes(t *testing.T) {
	root := t.TempDir()
	put(t, root, "schools.json", `[
		{"id":"north","name":"北校","directory":"北校","webRoot":"dist/web","cover":"docs/0123456789abcdef.webp","public":["assets/*.webp","campus.zip"]},
		{"id":"south","name":"南校","directory":"南校","webRoot":"dist"},
		{"id":"west","name":"西校","directory":"西校","webRoot":"dist"},
		{"id":"new-school","name":"新学校 <一校区>","directory":"schools/新学校","webRoot":"build","public":["ui/*.css"]}
	]`)
	schools, err := loadSchools(root)
	if err != nil {
		t.Fatal(err)
	}
	if checkSchools(root, schools) == nil {
		t.Fatal("校园未构建也允许启动")
	}
	var ids []string
	for _, school := range schools {
		ids = append(ids, school.ID)
		dir := filepath.Join(school.Directory, school.WebRoot)
		put(t, root, filepath.Join(dir, "index.html"), school.ID+" 的校园")
		put(t, root, filepath.Join(dir, "test.db"), "private")
	}
	if checkSchools(root, schools) == nil {
		t.Fatal("声明了不存在的封面")
	}
	put(t, root, "北校/docs/0123456789abcdef.webp", "本校实景")
	if checkSchools(root, schools) == nil {
		t.Fatal("声明了不存在的下载文件")
	}
	if err := run("", root, "", "new-school", false, true); err != nil {
		t.Fatal("单校模式不应检查其他学校的网页", err)
	}
	if err := run("", root, "", "missing", false, true); err == nil || !strings.Contains(err.Error(), "missing") {
		t.Fatal("未注册的学校不能单独启动", err)
	}
	put(t, root, "北校/dist/web/assets/abcdef0123456789.webp", "texture")
	put(t, root, "北校/dist/web/assets/test.db", "private")
	put(t, root, "北校/dist/web/campus.zip", "download")
	put(t, root, "schools/新学校/build/ui/style.css", "body{}")
	put(t, root, "schools/新学校/build/ui/.hidden.css", "private")
	put(t, root, "campus-server/data/campus.db", "private")
	if err := run("", root, "", "", false, true); err != nil {
		t.Fatal(err)
	}
	api, err := online.Open(":memory:", ids)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := api.Close(); err != nil {
			t.Error(err)
		}
	})
	mux, err := routes(root, schools, api)
	if err != nil {
		t.Fatal(err)
	}
	for path, cache := range map[string]string{
		"/hall/north.webp":                    "no-cache",
		"/north/assets/abcdef0123456789.webp": "public, max-age=31536000, immutable",
	} {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if got := rec.Header().Get("Cache-Control"); got != cache {
			t.Errorf("%s 缓存策略为 %q，期望 %q", path, got, cache)
		}
	}
	redirect := httptest.NewRecorder()
	mux.ServeHTTP(redirect, httptest.NewRequest(http.MethodGet, "/north", nil))
	if redirect.Code/100 != 3 || redirect.Header().Get("Location") != "/north/" {
		t.Fatal("未转到学校目录")
	}
	for _, tc := range []struct {
		path   string
		status int
		want   string
	}{
		{"/", 200, "造梦校园"},
		{"/", 200, `href="/new-school/"`},
		{"/", 200, "新学校 &lt;一校区&gt;"},
		{"/", 200, `src="/hall/north.webp"`},
		{"/hall/north.webp", 200, "本校实景"},
		{"/north/?season=summer", 200, "north 的校园"},
		{"/west/", 200, "west 的校园"},
		{"/south/", 200, "south 的校园"},
		{"/north/assets/abcdef0123456789.webp", 200, "texture"},
		{"/north/campus.zip", 200, "download"},
		{"/new-school/", 200, "new-school 的校园"},
		{"/new-school/ui/style.css", 200, "body{}"},
		{"/api/session?school=new-school", 200, `"online":0`},
		{"/api/session?school=no-school", 400, "未知学校"},
		{"/api/online", 200, `"new-school":0`},
		{"/api/ws?school=west", 403, "请从本站进入校园"},
		{"/campus-server/data/campus.db", 404, ""},
		{"/schools.json", 404, ""},
		{"/west/test.db", 404, ""},
		{"/south/preview.html", 404, ""},
		{"/north/assets/%2E%2E%2Ftest.db", 404, ""},
		{"/north/assets/", 404, ""},
		{"/north/assets/test.db", 404, ""},
		{"/north/assets/sub/image.webp", 404, ""},
		{"/new-school/ui/.hidden.css", 404, ""},
		{"/north/test.db", 404, ""},
	} {
		t.Run(tc.path, func(t *testing.T) {
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, tc.path, nil))
			if rec.Code != tc.status || !strings.Contains(rec.Body.String(), tc.want) || strings.Contains(rec.Body.String(), "private") {
				t.Fatalf("%s: %d %s", tc.path, rec.Code, rec.Body.String())
			}
		})
	}
}

func TestInvalidSchoolConfig(t *testing.T) {
	root := t.TempDir()
	const one = `{"id":"demo","name":"学校","directory":"测试校","webRoot":"dist"}`
	for _, value := range []string{
		`[]`, `null`, `[` + one + `]` + one, `[` + one + `,` + one + `]`,
		`[` + strings.Replace(one, "demo", "api", 1) + `]`,
		`[` + strings.Replace(one, "demo", "hall", 1) + `]`,
		`[` + strings.Replace(one, "demo", "/invalid", 1) + `]`,
		`[` + strings.Replace(one, "dist", "../secret", 1) + `]`,
		`[` + strings.Replace(one, "dist", "/absolute", 1) + `]`,
		`[` + strings.Replace(one, "dist", ".git", 1) + `]`,
		`[` + strings.Replace(one, "webRoot", "webrootPath", 1) + `]`,
		`[` + one[:len(one)-1] + `,"cover":"img.svg"}]`,
		`[` + one[:len(one)-1] + `,"public":["*"]}]`,
		`[` + one[:len(one)-1] + `,"public":["assets/../secret.js"]}]`,
		`[` + one[:len(one)-1] + `,"public":["*/demo.js"]}]`,
	} {
		put(t, root, "schools.json", value)
		if _, err := loadSchools(root); err == nil {
			t.Errorf("应拒绝配置 %s", value)
		}
	}
}

func TestDependencies(t *testing.T) {
	root := t.TempDir()
	const old = `{"packages":{"node_modules/third-party":{"integrity":"v1"},"node_modules/platform":{"optional":true}}}`
	put(t, root, "package-lock.json", old)
	ready := func(want bool) {
		t.Helper()
		got, err := installed(root)
		if err != nil || got != want {
			t.Fatalf("installed=%t, err=%v", got, err)
		}
	}
	ready(false)
	put(t, root, "node_modules/.package-lock.json", old)
	ready(false)
	put(t, root, "node_modules/third-party/package.json", "{}")
	ready(true)
	put(t, root, "package-lock.json", strings.Replace(old, "v1", "v2", 1))
	ready(false)
	put(t, root, "node_modules/.package-lock.json", "error")
	if _, err := installed(root); err == nil {
		t.Fatal("损坏的安装记录未报告错误")
	}
}
