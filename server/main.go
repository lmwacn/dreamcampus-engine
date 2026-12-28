// 学校页面和联机 API 共用一个来源，浏览器无需配置服务器地址。
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"syscall"
	"time"

	"campus-server/internal/online"
)

// 监听通配地址时，把能在浏览器中直接打开的本机和局域网地址告诉房主。
func printEntrances(addr *net.TCPAddr) {
	if !addr.IP.IsUnspecified() {
		log.Printf("校园漫游已启动 http://%s/", addr)
		return
	}
	port := strconv.Itoa(addr.Port)
	log.Printf("校园漫游已启动 http://127.0.0.1:%s/", port)
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		log.Printf("无法读取局域网地址: %v", err)
		return
	}
	for _, item := range addrs {
		if network, ok := item.(*net.IPNet); ok && network.IP.To4() != nil && network.IP.IsPrivate() {
			log.Printf("局域网入口 http://%s/", net.JoinHostPort(network.IP.String(), port))
		}
	}
}

func main() {
	addr := flag.String("addr", "127.0.0.1:8080", "监听地址")
	root := flag.String("root", "..", "包含 schools.json 的项目根路径")
	database := flag.String("db", "data/campus.db", "SQLite 文件")
	selected := flag.String("school", "", "仅构建、检查和开放指定学校 ID，默认开放全部")
	build := flag.Bool("build", false, "启动前按学校配置安装依赖并构建")
	check := flag.Bool("check", false, "校验配置和网页文件后退出，不启动服务")
	flag.Parse()
	if flag.NArg() != 0 {
		log.Fatalf("无法识别的参数 %q，请用 -h 查看用法", flag.Args())
	}
	if err := run(*addr, *root, *database, *selected, *build, *check); err != nil {
		log.Fatal(err)
	}
}

func run(addr, root, database, selected string, build, check bool) (err error) {
	schools, err := loadSchools(root)
	if err != nil {
		return err
	}
	if selected != "" {
		schools, err = selectSchool(schools, selected)
		if err != nil {
			return err
		}
	}
	var ids []string
	for _, s := range schools {
		ids = append(ids, s.ID)
		if build {
			if err := buildSchool(filepath.Join(root, s.Directory)); err != nil {
				return fmt.Errorf("构建 %s 失败: %w", s.Name, err)
			}
		}
	}
	if err := checkSchools(root, schools); err != nil {
		return err
	}
	if check {
		log.Printf("已验证 %d 所学校 %v", len(ids), ids)
		return nil
	}
	listener, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	defer listener.Close()
	api, err := online.Open(database, ids)
	if err != nil {
		return fmt.Errorf("打开校园数据库失败: %w", err)
	}
	defer func() { err = errors.Join(err, api.Close()) }()
	handler, err := routes(root, schools, api)
	if err != nil {
		return err
	}
	srv := &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       75 * time.Second,
		MaxHeaderBytes:    32 << 10,
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	finished := make(chan error, 1)
	go func() { finished <- srv.Serve(listener) }()
	printEntrances(listener.Addr().(*net.TCPAddr))
	select {
	case err := <-finished:
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		return srv.Shutdown(shutdown)
	}
}
