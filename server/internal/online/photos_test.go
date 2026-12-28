package online

import (
	"bytes"
	"encoding/json"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"strings"
	"testing"
)

const photoURL = "/api/photos?school=north&scene=main%2Foutside&x=0&y=0&z=0"

func photoRequest(t *testing.T, f *fixture, cookie *http.Cookie, path, origin string, data []byte, share string, want int) []byte {
	t.Helper()
	var body bytes.Buffer
	method, contentType := "GET", ""
	if data != nil {
		method = "POST"
		form := multipart.NewWriter(&body)
		for k, v := range map[string]string{"yaw": "-0.4", "pitch": "0.1", "pinX": "0.2", "pinY": "0.8", "note": "红楼\n东南角", "year": "2018", "share": share} {
			if err := form.WriteField(k, v); err != nil {
				t.Fatal(err)
			}
		}
		w, err := form.CreateFormFile("file", "访客.jpg")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write(data); err != nil {
			t.Fatal(err)
		}
		if err := form.Close(); err != nil {
			t.Fatal(err)
		}
		contentType = form.FormDataContentType()
	}
	req, err := http.NewRequest(method, f.url+path, &body)
	if err != nil {
		t.Fatal(err)
	}
	if cookie != nil {
		req.AddCookie(cookie)
	}
	if origin != "" {
		req.Header.Set("Origin", origin)
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != want || resp.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("%s %s %s 期望 %d，内容 %q", method, path, resp.Status, want, b[:min(len(b), 220)])
	}
	return b
}

func TestPhotoReviewAndLocality(t *testing.T) {
	f := serve(t, ":memory:")
	_, cookie := f.session(t, "north", nil)
	c := f.connect(t, "north", cookie)
	enter(t, c, "甲", "main/outside", 0)
	var src bytes.Buffer
	if err := png.Encode(&src, image.NewRGBA(image.Rect(0, 0, 2560, 80))); err != nil {
		t.Fatal(err)
	}
	src.WriteString("private-metadata")
	upload := func(share, status string) string {
		t.Helper()
		var v struct{ ID, Status string }
		b := photoRequest(t, f, cookie, photoURL, f.url, src.Bytes(), share, 201)
		if err := json.Unmarshal(b, &v); err != nil || v.ID == "" || v.Status != status {
			t.Fatal(err, string(b))
		}
		return v.ID
	}
	privateID := upload("false", "private")
	id := upload("true", "pending")
	read := func(cookie *http.Cookie, path string, want int) []byte {
		return photoRequest(t, f, cookie, path, "", nil, "", want)
	}
	if v := string(read(cookie, photoURL, 200)); v != `{"photos":[]}` {
		t.Fatal(v)
	}
	read(cookie, photoURL+"&id="+privateID, 404)
	read(cookie, photoURL+"&id="+id, 404)
	if _, err := f.db.Exec("UPDATE campus_photos SET status='public' WHERE status='pending' AND id=?", id); err != nil {
		t.Fatal(err)
	}
	_, other := f.session(t, "north", nil)
	reader := f.connect(t, "north", other)
	enter(t, reader, "乙", "main/outside", 20)
	get := func(path string) []photoInfo {
		t.Helper()
		var v struct{ Photos []photoInfo }
		if err := json.Unmarshal(read(other, path, 200), &v); err != nil {
			t.Fatal(err)
		}
		return v.Photos
	}
	near := strings.Replace(photoURL, "x=0", "x=20", 1)
	list := get(near)
	if len(list) != 1 {
		t.Fatalf("错误的相片列表 %+v", list)
	}
	v := list[0]
	if v.ID != id || v.Year != 2018 || v.Note != "红楼 东南角" || v.PinX != 0.2 || v.PinY != .8 || v.Distance != 20 || v.Yaw != -.4 || v.Pitch != .1 {
		t.Fatal(v)
	}
	data := read(other, v.URL, 200)
	out, err := jpeg.DecodeConfig(bytes.NewReader(data))
	if err != nil || out.Width != 2048 || out.Height != 64 || bytes.Contains(data, []byte("private-metadata")) {
		t.Fatal(err, out)
	}
	read(other, near+"&id="+privateID, 404)
	for _, tc := range []struct {
		school, scene string
		x             float64
		path          string
	}{
		{"north", "main/outside", 20.1, strings.Replace(near, "x=20", "x=20.1", 1)},
		{"north", "main/inside/hall/1", 0, strings.Replace(photoURL, "outside", "inside%2Fhall%2F1", 1)},
		{"south", "main/outside", 0, strings.Replace(photoURL, "north", "south", 1)},
	} {
		_, other = f.session(t, tc.school, nil)
		enter(t, f.connect(t, tc.school, other), "游客", tc.scene, tc.x)
		if len(get(tc.path)) != 0 {
			t.Fatalf("地点越界 %+v", tc)
		}
		read(other, tc.path+"&id="+id, 404)
		if tc.x > 20 {
			// 窗口离上次请求地点只差 10 厘米，但照片已经超出可见范围。
			read(other, v.URL, 404)
		} else {
			read(other, v.URL, 403)
		}
	}
}

func TestPhotoInputChecks(t *testing.T) {
	f := serve(t, ":memory:")
	_, cookie := f.session(t, "north", nil)
	data := []byte("<svg/>")
	photoRequest(t, f, nil, photoURL, f.url, data, "true", 401)
	photoRequest(t, f, cookie, photoURL, f.url, data, "true", 403)
	enter(t, f.connect(t, "north", cookie), "甲", "main/outside", 0)
	photoRequest(t, f, cookie, photoURL, "", data, "true", 403)
	photoRequest(t, f, cookie, photoURL, f.url+".invalid", data, "true", 403)
	photoRequest(t, f, cookie, strings.Replace(photoURL, "x=0", "x=NaN", 1), f.url, data, "true", 400)
	photoRequest(t, f, cookie, strings.Replace(photoURL, "x=0", "x=99", 1), f.url, data, "true", 403)
	photoRequest(t, f, cookie, photoURL, f.url, data, "true", 400)
	photoRequest(t, f, cookie, photoURL, f.url, make([]byte, photoBody+1), "true", 413)
	var wide bytes.Buffer
	if err := png.Encode(&wide, image.NewRGBA(image.Rect(0, 0, 12001, 1))); err != nil {
		t.Fatal(err)
	}
	photoRequest(t, f, cookie, photoURL, f.url, wide.Bytes(), "", 400)
	var n int
	if err := f.db.QueryRow("SELECT count(*) FROM campus_photos").Scan(&n); err != nil || n != 0 {
		t.Fatal(err, n)
	}
	valid := url.Values{"yaw": {"0"}, "pitch": {"0"}, "pinX": {"0"}, "pinY": {"1"}}
	if _, status, err := parsePhoto(valid); err != nil || status != "private" {
		t.Fatal(err, status)
	}
	for key, bad := range map[string]string{"yaw": "Inf", "pitch": "3", "pinX": "1.1", "pinY": "-1", "year": "1899", "share": "public", "note": strings.Repeat("文", 201), "status": "public"} {
		meta := make(url.Values)
		for k, v := range valid {
			meta[k] = v
		}
		meta.Set(key, bad)
		if _, _, err := parsePhoto(meta); err == nil {
			t.Fatalf("接受了 %s=%s", key, bad)
		}
	}
}

func TestPhotoDailyQuota(t *testing.T) {
	f := serve(t, ":memory:")
	_, cookie := f.session(t, "north", nil)
	enter(t, f.connect(t, "north", cookie), "甲", "main/outside", 0)
	var src bytes.Buffer
	if err := jpeg.Encode(&src, image.NewRGBA(image.Rect(0, 0, 16, 20)), nil); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec(`WITH RECURSIVE nums(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM nums WHERE n<20)
		INSERT INTO campus_photos SELECT n,'north','main/outside',0,0,0,0,0,0,0,0,'','private',?,unixepoch(),? FROM nums`, guestKey(cookie.Value), src.Bytes()); err != nil {
		t.Fatal(err)
	}
	photoRequest(t, f, cookie, photoURL, f.url, src.Bytes(), "true", 429)
	if _, err := f.db.Exec("UPDATE campus_photos SET created_at=unixepoch()-86401"); err != nil {
		t.Fatal(err)
	}
	photoRequest(t, f, cookie, photoURL, f.url, src.Bytes(), "true", 201)
}

func TestPhotoJPEGOrientation(t *testing.T) {
	f := serve(t, ":memory:")
	_, cookie := f.session(t, "north", nil)
	enter(t, f.connect(t, "north", cookie), "甲", "main/outside", 0)
	var encoded bytes.Buffer
	if err := jpeg.Encode(&encoded, image.NewRGBA(image.Rect(0, 0, 16, 9)), nil); err != nil {
		t.Fatal(err)
	}
	// 在 SOI 后加入 EXIF 方向 6，表示顺时针旋转 90 度的竖拍照片。
	app1 := []byte{0xff, 0xe1, 0, 34, 'E', 'x', 'i', 'f', 0, 0, 'I', 'I', 42, 0, 8, 0, 0, 0,
		1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0}
	src := append([]byte{0xff, 0xd8}, app1...)
	src = append(src, encoded.Bytes()[2:]...)
	r := photoRequest(t, f, cookie, photoURL, f.url, src, "", 201)
	var upload struct{ ID string }
	if err := json.Unmarshal(r, &upload); err != nil {
		t.Fatal(err)
	}
	var data []byte
	if err := f.db.QueryRow("SELECT image FROM campus_photos WHERE id=?", upload.ID).Scan(&data); err != nil {
		t.Fatal(err)
	}
	conf, err := jpeg.DecodeConfig(bytes.NewReader(data))
	if err != nil || conf.Width != 9 || conf.Height != 16 || bytes.Contains(data, []byte("Exif")) {
		t.Fatal(conf, err)
	}
}
