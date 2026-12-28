import type * as T from 'three'
import type { CampusModel, ModelSpec } from './models.js'

interface Position { x: number; z: number }
interface Point extends Position { y: number }
interface Footprint { width: number; depth: number }
interface NamedPosition extends Position { id: string; name: string }
interface Bounds { minX: number; maxX: number; minZ: number; maxZ: number }
interface Spawn extends Position { pitch?: number; yaw?: number }
interface Building extends NamedPosition, Footprint { kind: 'building'; floors: number }

export type CampusObject = Building | ModelSpec
  | NamedPosition & Footprint & { kind: 'road' }
  | NamedPosition & { kind: 'tree' | 'lamp' | 'bench' }

export interface CampusPlan {
  /** 单校区标识，默认 main。 */
  site?: string
  bounds?: Bounds
  spawn: Spawn
  objects: readonly CampusObject[]
}

export interface CampusView extends NamedPosition {
  site: string
  hash: string
  objectId?: string
  floor?: number
  foot: number
  yaw: number
  pitch: number
}

export type CampusIndexObject = {
  site: string
  source: string
} & (
  | Building & {
    height: number
    floorHeight: number
    entrance: Position
    stairs?: { x: number; startZ: number; endZ: number; returnX: number }
  }
  | NamedPosition & Footprint & { kind: 'tree' | 'lamp' | 'bench'; height: number }
  | NamedPosition & Footprint & { kind: 'road' }
  | ModelSpec
)

export interface CampusIndex {
  objects: CampusIndexObject[]
  views: CampusView[]
  bounds: Bounds
}

export const assetCatalog: readonly {
  id: CampusObject['kind']
  name: string
  description: string
  example?: Footprint & { floors?: number }
}[]

export interface BuiltCampus {
  scene: T.Scene
  spawn: Required<Spawn> & { foot: number }
  terrain: {
    contains(x: number, z: number, player?: object): boolean
    height(x: number, z: number): number
    roof(x: number, z: number): number
    blocked(x: number, z: number, foot: number, flying: boolean): boolean
    level(x: number, z: number, from: number): number
  }
  roomForPlayer(player: Position & { foot: number; flying: boolean }): string
  clearPath(from: Point, to: Point): boolean
  site: {
    trees: [number, number, number, number, number][]
    lamps: [number, number, number, number][]
    heightAt(x: number, z: number): number
    surfaces: Record<'glass' | 'paving' | 'lawn' | 'facade', T.MeshLambertMaterial[]>
  }
  update(clock: { daylight: number }, climate: { snow: number; grass: number }): void
}

export function inspectCampusPlan(plan: unknown): CampusIndex
export function buildCampusPlan(three: typeof T, plan: CampusPlan, options?: {
  /** 不含 # 的机位名，如 hall-2。 */
  view?: string
  models?: ReadonlyMap<string, CampusModel<T.Group>>
}): BuiltCampus
