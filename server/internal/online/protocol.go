package online

import (
	"encoding/json"
	"math"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

type pose struct {
	X      float64 `json:"x"`
	Y      float64 `json:"y"` // 脚底高度，不是镜头高度
	Z      float64 `json:"z"`
	Yaw    float64 `json:"yaw"`
	Pitch  float64 `json:"pitch"`
	Flying bool    `json:"flying"`
}

type location struct {
	Scene string `json:"scene"`
	pose
}

type identity struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Color string `json:"color"`
}

type player struct {
	identity
	pose
	Action string `json:"action"`
}

type packet struct {
	Type   string   `json:"type"`
	Name   string   `json:"name"`
	Scene  string   `json:"scene"`
	Action string   `json:"action"`
	Text   string   `json:"text"`
	Scope  string   `json:"scope"`
	X      *float64 `json:"x"`
	Y      *float64 `json:"y"`
	Z      *float64 `json:"z"`
	Yaw    *float64 `json:"yaw"`
	Pitch  *float64 `json:"pitch"`
	Flying *bool    `json:"flying"`
}

var validPath = regexp.MustCompile(`^[A-Za-z0-9_.-]+(/[A-Za-z0-9_.-]+)*$`)

func (p packet) position() (pose, bool) {
	if len(p.Scene) > 120 || !validPath.MatchString(p.Scene) ||
		p.X == nil || p.Y == nil || p.Z == nil || p.Yaw == nil || p.Pitch == nil || p.Flying == nil {
		return pose{}, false
	}
	for _, part := range strings.Split(p.Scene, "/") {
		if part == "." || part == ".." {
			return pose{}, false
		}
	}
	switch p.Action {
	case "idle", "walk", "run", "jump", "fly", "wave", "sit", "crouch":
	default:
		return pose{}, false
	}
	// JSON 解码拒绝非有限数。范围须覆盖俯瞰、台阶、不同楼层和负标高。
	pos := pose{*p.X, *p.Y, *p.Z, *p.Yaw, *p.Pitch, *p.Flying}
	if math.Abs(pos.X) > 8192 || math.Abs(pos.Z) > 8192 || math.Abs(pos.Y) > 512 ||
		math.Abs(pos.Pitch) > math.Pi/2+.001 || math.Abs(pos.Yaw) > 1e6 {
		return pose{}, false
	}
	return pos, true
}

func cleanText(input string, limit int) (string, bool) {
	input = strings.TrimSpace(input)
	if input == "" || utf8.RuneCountInString(input) > limit {
		return "", false
	}
	visible := false
	for _, r := range input {
		if unicode.IsControl(r) || unicode.In(r, unicode.Zl, unicode.Zp) ||
			(unicode.In(r, unicode.Cf) && r != '\u200d') {
			return "", false
		}
		if unicode.IsGraphic(r) && !unicode.IsSpace(r) && !unicode.IsMark(r) {
			visible = true
		}
	}
	return input, visible
}

// 令牌桶既限制消息频率，也给正常的帧间隔波动留出少量余量。
type budget struct {
	at   time.Time
	left float64
}

func (b *budget) take(now time.Time, rate, burst, cost float64) bool {
	if b.at.IsZero() {
		b.left = burst
	} else {
		b.left = math.Min(burst, b.left+math.Max(0, now.Sub(b.at).Seconds())*rate)
	}
	b.at = now
	if b.left < cost {
		return false
	}
	b.left -= cost
	return true
}

// 每个连接只在读协程中更新。飞行起降由引擎平滑过渡，竖向速度可能高于水平速度。
type motion struct {
	horizontal, vertical budget
}

func (m *motion) legal(now time.Time, from, to pose) bool {
	horizontal, vertical := 12.0, 28.0
	if from.Flying || to.Flying {
		horizontal, vertical = 24, 90
	}
	test := *m
	if !test.horizontal.take(now, horizontal, horizontal*.5, math.Hypot(to.X-from.X, to.Z-from.Z)) ||
		!test.vertical.take(now, vertical, vertical*.6, math.Abs(to.Y-from.Y)) {
		return false
	}
	*m = test
	return true
}

func encode(value any) []byte {
	// 只编码已校验的有限数、字符串、切片和布尔值。
	data, err := json.Marshal(value)
	if err != nil {
		panic(err)
	}
	return data
}

type reply struct {
	Type    string `json:"type"`
	Message string `json:"message"`
	Code    string `json:"code,omitempty"`
}

func rejection(kind, problem string) reply {
	r := reply{Type: "error", Message: problem}
	switch kind {
	case "move", "travel":
		r.Code = "position"
	case "rename":
		r.Code = "name"
	case "chat":
		r.Code = "chat"
	}
	return r
}

type identityReply struct {
	Type     string `json:"type"`
	Occupied bool   `json:"occupied,omitempty"`
	identity
}

type snapshot struct {
	Type    string   `json:"type"`
	Scene   string   `json:"scene"`
	Online  int      `json:"online"`
	Players []player `json:"players"`
}

type chat struct {
	Type  string `json:"type"`
	Scope string `json:"scope"`
	Scene string `json:"scene"`
	Text  string `json:"text"`
	identity
}
