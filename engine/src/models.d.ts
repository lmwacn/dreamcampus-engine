import type * as T from 'three'
import type { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'

export interface ModelSize { width: number; height: number; depth: number }
export interface ModelBounds extends ModelSize { x: number; y: number; z: number }
export interface ModelSpec {
  id: string
  kind: 'model'
  name: string
  /** 相对于学校的 src/，例如 models/monument.glb。 */
  src: string
  /** 旋转后包围盒底面中心，单位为米。 */
  x: number
  y?: number
  z: number
  /** 采用 Three.js 绕 Y 轴的弧度。 */
  yaw?: number
  scale?: number
  /** 显式尺寸采用缩放后、旋转前的米数。 */
  collision?: 'bounds' | 'none' | ModelSize
}
export interface ModelReport {
  bytes: number
  meshes: number
  primitives: number
  vertices: number
  triangles: number
  textures: number
  images: { mimeType: 'image/jpeg' | 'image/png'; bytes: number }[]
  bounds: { min: [number, number, number]; max: [number, number, number] }
  size: ModelSize
}
export interface CampusModel<Group = T.Group> {
  object: Group
  bounds: ModelBounds
  box: ModelBounds | null
}
export interface ModelOptions {
  /** 仅供无浏览器的几何与碰撞检查，跳过内嵌图片解码。 */
  geometryOnly?: boolean
}

type Bytes = ArrayBuffer | ArrayBufferView

export function validateModelSpec(spec: unknown): asserts spec is ModelSpec
export function inspectGLB(data: Bytes): ModelReport
export function loadCampusModel(three: typeof T, loader: typeof GLTFLoader, data: Bytes,
  spec: ModelSpec, options?: ModelOptions): Promise<CampusModel>
export function prepareCampusModels(three: typeof T, loader: typeof GLTFLoader, plan: { objects: readonly { kind: string }[] },
  files: Readonly<Record<string, Bytes>>, options?: ModelOptions): Promise<Map<string, CampusModel>>
