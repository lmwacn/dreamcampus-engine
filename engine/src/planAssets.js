// Node 端只收录方案里引用的本地模型。浏览器直接读内嵌的二进制，不需要另开资源服务。
import { readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { inspectGLB, validateModelSpec } from './models.js'

export function readModelFiles(src, plan, onInspect) {
  const files = Object.create(null)
  for (const item of plan.objects) {
    if (item.kind !== 'model') continue
    validateModelSpec(item)
    const name = item.src
    if (Object.hasOwn(files, name)) continue
    const path = realpathSync(resolve(src, name))
    const local = relative(realpathSync(src), path).replaceAll('\\', '/')
    if (isAbsolute(local) || !local.startsWith('models/')) throw new Error('模型链接超出工程资源目录 ' + name)
    const bytes = readFileSync(path)
    try {
      const stats = inspectGLB(bytes)
      onInspect?.(name, stats)
    } catch (cause) {
      throw new Error(name + ' · ' + cause.message, { cause })
    }
    files[name] = bytes
  }
  return files
}

// Node 测试从磁盘读模型，esbuild 把同一份数据嵌入网页。路径只用作键，避免把文件名拼进 JS 语句。
export function embedCampusModels() {
  return {
    name: 'dreamcampus-models',
    setup(build) {
      let files
      build.onLoad({ filter: /[/\\]src[/\\]plan-files\.js$/ }, ({ path }) => {
        const src = resolve(path, '..')
        const plan = JSON.parse(readFileSync(join(src, 'campus.plan.json'), 'utf8'))
        files = Object.entries(readModelFiles(src, plan))
        const imports = files.map((_, i) => 'import bytes' + i + ' from "campus-glb:' + i + '"')
        const fields = files.map(([key], i) => JSON.stringify(key) + ':bytes' + i)
        return { contents: imports.join('\n') + '\nexport default {' + fields.join(',') + '}' }
      })
      build.onResolve({ filter: /^campus-glb:\d+$/ }, ({ path }) => ({ path: path.slice(11), namespace: 'campus-glb' }))
      build.onLoad({ filter: /.*/, namespace: 'campus-glb' }, ({ path }) => ({ contents: files[Number(path)][1], loader: 'binary' }))
    },
  }
}
