import { fileURLToPath } from 'node:url'
import { linkEngine } from './init.mjs'
import { engineStatus, projects } from '../engine/toolkit/project.mjs'

try {
  const [root, ...args] = process.argv.slice(2)
  const home = fileURLToPath(new URL('../', import.meta.url))
  linkEngine(root)
  const flag = args.findIndex(arg => /^--?school(=|$)/.test(arg))
  const id = flag === -1 ? null : args[flag].split('=')[1] ?? args[flag+1]
  for (const p of projects(root)) {
    if (!id || p.id === id) engineStatus(home, root, p.directory)
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
