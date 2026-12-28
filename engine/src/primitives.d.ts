import type * as T from 'three'

export type PrimitiveFinish = T.Material | T.ColorRepresentation
type Placement = [
  x: number, y: number, z: number, width: number, height: number, depth: number,
  finish: PrimitiveFinish, yaw?: number, pitch?: number, roll?: number,
]

export function createPrimitives(
  three: typeof T,
  emit: (geometry: T.BufferGeometry, finish: PrimitiveFinish, matrix: T.Matrix4) => void,
): {
  cube: T.BoxGeometry
  units: ReadonlySet<T.BufferGeometry>
  place(geometry: T.BufferGeometry, ...args: Placement): void
  box(...args: Placement): void
  panel(x: number, y: number, z: number, width: number, height: number, finish: PrimitiveFinish,
    yaw?: number, pitch?: number, roll?: number): void
  ball(x: number, y: number, z: number, rx: number, ry: number, rz: number, finish: PrimitiveFinish): void
  rod(x: number, y: number, z: number, endX: number, endY: number, endZ: number,
    radius: number, finish: PrimitiveFinish, segments?: number): void
}

export function prepareMerge(three: typeof T, geometry: T.BufferGeometry, tint: T.ColorRepresentation,
  x?: number, y?: number, z?: number, yaw?: number, pitch?: number, roll?: number, parent?: T.Matrix4): void

export function createPaintTools(three: typeof T, options?: {
  context?: CanvasRenderingContext2DSettings
  fit?: (canvas: HTMLCanvasElement) => HTMLCanvasElement
  letteringOptions?: T.MeshLambertMaterialParameters
}): {
  paint(width: number, height: number,
    draw: (context: CanvasRenderingContext2D, width: number, height: number) => void): T.CanvasTexture
  material(color: T.ColorRepresentation, options?: T.MeshLambertMaterialParameters): T.MeshLambertMaterial
  lettering(text: string, color: string, weight?: number | string, width?: number, height?: number,
    font?: string): T.MeshLambertMaterial
  contactShadow(options?: T.MeshBasicMaterialParameters): T.MeshBasicMaterial
  stuccoMap(random: () => number): T.CanvasTexture
}

export interface HandwritingOptions {
  size: number
  width?: number
  color?: CanvasRenderingContext2D['fillStyle']
  tool?: 'chalk' | 'pen' | 'pencil' | 'ballpoint' | 'red' | 'marker' | 'brush'
  writer?: string | number
  /** 0 表示工整，1 表示匆忙速记。 */
  speed?: number
  seed?: string | number
  align?: CanvasTextAlign
  baseline?: CanvasTextBaseline
}

export function loadHandwritingFonts(): Promise<void>
export function drawHandwriting(context: CanvasRenderingContext2D, text: string | number, x: number, y: number,
  options: HandwritingOptions): void
