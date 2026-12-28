// 从一个明确的 Git 提交导出引擎，不读取项目目录、生成文件或用户数据。
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const git = (...args) => execFileSync('git', args, {cwd:root, maxBuffer:32*1024*1024})
const rev = git('rev-parse','HEAD').toString().trim()
const {version} = JSON.parse(git('show',rev+':engine/package.json'))
const prefix = 'dreamcampus-engine-' + version
const paths = [
  'README.md','LICENSE','NOTICE','dreamcampus','campus.sh','.agents/skills/dreamcampus','docs',
  'cli/create-school.mjs','cli/dreamcampus.mjs','cli/init.mjs','cli/ensure-engine.mjs','cli/scaffold',
  'engine/src','engine/scripts','engine/toolkit','engine/docs','engine/package.json','engine/package-lock.json',
  'engine/school.schema.json','engine/README.md','engine/使用说明.md',
  'server/go.mod','server/go.sum','server/hall','server/cmd/photos','server/*.go','server/internal/online/*.go',
  'server/nginx.conf.example','server/联机协议.md',
]

// git archive 把普通文件标为 DOS，旧版 macOS unzip 会按本地代码页重解 UTF-8 文件名。
// 只补当前 Git 小型 ZIP 的中央目录，保留可执行文件原有的 Unix 权限和所有压缩内容。
function setUnixPermissions(zip) {
  const end = zip.lastIndexOf('PK\x05\x06')
  if (end < 0 || end + 22 > zip.length || end + 22 + zip.readUInt16LE(end + 20) !== zip.length)
    throw new Error('找不到 Git ZIP 目录尾部')
  const count = zip.readUInt16LE(end + 10)
  let entry = zip.readUInt32LE(end + 16)
  if (entry + zip.readUInt32LE(end + 12) !== end) throw new Error('Git ZIP 目录范围不符')
  for (let i = 0; i < count; i++) {
    if (entry + 46 > end || zip.readUInt32LE(entry) !== 0x02014b50) throw new Error('无效的 Git ZIP 目录项')
    const attributes = entry + 38
    if (zip[entry + 5] === 0 && zip.readUInt16LE(attributes + 2) === 0) {
      const directory = zip[attributes] & 0x10
      zip.writeUInt16LE(0x0317, entry + 4) // 与 Git 已写入的 Unix 文件一致
      zip.writeUInt16LE(directory ? 0o40755 : 0o100644, attributes + 2)
    }
    // 固定头部之后依次是文件名、扩展字段和注释，长度均按字节计算。
    entry += 46 + zip.readUInt16LE(entry + 28) + zip.readUInt16LE(entry + 30) + zip.readUInt16LE(entry + 32)
  }
  if (entry !== end) throw new Error('Git ZIP 目录项数量不符')
}

if (process.argv.length > 3) throw Error('用法  node cli/export-engine.mjs [输出文件.zip]')
const target = resolve(process.argv[2] ?? (prefix + '.zip'))
const archive = git('archive', '--format=zip', '--prefix='+prefix+'/', rev, '--', ...paths,
  ':(exclude)server/**/*_test.go', ':(exclude)server/*_test.go')
setUnixPermissions(archive)
writeFileSync(target, archive, {flag:'wx'})
console.log('已导出造梦校园引擎 ' + target)
