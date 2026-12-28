// 管理员在数据库所在主机执行。此工具没有 HTTP 入口，也不接受网页传入的审核指令。
package main

import (
	"database/sql"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net/url"
	"os"
	"path/filepath"

	_ "modernc.org/sqlite"
)

const usage = "用法：photos -db 数据库路径 list [pending|private|public] | export 照片ID 文件名.jpg | approve 照片ID | reject 照片ID | hide 照片ID"

func main() {
	path := flag.String("db", "", "校园联机数据库路径")
	flag.Usage = func() { fmt.Fprintln(os.Stderr, usage) }
	flag.Parse()
	if err := run(*path, flag.Args(), os.Stdout); err != nil {
		log.Fatal(err)
	}
}

func run(path string, args []string, out io.Writer) error {
	if path == "" || len(args) == 0 {
		return errors.New(usage)
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	// 只打开已有数据库，避免路径输错时创建一套新的空库。
	u := url.URL{Scheme: "file", Path: filepath.ToSlash(abs), RawQuery: "mode=rw&_pragma=busy_timeout(5000)"}
	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		return err
	}
	defer db.Close()
	switch args[0] {
	case "list":
		state := "pending"
		if len(args) > 1 {
			state = args[1]
		}
		if len(args) > 2 || state != "private" && state != "pending" && state != "public" {
			return errors.New(usage)
		}
		rows, err := db.Query(`SELECT id,school_id,scene_id,x,y,z,yaw,pitch,pin_x,pin_y,year,note,datetime(created_at,'unixepoch')
			FROM campus_photos WHERE status=? ORDER BY created_at,id`, state)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id, school, scene, note, created string
			var x, y, z, yaw, pitch, pinX, pinY float64
			var year int
			if err := rows.Scan(&id, &school, &scene, &x, &y, &z, &yaw, &pitch, &pinX, &pinY, &year, &note, &created); err != nil {
				return err
			}
			if _, err := fmt.Fprintf(out, "%s  %s  %s UTC  %s · %s  位置 (%.2f, %.2f, %.2f)  朝向 (%.3f, %.3f)  标记 (%.3f, %.3f)  年份 %d  %q\n",
				id, state, created, school, scene, x, y, z, yaw, pitch, pinX, pinY, year, note); err != nil {
				return err
			}
		}
		return rows.Err()
	case "export":
		if len(args) != 3 {
			return errors.New(usage)
		}
		var data []byte
		if err := db.QueryRow("SELECT image FROM campus_photos WHERE id=?", args[1]).Scan(&data); err != nil {
			return err
		}
		file, err := os.OpenFile(args[2], os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return err
		}
		_, err = file.Write(data)
		if writeErr := errors.Join(err, file.Close()); writeErr != nil {
			return errors.Join(writeErr, os.Remove(args[2]))
		}
		return nil
	case "approve", "reject", "hide":
		if len(args) != 2 {
			return errors.New(usage)
		}
		from, to := "pending", "private"
		if args[0] == "approve" {
			to = "public"
		} else if args[0] == "hide" {
			from = "public"
		}
		result, err := db.Exec("UPDATE campus_photos SET status=? WHERE id=? AND status=?", to, args[1], from)
		if err != nil {
			return err
		}
		n, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if n != 1 {
			return fmt.Errorf("未更改照片，请核实 ID 及原状态是否为 %s", from)
		}
		_, err = fmt.Fprintln(out, args[1], to)
		return err
	default:
		return errors.New(usage)
	}
}
