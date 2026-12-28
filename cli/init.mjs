import { copyFileSync, existsSync, readFileSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { engineStatus } from '../engine/toolkit/project.mjs'
import { fileURLToPath } from 'node:url'

const home = realpathSync(fileURLToPath(new URL('../', import.meta.url)))

export function requireExternalProject(path) {
  const dir = realpathSync(path)
  const rel = relative(home, dir)
  if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
    throw Error('项目应放在引擎目录之外，请选择独立目录')
  return dir
}

// 仅在用户请求初始化后，把通用入口写入新项目。引擎自身不持有学校名单。
export function generateFiles(root, files) {
  for (const [name, destination] of Object.entries(files)) {
    const file = resolve(root, destination)
    mkdirSync(dirname(file), {recursive:true})
    copyFileSync(new URL('scaffold/' + name + '.in', import.meta.url), file)
  }
}

export function initWorkspace(directory) {
  const root = resolve(directory)
  requireExternalProject(dirname(root))
  mkdirSync(root)
  try {
    generateFiles(root, {
      'skill.md': '.agents/skills/dreamcampus/SKILL.md', 'readme.md': 'README.md',
      ignore: '.gitignore', 'launcher.mjs': 'scripts/dreamcampus.mjs',
      dreamcampus: 'dreamcampus', 'campus.sh': 'campus.sh',
    })
    writeFileSync(resolve(root, 'schools.json'), '[]\n')
    writeFileSync(resolve(root,'package.json'), JSON.stringify({name:'dreamcampus-project',private:true,
      dependencies:{'@dreamcampus/engine':engineSpec(root)}}, null, 2) + '\n')
    linkEngine(root, true)
    return { directory: root, engine: home }
  } catch (error) {
    rmSync(root, {recursive:true,force:true})
    throw error
  }
}

function engineSpec(root) {
  return 'file:' + relative(realpathSync(root), resolve(home,'engine')).split(sep).join('/')
}

// npm 在项目根目录创建一个本地目录链接。学校仅安装自己的第三方依赖。
export function linkEngine(directory, upgrade = false) {
  const root = requireExternalProject(directory)
  const target = resolve(root, 'node_modules/@dreamcampus/engine')
  const file = resolve(root,'package.json')
  const pkg = JSON.parse(readFileSync(file,'utf8'))
  if (!pkg.dependencies?.['@dreamcampus/engine']) throw Error('该项目未在根目录声明引擎依赖')
  if (upgrade || !existsSync(target)) {
    const args = upgrade ? ['install',engineSpec(root)] : ['ci']
    args.push('--offline','--ignore-scripts','--install-links=false','--no-audit','--no-fund')
    execFileSync('npm',args,{cwd:root,stdio:['ignore',2,2]})
  }
  return engineStatus(home, root)
}
