package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// 只比较 npm 锁文件中与依赖安装有关的字段，忽略其他平台的可选二进制包。
type dependency struct {
	Version   string
	Resolved  string
	Integrity string
	Optional  bool
}

func readPackages(name string) (map[string]dependency, error) {
	data, err := os.ReadFile(name)
	if err != nil {
		return nil, err
	}
	var lock struct{ Packages map[string]dependency }
	if err := json.Unmarshal(data, &lock); err != nil {
		return nil, fmt.Errorf("%s 格式不正确: %w", name, err)
	}
	if lock.Packages == nil {
		return nil, fmt.Errorf("%s 缺少 packages，请先更新 npm 锁文件", name)
	}
	return lock.Packages, nil
}

func installed(dir string) (bool, error) {
	required, err := readPackages(filepath.Join(dir, "package-lock.json"))
	if err != nil {
		return false, err
	}
	actual, err := readPackages(filepath.Join(dir, "node_modules", ".package-lock.json"))
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	for name, dep := range required {
		if !strings.HasPrefix(name, "node_modules/") || dep.Optional {
			continue
		}
		if actual[name] != dep {
			return false, nil
		}
		if _, err := os.Stat(filepath.Join(dir, name)); errors.Is(err, os.ErrNotExist) {
			return false, nil
		} else if err != nil {
			return false, err
		}
	}
	return true, nil
}

func buildSchool(dir string) error {
	npm := func(args ...string) error {
		cmd := exec.Command("npm", args...)
		cmd.Dir = dir
		cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
		return cmd.Run()
	}
	ready, err := installed(dir)
	if err != nil {
		return err
	}
	if !ready {
		// 即使构建机设置了 NODE_ENV=production，也需要 esbuild 等构建工具和平台包。
		if err := npm("ci", "--include=dev", "--include=optional", "--no-audit", "--no-fund"); err != nil {
			return err
		}
	}
	return npm("run", "build")
}
