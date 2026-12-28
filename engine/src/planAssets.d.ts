import type { ModelReport } from './models.js'
import type { CampusPlan } from './construction.js'
import type { Plugin } from 'esbuild'

export function readModelFiles(src: string, plan: CampusPlan,
  onInspect?: (name: string, stats: ModelReport) => void): Record<string, Uint8Array>
export function embedCampusModels(): Plugin
