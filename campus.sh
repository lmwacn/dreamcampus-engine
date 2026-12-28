#!/bin/sh
# 源码跟随引擎，二进制文件和存档留在调用项目。保留已有项目的相对数据库路径。
set -eu
home=$(CDPATH='' cd -P "$(dirname "$0")" && pwd)
if [ -z "${DREAMCAMPUS_PROJECT:-}" ]; then
  echo "请从独立项目运行 ./campus.sh，或用 DREAMCAMPUS_PROJECT 指定项目目录。" >&2
  exit 1
fi
root=$(CDPATH='' cd -P "$DREAMCAMPUS_PROJECT" && pwd)
if [ "$root" = "$home" ] || [ ! -f "$root/schools.json" ]; then
  echo "请指定包含 schools.json 的独立校园项目。" >&2
  exit 1
fi
runtime="$root/campus-server"
for tool in node npm go; do
  if ! command -v "$tool" >/dev/null; then
    echo "未找到 $tool，请先安装 Node.js、npm 和 Go 1.26 或更高版本。" >&2
    exit 1
  fi
done
node "$home/cli/ensure-engine.mjs" "$root" "$@"
mkdir -p "$runtime"
(cd "$home/server" && go build -o "$runtime/campus-server" .)
cd "$runtime"
exec ./campus-server -root "$root" -build "$@"
