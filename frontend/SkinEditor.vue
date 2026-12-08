<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { SkinAccount, SkinItem, SkinModel } from './skin-types'
import PixelLoader from './PixelLoader.vue'

const props = defineProps<{
  account?: SkinAccount
  currentSkinPng?: string
  currentSkinName?: string
  currentSkinModel?: SkinModel
  notify: (message: string, error?: boolean) => void
}>()

const emit = defineEmits<{
  saved: [item: SkinItem, apply: boolean]
}>()

const api = window.launcher

type ToolId = 'pencil' | 'noise' | 'lighten' | 'darken' | 'bucket' | 'eraser' | 'eyedropper'
type LayerId = 'inner' | 'outer'
type PartId = 'head' | 'body' | 'leftArm' | 'rightArm' | 'leftLeg' | 'rightLeg'
type FaceId = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom'
type ViewMode = 'split' | '3d' | '2d'

interface BoxSpec {
  id: PartId
  pos: [number, number, number]
  pivot: [number, number, number]
  size: [number, number, number]
  outer: [number, number, number]
  uvIn: [number, number]
  uvOut: [number, number]
}

interface FaceRect {
  x: number
  y: number
  w: number
  h: number
}

interface Hit3D {
  t: number
  part: PartId
  layer: LayerId
  face: FaceId
  faceRect: FaceRect
  lx: number
  ly: number
  u: number
  v: number
}

const PART_NAMES: Record<PartId, string> = {
  head: '头部',
  body: '躯干',
  leftArm: '左臂',
  rightArm: '右臂',
  leftLeg: '左腿',
  rightLeg: '右腿',
}
const FACE_NAMES: Record<FaceId, string> = {
  front: '正面',
  back: '背面',
  left: '左侧',
  right: '右侧',
  top: '顶面',
  bottom: '底面',
}
const PRESET_COLORS = [
  '#f8d5b8', '#e5b592', '#c69571', '#8d5d3e', '#1e1b2e', '#4a2e1b', '#eab308', '#f8fafc',
  '#ef4444', '#f97316', '#facc15', '#22c55e', '#06b6d4', '#2563eb', '#8b5cf6', '#ec4899',
]

const FACES: { name: FaceId; normal: [number, number, number]; corners: [number, number, number, number, number][] }[] = [
  { name: 'front',  normal: [0, 0, 1],  corners: [[-1, 1, 1, 0, 0], [-1,-1, 1, 0, 1], [ 1,-1, 1, 1, 1], [ 1, 1, 1, 1, 0]] },
  { name: 'back',   normal: [0, 0,-1],  corners: [[ 1, 1,-1, 0, 0], [ 1,-1,-1, 0, 1], [-1,-1,-1, 1, 1], [-1, 1,-1, 1, 0]] },
  { name: 'left',   normal: [1, 0, 0],  corners: [[ 1, 1, 1, 0, 0], [ 1,-1, 1, 0, 1], [ 1,-1,-1, 1, 1], [ 1, 1,-1, 1, 0]] },
  { name: 'right',  normal: [-1,0, 0],  corners: [[-1, 1,-1, 0, 0], [-1,-1,-1, 0, 1], [-1,-1, 1, 1, 1], [-1, 1, 1, 1, 0]] },
  { name: 'top',    normal: [0, 1, 0],  corners: [[-1, 1,-1, 0, 0], [-1, 1, 1, 0, 1], [ 1, 1, 1, 1, 1], [ 1, 1,-1, 1, 0]] },
  { name: 'bottom', normal: [0,-1, 0],  corners: [[-1,-1, 1, 0, 0], [-1,-1,-1, 0, 1], [ 1,-1,-1, 1, 1], [ 1,-1, 1, 1, 0]] },
]

// Reactive UI state
const glCanvasRef = ref<HTMLCanvasElement | null>(null)
const uvCanvasRef = ref<HTMLCanvasElement | null>(null)
const fileInputRef = ref<HTMLInputElement | null>(null)

const tool = ref<ToolId>('pencil')
const brushSize = ref<1 | 2 | 3>(1)
const color = ref('#2563eb')
const colorHexText = ref('#2563EB')
const layer = ref<LayerId>('inner')
const showOuter = ref(true)
const mirror = ref(true)
const model = ref<SkinModel>('classic')
const showGrid = ref(true)
const animatePose = ref(false)
const viewMode = ref<ViewMode>('split')
const orbitMode = ref(false)
const templateKey = ref<'pizza' | 'steve' | 'mannequin' | 'blank'>('pizza')
const skinName = ref('我的自定义皮肤')
const saving = ref(false)
const applying = ref(false)
const exporting = ref(false)
const webglError = ref(false)

const visibleParts = ref<Record<PartId, boolean>>({
  head: true,
  body: true,
  leftArm: true,
  rightArm: true,
  leftLeg: true,
  rightLeg: true,
})
const recentColors = ref<string[]>(['#2563eb', '#f97316', '#22c55e', '#ef4444', '#f8d5b8', '#1e293b'])
const hoverText = ref('左键绘画 · 右键/空白处拖动旋转 · 滚轮缩放 · Alt 吸色')
const uvCoordText = ref('-- , --')

// 2D UV Viewport transform (zoom & pan)
const uvZoom = ref(1)
const uvPanX = ref(0) // in 64x64 texture pixels (offset of top-left visible pixel)
const uvPanY = ref(0)
const uvHover = ref<{ u: number; v: number } | null>(null)
const uvFocusKey = ref<'all' | 'head' | 'hat' | 'body' | 'arms' | 'legs'>('all')

const uvZoomPercent = computed(() => Math.round(uvZoom.value * 100) + '%')
const canApply = computed(() => Boolean(props.account) && !saving.value && !applying.value)
const isPresetColor = computed(() => PRESET_COLORS.includes(color.value.toLowerCase()))

function isLightSwatch(hex: string) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return false
  const n = parseInt(m[1], 16)
  const r = (n >> 16) & 255
  const g = (n >> 8) & 255
  const b = n & 255
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.72
}

// Offscreen 64x64 pixel buffer
const texCanvas = document.createElement('canvas')
texCanvas.width = 64
texCanvas.height = 64
const texCtx = texCanvas.getContext('2d', { willReadFrequently: true })!
texCtx.imageSmoothingEnabled = false

// Undo / Redo history
const MAX_HISTORY = 50
const history: ImageData[] = []
const historyIndex = ref(-1)
const canUndo = computed(() => historyIndex.value > 0)
const canRedo = computed(() => historyIndex.value >= 0 && historyIndex.value < history.length - 1)

let hovered3D: Hit3D | null = null
let gl: WebGLRenderingContext | null = null
let prog: WebGLProgram | null = null
let glTex: WebGLTexture | null = null
let vbo: WebGLBuffer | null = null
let ibo: WebGLBuffer | null = null
let loc: {
  aPos: number
  aNorm: number
  aUV: number
  aFaceUV: number
  aFaceSize: number
  uMVP: WebGLUniformLocation | null
  uNormMat: WebGLUniformLocation | null
  uTex: WebGLUniformLocation | null
  uIsOuter: WebGLUniformLocation | null
  uShowGrid: WebGLUniformLocation | null
  uHoverRect: WebGLUniformLocation | null
} | null = null

const cam = { yaw: 0.42, pitch: 0.14, dist: 56, targetY: -8 }
let animTime = 0
let rafId = 0
let lastFrame = 0
let resizeObs: ResizeObserver | null = null

function clamp(n: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, n))
}
function clamp255(n: number) {
  return Math.max(0, Math.min(255, Math.round(n)))
}
function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '')
  const n = parseInt(clean, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}
function rgbToHex(r: number, g: number, b: number) {
  return '#' + [r, g, b].map((v) => clamp255(v).toString(16).padStart(2, '0')).join('')
}

function getBoxSpecs(): BoxSpec[] {
  const aw = model.value === 'slim' ? 3 : 4
  const armX = 4 + aw / 2
  return [
    { id: 'head',     pos: [0, 4, 0],     pivot: [0, 0, 0],    size: [8, 8, 8],   outer: [9, 9, 9],           uvIn: [0, 0],   uvOut: [32, 0] },
    { id: 'body',     pos: [0, -6, 0],    pivot: [0, -6, 0],   size: [8, 12, 4],  outer: [8.5, 12.5, 4.5],    uvIn: [16, 16], uvOut: [16, 32] },
    { id: 'rightArm', pos: [-armX, -6, 0],pivot: [-5, -2, 0],  size: [aw, 12, 4], outer: [aw + 0.5, 12.5, 4.5], uvIn: [40, 16], uvOut: [40, 32] },
    { id: 'leftArm',  pos: [armX, -6, 0], pivot: [5, -2, 0],   size: [aw, 12, 4], outer: [aw + 0.5, 12.5, 4.5], uvIn: [32, 48], uvOut: [48, 48] },
    { id: 'rightLeg', pos: [-2, -18, 0],  pivot: [-2, -12, 0], size: [4, 12, 4],  outer: [4.5, 12.5, 4.5],    uvIn: [0, 16],  uvOut: [0, 32] },
    { id: 'leftLeg',  pos: [2, -18, 0],   pivot: [2, -12, 0],  size: [4, 12, 4],  outer: [4.5, 12.5, 4.5],    uvIn: [16, 48], uvOut: [0, 48] },
  ]
}

function getFaceUVRect(u: number, v: number, w: number, h: number, d: number, face: FaceId): FaceRect {
  switch (face) {
    case 'front':  return { x: u + d,         y: v + d, w, h }
    case 'back':   return { x: u + w + 2 * d, y: v + d, w, h }
    case 'left':   return { x: u + w + d,     y: v + d, w: d, h }
    case 'right':  return { x: u,             y: v + d, w: d, h }
    case 'top':    return { x: u + d,         y: v,     w, h: d }
    case 'bottom': return { x: u + w + d,     y: v,     w, h: d }
  }
}

function isOuterUVCoord(u: number, v: number): boolean {
  if (u >= 32 && u < 64 && v >= 0 && v < 16) return true // hat
  if (u >= 0 && u < 56 && v >= 32 && v < 48) return true // jacket, right sleeve, right pants
  if (u >= 0 && u < 16 && v >= 48 && v < 64) return true // left pants
  if (u >= 48 && u < 64 && v >= 48 && v < 64) return true // left sleeve
  return false
}

// =========================================================================
// History & Templates
// =========================================================================
function pushHistory() {
  const snap = texCtx.getImageData(0, 0, 64, 64)
  history.splice(historyIndex.value + 1)
  history.push(snap)
  if (history.length > MAX_HISTORY) history.shift()
  historyIndex.value = history.length - 1
}

function undo() {
  if (!canUndo.value) return
  historyIndex.value--
  texCtx.putImageData(history[historyIndex.value], 0, 0)
  syncTexture()
}

function redo() {
  if (!canRedo.value) return
  historyIndex.value++
  texCtx.putImageData(history[historyIndex.value], 0, 0)
  syncTexture()
}

function rectNoise(x: number, y: number, w: number, h: number, baseHex: string, jitter = 8) {
  const [r, g, b] = hexToRgb(baseHex)
  for (let dy = 0; dy < h; dy++) {
    for (let dx = 0; dx < w; dx++) {
      const seed = Math.sin((x + dx) * 12.9898 + (y + dy) * 78.233) * 43758.5453
      const frac = seed - Math.floor(seed)
      const n = Math.round(frac * jitter * 2 - jitter)
      texCtx.fillStyle = rgbToHex(clamp255(r + n), clamp255(g + n), clamp255(b + n))
      texCtx.fillRect(x + dx, y + dy, 1, 1)
    }
  }
}

let templateLoadToken = 0

function loadTemplate(kind: 'pizza' | 'steve' | 'mannequin' | 'blank') {
  const token = ++templateLoadToken
  templateKey.value = kind
  if (kind === 'steve') {
    const img = new Image()
    img.onload = () => {
      if (token !== templateLoadToken) return
      texCtx.clearRect(0, 0, 64, 64)
      texCtx.drawImage(img, 0, 0, 64, 64)
      model.value = 'classic'
      pushHistory()
      syncTexture()
    }
    img.src = 'steve.png'
    return
  }
  texCtx.clearRect(0, 0, 64, 64)
  const specs = getBoxSpecs()
  if (kind === 'blank') {
    for (const s of specs) {
      const [w, h, d] = s.size
      const [u, v] = s.uvIn
      for (const f of FACES) {
        const r = getFaceUVRect(u, v, w, h, d, f.name)
        texCtx.fillStyle = '#e2e8f0'
        texCtx.fillRect(r.x, r.y, r.w, r.h)
      }
    }
  } else if (kind === 'mannequin') {
    for (const s of specs) {
      const [w, h, d] = s.size
      const [u, v] = s.uvIn
      for (const f of FACES) {
        const r = getFaceUVRect(u, v, w, h, d, f.name)
        texCtx.fillStyle = '#f8fafc'
        texCtx.fillRect(r.x, r.y, r.w, r.h)
      }
    }
    texCtx.fillStyle = '#111827'
    texCtx.fillRect(9, 10, 1, 1); texCtx.fillRect(14, 10, 1, 1)
    texCtx.fillRect(9, 12, 1, 1); texCtx.fillRect(14, 12, 1, 1)
    texCtx.fillRect(10, 13, 4, 1)
  } else {
    rectNoise(0, 0, 32, 16, '#f6cfb2', 5)
    rectNoise(8, 0, 8, 8, '#1e1b2e', 6); rectNoise(0, 8, 8, 5, '#1e1b2e', 6)
    rectNoise(16, 8, 8, 5, '#1e1b2e', 6); rectNoise(24, 8, 8, 7, '#1e1b2e', 6)
    rectNoise(8, 8, 8, 2, '#1e1b2e', 5)
    texCtx.fillStyle = '#1e1b2e'; texCtx.fillRect(9, 11, 2, 2); texCtx.fillRect(13, 11, 2, 2)
    texCtx.fillStyle = '#ffffff'; texCtx.fillRect(9, 11, 1, 1); texCtx.fillRect(13, 11, 1, 1)
    texCtx.fillStyle = '#f97316'; texCtx.fillRect(11, 14, 2, 1)
    rectNoise(32, 0, 32, 10, '#f97316', 7)
    texCtx.clearRect(40, 8, 8, 8)
    texCtx.fillStyle = '#111827'; texCtx.fillRect(34, 10, 4, 4); texCtx.fillRect(50, 10, 4, 4)
    texCtx.fillStyle = '#facc15'; texCtx.fillRect(35, 11, 2, 2); texCtx.fillRect(51, 11, 2, 2)
    rectNoise(16, 16, 24, 16, '#18181b', 6)
    texCtx.fillStyle = '#facc15'; texCtx.fillRect(22, 22, 4, 1); texCtx.fillRect(23, 23, 3, 2); texCtx.fillRect(24, 25, 1, 1)
    texCtx.fillStyle = '#ef4444'; texCtx.fillRect(23, 23, 1, 1); texCtx.fillRect(25, 24, 1, 1)
    rectNoise(16, 36, 24, 12, '#27272a', 5)
    texCtx.clearRect(21, 36, 6, 12)
    rectNoise(40, 16, 16, 16, '#18181b', 6); rectNoise(40, 29, 16, 3, '#f6cfb2', 4)
    rectNoise(32, 48, 16, 16, '#18181b', 6); rectNoise(32, 61, 16, 3, '#f6cfb2', 4)
    rectNoise(40, 42, 16, 3, '#f97316', 5); rectNoise(48, 58, 16, 3, '#f97316', 5)
    rectNoise(0, 16, 16, 16, '#334155', 7); rectNoise(0, 29, 16, 3, '#f8fafc', 4)
    rectNoise(16, 48, 16, 16, '#334155', 7); rectNoise(16, 61, 16, 3, '#f8fafc', 4)
  }
  pushHistory()
  syncTexture()
}

function loadImageSrcIntoCanvas(src: string, label?: string, nextModel?: SkinModel) {
  const img = new Image()
  img.onload = () => {
    texCtx.clearRect(0, 0, 64, 64)
    if (img.width === 64 && img.height === 32) {
      // Upgrade 64x32 legacy skin into 64x64 layout (mirror right limbs onto left limbs)
      texCtx.drawImage(img, 0, 0, 64, 32)
      texCtx.drawImage(img, 0, 16, 16, 16, 16, 48, 16, 16)
      texCtx.drawImage(img, 40, 16, 16, 16, 32, 48, 16, 16)
    } else {
      texCtx.drawImage(img, 0, 0, 64, 64)
    }
    if (nextModel) model.value = nextModel
    if (label) skinName.value = label.slice(0, 32)
    pushHistory()
    syncTexture()
    props.notify(`已载入「${label || '皮肤'}」进行编辑`)
  }
  img.onerror = () => props.notify('无法载入这张皮肤图片', true)
  img.src = src
}

function loadCurrentSelectedSkin() {
  if (!props.currentSkinPng) {
    props.notify('当前没有可载入的选中皮肤', true)
    return
  }
  loadImageSrcIntoCanvas(
    props.currentSkinPng,
    props.currentSkinName ? `${props.currentSkinName} · 改` : '我的自定义皮肤',
    props.currentSkinModel || 'classic',
  )
}

function onTemplateChange(event: Event) {
  const val = (event.target as HTMLSelectElement).value as 'pizza' | 'steve' | 'mannequin' | 'blank'
  loadTemplate(val)
}

function triggerImportPng() {
  fileInputRef.value?.click()
}

function onFilePicked(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  const url = URL.createObjectURL(file)
  const cleanName = file.name.replace(/\.png$/i, '')
  const img = new Image()
  img.onload = () => {
    URL.revokeObjectURL(url)
    texCtx.clearRect(0, 0, 64, 64)
    if (img.width === 64 && img.height === 32) {
      texCtx.drawImage(img, 0, 0, 64, 32)
      texCtx.drawImage(img, 0, 16, 16, 16, 16, 48, 16, 16)
      texCtx.drawImage(img, 40, 16, 16, 16, 32, 48, 16, 16)
    } else {
      texCtx.drawImage(img, 0, 0, 64, 64)
    }
    skinName.value = cleanName.slice(0, 32) || '自定义皮肤'
    pushHistory()
    syncTexture()
    props.notify(`已导入「${file.name}」`)
  }
  img.onerror = () => {
    URL.revokeObjectURL(url)
    props.notify('无法读取所选 PNG 图片', true)
  }
  img.src = url
}

// =========================================================================
// Pure WebGL 3D Renderer + Exact Ray-vs-OBB Picker
// =========================================================================
const vsSrc = `
  attribute vec3 aPos;
  attribute vec3 aNorm;
  attribute vec2 aUV;
  attribute vec2 aFaceUV;
  attribute vec2 aFaceSize;
  uniform mat4 uMVP;
  uniform mat3 uNormMat;
  varying vec2 vUV;
  varying vec3 vNorm;
  varying vec2 vFaceUV;
  varying vec2 vFaceSize;
  void main() {
    gl_Position = uMVP * vec4(aPos, 1.0);
    vUV = aUV;
    vNorm = normalize(uNormMat * aNorm);
    vFaceUV = aFaceUV;
    vFaceSize = aFaceSize;
  }
`
const fsSrc = `
  precision mediump float;
  uniform sampler2D uTex;
  uniform float uIsOuter;
  uniform float uShowGrid;
  uniform vec4 uHoverRect;
  varying vec2 vUV;
  varying vec3 vNorm;
  varying vec2 vFaceUV;
  varying vec2 vFaceSize;
  void main() {
    vec4 col = texture2D(uTex, vUV);
    if (uIsOuter > 0.5 && col.a < 0.05) discard;
    if (uIsOuter < 0.5 && col.a < 0.05) {
      col = vec4(0.86, 0.89, 0.94, 1.0);
    }
    vec3 lightDir = normalize(vec3(0.35, 0.72, 0.60));
    float diff = max(dot(normalize(vNorm), lightDir), 0.0);
    float shade = 0.88 + 0.14 * diff;
    vec3 rgb = min(col.rgb * shade, vec3(1.0));

    if (uShowGrid > 0.5) {
      vec2 cell = fract(vFaceUV * vFaceSize);
      float edge = step(cell.x, 0.055) + step(0.945, cell.x) + step(cell.y, 0.055) + step(0.945, cell.y);
      if (edge > 0.0) {
        float lum = dot(rgb, vec3(0.299, 0.587, 0.114));
        vec3 gridCol = lum > 0.55 ? vec3(0.08, 0.12, 0.2) : vec3(1.0, 1.0, 1.0);
        rgb = mix(rgb, gridCol, 0.16);
      }
    }

    if (uHoverRect.x >= 0.0 &&
        vUV.x >= uHoverRect.x && vUV.x <= uHoverRect.z &&
        vUV.y >= uHoverRect.y && vUV.y <= uHoverRect.w) {
      vec2 localP = (vUV - uHoverRect.xy) / max(uHoverRect.zw - uHoverRect.xy, vec2(0.0001));
      float border = step(localP.x, 0.14) + step(0.86, localP.x) + step(localP.y, 0.14) + step(0.86, localP.y);
      rgb = mix(rgb, vec3(0.15, 0.85, 1.0), border > 0.0 ? 0.92 : 0.35);
    }

    gl_FragColor = vec4(rgb, 1.0);
  }
`

function initWebGL(): boolean {
  const canvas = glCanvasRef.value
  if (!canvas) return false
  gl = canvas.getContext('webgl', { alpha: true, antialias: true, preserveDrawingBuffer: true })
  if (!gl) {
    webglError.value = true
    return false
  }
  const compile = (type: number, src: string) => {
    const s = gl!.createShader(type)!
    gl!.shaderSource(s, src)
    gl!.compileShader(s)
    if (!gl!.getShaderParameter(s, gl!.COMPILE_STATUS)) throw new Error(gl!.getShaderInfoLog(s) || 'Shader error')
    return s
  }
  try {
    prog = gl.createProgram()!
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsSrc))
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fsSrc))
    gl.linkProgram(prog)
    gl.useProgram(prog)
    loc = {
      aPos: gl.getAttribLocation(prog, 'aPos'),
      aNorm: gl.getAttribLocation(prog, 'aNorm'),
      aUV: gl.getAttribLocation(prog, 'aUV'),
      aFaceUV: gl.getAttribLocation(prog, 'aFaceUV'),
      aFaceSize: gl.getAttribLocation(prog, 'aFaceSize'),
      uMVP: gl.getUniformLocation(prog, 'uMVP'),
      uNormMat: gl.getUniformLocation(prog, 'uNormMat'),
      uTex: gl.getUniformLocation(prog, 'uTex'),
      uIsOuter: gl.getUniformLocation(prog, 'uIsOuter'),
      uShowGrid: gl.getUniformLocation(prog, 'uShowGrid'),
      uHoverRect: gl.getUniformLocation(prog, 'uHoverRect'),
    }
    glTex = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, glTex)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    vbo = gl.createBuffer()
    ibo = gl.createBuffer()
    webglError.value = false
    return true
  } catch {
    webglError.value = true
    return false
  }
}

function mat4Mul(a: Float32Array, b: Float32Array) {
  const out = new Float32Array(16)
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[0 * 4 + r] * b[c * 4 + 0] +
        a[1 * 4 + r] * b[c * 4 + 1] +
        a[2 * 4 + r] * b[c * 4 + 2] +
        a[3 * 4 + r] * b[c * 4 + 3]
    }
  }
  return out
}
function mat4Perspective(fovRad: number, aspect: number, near: number, far: number) {
  const f = 1 / Math.tan(fovRad / 2)
  const nf = 1 / (near - far)
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ])
}
function mat4LookAt(eye: [number, number, number], target: [number, number, number], up: [number, number, number]) {
  const zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2]
  let len = Math.hypot(zx, zy, zz) || 1
  const fz = [zx / len, zy / len, zz / len]
  const xx = up[1] * fz[2] - up[2] * fz[1]
  const xy = up[2] * fz[0] - up[0] * fz[2]
  const xz = up[0] * fz[1] - up[1] * fz[0]
  len = Math.hypot(xx, xy, xz) || 1
  const fx = [xx / len, xy / len, xz / len]
  const fy = [fz[1] * fx[2] - fz[2] * fx[1], fz[2] * fx[0] - fz[0] * fx[2], fz[0] * fx[1] - fz[1] * fx[0]]
  return new Float32Array([
    fx[0], fy[0], fz[0], 0,
    fx[1], fy[1], fz[1], 0,
    fx[2], fy[2], fz[2], 0,
    -(fx[0] * eye[0] + fx[1] * eye[1] + fx[2] * eye[2]),
    -(fy[0] * eye[0] + fy[1] * eye[1] + fy[2] * eye[2]),
    -(fz[0] * eye[0] + fz[1] * eye[1] + fz[2] * eye[2]),
    1,
  ])
}
function mat4Translate(x: number, y: number, z: number) {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1])
}
function mat4RotateX(a: number) {
  const c = Math.cos(a), s = Math.sin(a)
  return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1])
}
function mat4RotateY(a: number) {
  const c = Math.cos(a), s = Math.sin(a)
  return new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1])
}
function mat4RotateZ(a: number) {
  const c = Math.cos(a), s = Math.sin(a)
  return new Float32Array([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
}
function mat4TransformPoint(m: Float32Array, p: [number, number, number]): [number, number, number] {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ]
}
function mat4InvertRigid(m: Float32Array) {
  const tx = m[12], ty = m[13], tz = m[14]
  return new Float32Array([
    m[0], m[4], m[8], 0,
    m[1], m[5], m[9], 0,
    m[2], m[6], m[10], 0,
    -(m[0] * tx + m[1] * ty + m[2] * tz),
    -(m[4] * tx + m[5] * ty + m[6] * tz),
    -(m[8] * tx + m[9] * ty + m[10] * tz),
    1,
  ])
}
function mat4TransformDir(m: Float32Array, d: [number, number, number]): [number, number, number] {
  return [
    m[0] * d[0] + m[4] * d[1] + m[8] * d[2],
    m[1] * d[0] + m[5] * d[1] + m[9] * d[2],
    m[2] * d[0] + m[6] * d[1] + m[10] * d[2],
  ]
}

function getCameraEye(): [number, number, number] {
  const cp = Math.cos(cam.pitch)
  return [
    Math.sin(cam.yaw) * cp * cam.dist,
    cam.targetY + Math.sin(cam.pitch) * cam.dist,
    Math.cos(cam.yaw) * cp * cam.dist,
  ]
}

function getPartModelMatrix(spec: BoxSpec) {
  let rx = 0, ry = 0, rz = 0
  if (animatePose.value) {
    const t = animTime
    if (spec.id === 'head') { ry = Math.sin(t * 1.4) * 0.2; rz = Math.sin(t * 0.9) * 0.1 }
    if (spec.id === 'rightArm') { rx = Math.sin(t * 2.5) * 0.42; rz = -0.07 }
    if (spec.id === 'leftArm') { rx = -Math.sin(t * 2.5) * 0.42; rz = 0.07 }
    if (spec.id === 'rightLeg') { rx = -Math.sin(t * 2.5) * 0.32 }
    if (spec.id === 'leftLeg') { rx = Math.sin(t * 2.5) * 0.32 }
  }
  const [px, py, pz] = spec.pivot
  const [cx, cy, cz] = spec.pos
  let m = mat4Translate(px, py, pz)
  if (rz) m = mat4Mul(m, mat4RotateZ(rz))
  if (ry) m = mat4Mul(m, mat4RotateY(ry))
  if (rx) m = mat4Mul(m, mat4RotateX(rx))
  return mat4Mul(m, mat4Translate(cx - px, cy - py, cz - pz))
}

function buildBoxBuffers(boxSize: [number, number, number], uvOrigin: [number, number], texSize: [number, number, number]) {
  const [bw, bh, bd] = boxSize
  const [tw, th, td] = texSize
  const hx = bw / 2, hy = bh / 2, hz = bd / 2
  const verts: number[] = []
  const idx: number[] = []
  let vi = 0
  for (const face of FACES) {
    const r = getFaceUVRect(uvOrigin[0], uvOrigin[1], tw, th, td, face.name)
    const u0 = r.x / 64, v0 = r.y / 64, u1 = (r.x + r.w) / 64, v1 = (r.y + r.h) / 64
    for (const c of face.corners) {
      const px = c[0] * hx, py = c[1] * hy, pz = c[2] * hz
      const fu = c[3], fv = c[4]
      const u = u0 + fu * (u1 - u0)
      const v = v0 + fv * (v1 - v0)
      verts.push(px, py, pz, face.normal[0], face.normal[1], face.normal[2], u, v, fu, fv, r.w, r.h)
    }
    idx.push(vi, vi + 1, vi + 2, vi, vi + 2, vi + 3)
    vi += 4
  }
  return { verts: new Float32Array(verts), idx: new Uint16Array(idx) }
}

function render3D() {
  const canvas = glCanvasRef.value
  if (!canvas || !gl || !prog || !loc || !glTex || !vbo || !ibo) return
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const w = Math.max(1, Math.floor(canvas.clientWidth * dpr))
  const h = Math.max(1, Math.floor(canvas.clientHeight * dpr))
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w
    canvas.height = h
  }
  gl.viewport(0, 0, w, h)
  gl.clearColor(0, 0, 0, 0)
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
  gl.enable(gl.DEPTH_TEST)
  gl.enable(gl.BLEND)
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)

  const proj = mat4Perspective(40 * Math.PI / 180, w / h, 0.5, 200)
  const view = mat4LookAt(getCameraEye(), [0, cam.targetY, 0], [0, 1, 0])
  const vp = mat4Mul(proj, view)

  gl.useProgram(prog)
  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(gl.TEXTURE_2D, glTex)
  gl.uniform1i(loc.uTex, 0)
  gl.uniform1f(loc.uShowGrid, showGrid.value ? 1.0 : 0.0)

  const specs = getBoxSpecs()
  const layers: LayerId[] = showOuter.value ? ['inner', 'outer'] : ['inner']

  for (const lyr of layers) {
    const isOuter = lyr === 'outer'
    gl.uniform1f(loc.uIsOuter, isOuter ? 1.0 : 0.0)
    if (isOuter) {
      gl.disable(gl.CULL_FACE)
    } else {
      gl.enable(gl.CULL_FACE)
      gl.cullFace(gl.BACK)
    }

    for (const spec of specs) {
      if (!visibleParts.value[spec.id]) continue
      const m = getPartModelMatrix(spec)
      const mvp = mat4Mul(vp, m)
      gl.uniformMatrix4fv(loc.uMVP, false, mvp)
      gl.uniformMatrix3fv(loc.uNormMat, false, new Float32Array([
        m[0], m[1], m[2],
        m[4], m[5], m[6],
        m[8], m[9], m[10],
      ]))

      if (hovered3D && hovered3D.part === spec.id && hovered3D.layer === lyr) {
        gl.uniform4f(loc.uHoverRect, hovered3D.u / 64, hovered3D.v / 64, (hovered3D.u + 1) / 64, (hovered3D.v + 1) / 64)
      } else {
        gl.uniform4f(loc.uHoverRect, -1, -1, -1, -1)
      }

      const geo = buildBoxBuffers(isOuter ? spec.outer : spec.size, isOuter ? spec.uvOut : spec.uvIn, spec.size)
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo)
      gl.bufferData(gl.ARRAY_BUFFER, geo.verts, gl.DYNAMIC_DRAW)
      const stride = 12 * 4
      gl.enableVertexAttribArray(loc.aPos)
      gl.vertexAttribPointer(loc.aPos, 3, gl.FLOAT, false, stride, 0)
      gl.enableVertexAttribArray(loc.aNorm)
      gl.vertexAttribPointer(loc.aNorm, 3, gl.FLOAT, false, stride, 3 * 4)
      gl.enableVertexAttribArray(loc.aUV)
      gl.vertexAttribPointer(loc.aUV, 2, gl.FLOAT, false, stride, 6 * 4)
      gl.enableVertexAttribArray(loc.aFaceUV)
      gl.vertexAttribPointer(loc.aFaceUV, 2, gl.FLOAT, false, stride, 8 * 4)
      gl.enableVertexAttribArray(loc.aFaceSize)
      gl.vertexAttribPointer(loc.aFaceSize, 2, gl.FLOAT, false, stride, 10 * 4)

      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo)
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geo.idx, gl.DYNAMIC_DRAW)
      gl.drawElements(gl.TRIANGLES, geo.idx.length, gl.UNSIGNED_SHORT, 0)
    }
  }
}

function pick3DPixel(clientX: number, clientY: number): Hit3D | null {
  const canvas = glCanvasRef.value
  if (!canvas) return null
  const rect = canvas.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null
  const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1
  const ndcY = 1 - ((clientY - rect.top) / rect.height) * 2
  const aspect = rect.width / rect.height
  const tanHalf = Math.tan(20 * Math.PI / 180)

  const eye = getCameraEye()
  const target: [number, number, number] = [0, cam.targetY, 0]
  let fx = target[0] - eye[0], fy = target[1] - eye[1], fz = target[2] - eye[2]
  const flen = Math.hypot(fx, fy, fz) || 1
  fx /= flen; fy /= flen; fz /= flen
  let rx = -fz, ry = 0, rz = fx
  const rlen = Math.hypot(rx, ry, rz) || 1
  rx /= rlen; ry /= rlen; rz /= rlen
  const ux = ry * fz - rz * fy
  const uy = rz * fx - rx * fz
  const uz = rx * fy - ry * fx

  let dx = fx + ndcX * aspect * tanHalf * rx + ndcY * tanHalf * ux
  let dy = fy + ndcX * aspect * tanHalf * ry + ndcY * tanHalf * uy
  let dz = fz + ndcX * aspect * tanHalf * rz + ndcY * tanHalf * uz
  const dlen = Math.hypot(dx, dy, dz) || 1
  dx /= dlen; dy /= dlen; dz /= dlen

  const specs = getBoxSpecs()
  const targetLayer = layer.value
  let best: Hit3D | null = null

  for (const spec of specs) {
    if (!visibleParts.value[spec.id]) continue
    const m = getPartModelMatrix(spec)
    const inv = mat4InvertRigid(m)
    const ro = mat4TransformPoint(inv, eye)
    const rd = mat4TransformDir(inv, [dx, dy, dz])
    const box = targetLayer === 'outer' ? spec.outer : spec.size
    const hx = box[0] / 2, hy = box[1] / 2, hz = box[2] / 2

    const tMinX = (rd[0] >= 0 ? -hx - ro[0] : hx - ro[0]) / (rd[0] || 1e-9)
    const tMaxX = (rd[0] >= 0 ? hx - ro[0] : -hx - ro[0]) / (rd[0] || 1e-9)
    const tMinY = (rd[1] >= 0 ? -hy - ro[1] : hy - ro[1]) / (rd[1] || 1e-9)
    const tMaxY = (rd[1] >= 0 ? hy - ro[1] : -hy - ro[1]) / (rd[1] || 1e-9)
    const tMinZ = (rd[2] >= 0 ? -hz - ro[2] : hz - ro[2]) / (rd[2] || 1e-9)
    const tMaxZ = (rd[2] >= 0 ? hz - ro[2] : -hz - ro[2]) / (rd[2] || 1e-9)

    const tNear = Math.max(tMinX, tMinY, tMinZ)
    const tFar = Math.min(tMaxX, tMaxY, tMaxZ)
    if (tNear > tFar || tFar < 0) continue
    const tHit = tNear > 0 ? tNear : tFar
    if (best && tHit >= best.t) continue

    const hp = [ro[0] + rd[0] * tHit, ro[1] + rd[1] * tHit, ro[2] + rd[2] * tHit]
    let face: FaceId = 'front'
    let fu = 0, fv = 0
    if (tNear === tMinX) {
      if (rd[0] < 0) { face = 'left';  fu = (hz - hp[2]) / (2 * hz); fv = (hy - hp[1]) / (2 * hy) }
      else           { face = 'right'; fu = (hp[2] + hz) / (2 * hz); fv = (hy - hp[1]) / (2 * hy) }
    } else if (tNear === tMinY) {
      if (rd[1] < 0) { face = 'top';    fu = (hp[0] + hx) / (2 * hx); fv = (hp[2] + hz) / (2 * hz) }
      else           { face = 'bottom'; fu = (hp[0] + hx) / (2 * hx); fv = (hz - hp[2]) / (2 * hz) }
    } else {
      if (rd[2] < 0) { face = 'front'; fu = (hp[0] + hx) / (2 * hx); fv = (hy - hp[1]) / (2 * hy) }
      else           { face = 'back';  fu = (hx - hp[0]) / (2 * hx); fv = (hy - hp[1]) / (2 * hy) }
    }
    const uvOrig = targetLayer === 'outer' ? spec.uvOut : spec.uvIn
    const faceRect = getFaceUVRect(uvOrig[0], uvOrig[1], spec.size[0], spec.size[1], spec.size[2], face)
    const lx = clamp(Math.floor(fu * faceRect.w), 0, faceRect.w - 1)
    const ly = clamp(Math.floor(fv * faceRect.h), 0, faceRect.h - 1)
    best = {
      t: tHit, part: spec.id, layer: targetLayer, face, faceRect,
      lx, ly, u: faceRect.x + lx, v: faceRect.y + ly,
    }
  }
  return best
}

// =========================================================================
// Painting Engine (Shared between 3D & Zoomable 2D)
// =========================================================================
function getPixel(u: number, v: number) {
  return texCtx.getImageData(u, v, 1, 1).data
}
function setPixelRGBA(u: number, v: number, r: number, g: number, b: number, a: number) {
  if (u < 0 || u >= 64 || v < 0 || v >= 64) return
  if (a === 0) {
    texCtx.clearRect(u, v, 1, 1)
  } else {
    texCtx.fillStyle = `rgba(${r},${g},${b},${a / 255})`
    texCtx.fillRect(u, v, 1, 1)
  }
}

function applySinglePixelTool(u: number, v: number, activeTool: ToolId, forceOuterErase?: boolean) {
  if (activeTool === 'pencil') {
    const [r, g, b] = hexToRgb(color.value)
    setPixelRGBA(u, v, r, g, b, 255)
  } else if (activeTool === 'noise') {
    const [r, g, b] = hexToRgb(color.value)
    const delta = Math.round((Math.random() - 0.5) * 26)
    setPixelRGBA(u, v, clamp255(r + delta), clamp255(g + delta), clamp255(b + delta), 255)
  } else if (activeTool === 'lighten' || activeTool === 'darken') {
    const p = getPixel(u, v)
    if (p[3] < 10) return
    const d = activeTool === 'lighten' ? 14 : -14
    setPixelRGBA(u, v, clamp255(p[0] + d), clamp255(p[1] + d), clamp255(p[2] + d), p[3])
  } else if (activeTool === 'eraser') {
    const outerTarget = forceOuterErase ?? (layer.value === 'outer')
    if (outerTarget) {
      setPixelRGBA(u, v, 0, 0, 0, 0)
    } else {
      setPixelRGBA(u, v, 241, 245, 249, 255)
    }
  }
}

function floodFillInRect(rect: FaceRect, startLx: number, startLy: number) {
  const startU = rect.x + startLx
  const startV = rect.y + startLy
  const orig = Array.from(getPixel(startU, startV))
  const [nr, ng, nb] = hexToRgb(color.value)
  if (orig[0] === nr && orig[1] === ng && orig[2] === nb && orig[3] === 255) return
  const q: [number, number][] = [[startLx, startLy]]
  const seen = new Set<string>([`${startLx},${startLy}`])
  while (q.length) {
    const [cx, cy] = q.shift()!
    setPixelRGBA(rect.x + cx, rect.y + cy, nr, ng, nb, 255)
    for (const [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = cx + ox, ny = cy + oy
      if (nx < 0 || nx >= rect.w || ny < 0 || ny >= rect.h) continue
      const key = `${nx},${ny}`
      if (seen.has(key)) continue
      const p = getPixel(rect.x + nx, rect.y + ny)
      if (Math.abs(p[0] - orig[0]) <= 6 && Math.abs(p[1] - orig[1]) <= 6 &&
          Math.abs(p[2] - orig[2]) <= 6 && Math.abs(p[3] - orig[3]) <= 12) {
        seen.add(key)
        q.push([nx, ny])
      }
    }
  }
}

function getMirroredHit(hit: Hit3D): Hit3D {
  const specs = getBoxSpecs()
  const specMap = Object.fromEntries(specs.map((s) => [s.id, s])) as Record<PartId, BoxSpec>
  const mirrorPartMap: Record<PartId, PartId> = {
    head: 'head', body: 'body',
    leftArm: 'rightArm', rightArm: 'leftArm',
    leftLeg: 'rightLeg', rightLeg: 'leftLeg',
  }
  const mPart = mirrorPartMap[hit.part]
  const mSpec = specMap[mPart]
  const mFace: FaceId = hit.face === 'left' ? 'right' : hit.face === 'right' ? 'left' : hit.face
  const uvOrig = hit.layer === 'outer' ? mSpec.uvOut : mSpec.uvIn
  const mRect = getFaceUVRect(uvOrig[0], uvOrig[1], mSpec.size[0], mSpec.size[1], mSpec.size[2], mFace)
  const mLx = mRect.w - 1 - hit.lx
  const mLy = hit.ly
  return {
    t: hit.t, part: mPart, layer: hit.layer, face: mFace, faceRect: mRect,
    lx: mLx, ly: mLy, u: mRect.x + mLx, v: mRect.y + mLy,
  }
}

let paintedThisStroke = new Set<string>()
function paintAtHit3D(hit: Hit3D, forceEyedropper = false): boolean {
  const activeTool: ToolId = forceEyedropper ? 'eyedropper' : tool.value
  if (activeTool === 'eyedropper') {
    const p = getPixel(hit.u, hit.v)
    if (p[3] > 10) setColor(rgbToHex(p[0], p[1], p[2]))
    return false
  }
  const targets = mirror.value ? [hit, getMirroredHit(hit)] : [hit]
  if (activeTool === 'bucket') {
    for (const t of targets) floodFillInRect(t.faceRect, t.lx, t.ly)
    syncTexture()
    return true
  }
  let changed = false
  const half = Math.floor(brushSize.value / 2)
  for (const t of targets) {
    for (let dy = -half; dy < brushSize.value - half; dy++) {
      for (let dx = -half; dx < brushSize.value - half; dx++) {
        const nx = t.lx + dx, ny = t.ly + dy
        if (nx < 0 || nx >= t.faceRect.w || ny < 0 || ny >= t.faceRect.h) continue
        const u = t.faceRect.x + nx, v = t.faceRect.y + ny
        const k = `${u},${v}`
        if (paintedThisStroke.has(k)) continue
        paintedThisStroke.add(k)
        applySinglePixelTool(u, v, activeTool)
        changed = true
      }
    }
  }
  if (changed) syncTexture()
  return changed
}

// =========================================================================
// Pro Zoomable & Pannable 2D UV Canvas
// =========================================================================
const UV_REGIONS: { label: string; x: number; y: number; w: number; h: number; outer?: boolean }[] = [
  { label: '头',   x: 0,  y: 0,  w: 32, h: 16 },
  { label: '外帽', x: 32, y: 0,  w: 32, h: 16, outer: true },
  { label: '右腿', x: 0,  y: 16, w: 16, h: 16 },
  { label: '躯干', x: 16, y: 16, w: 24, h: 16 },
  { label: '右臂', x: 40, y: 16, w: 16, h: 16 },
  { label: '外裤右', x: 0,  y: 32, w: 16, h: 16, outer: true },
  { label: '外套', x: 16, y: 32, w: 24, h: 16, outer: true },
  { label: '右袖', x: 40, y: 32, w: 16, h: 16, outer: true },
  { label: '外裤左', x: 0,  y: 48, w: 16, h: 16, outer: true },
  { label: '左腿', x: 16, y: 48, w: 16, h: 16 },
  { label: '左臂', x: 32, y: 48, w: 16, h: 16 },
  { label: '左袖', x: 48, y: 48, w: 16, h: 16, outer: true },
]

function clampUvPan() {
  const viewPixels = 64 / uvZoom.value
  const maxPan = Math.max(0, 64 - viewPixels)
  uvPanX.value = clamp(uvPanX.value, 0, maxPan)
  uvPanY.value = clamp(uvPanY.value, 0, maxPan)
}

function setUvZoomCentered(nextZoom: number, pivotTexX = 32, pivotTexY = 32) {
  const prevZoom = uvZoom.value
  const z = clamp(nextZoom, 1, 12)
  const fracX = (pivotTexX - uvPanX.value) / (64 / prevZoom)
  const fracY = (pivotTexY - uvPanY.value) / (64 / prevZoom)
  uvZoom.value = z
  const nextSpan = 64 / z
  uvPanX.value = pivotTexX - fracX * nextSpan
  uvPanY.value = pivotTexY - fracY * nextSpan
  clampUvPan()
  renderUV()
}

function focusUvRegion(key: 'all' | 'head' | 'hat' | 'body' | 'arms' | 'legs') {
  uvFocusKey.value = key
  if (key === 'all') {
    uvZoom.value = 1; uvPanX.value = 0; uvPanY.value = 0
  } else if (key === 'head') {
    uvZoom.value = 2.6; uvPanX.value = 0; uvPanY.value = 0
  } else if (key === 'hat') {
    uvZoom.value = 2.6; uvPanX.value = 32; uvPanY.value = 0
  } else if (key === 'body') {
    uvZoom.value = 2.4; uvPanX.value = 14; uvPanY.value = 16
  } else if (key === 'arms') {
    uvZoom.value = 2.2; uvPanX.value = 32; uvPanY.value = 16
  } else if (key === 'legs') {
    uvZoom.value = 2.2; uvPanX.value = 0; uvPanY.value = 20
  }
  clampUvPan()
  renderUV()
}

function uvClientToTex(clientX: number, clientY: number): { u: number; v: number; fx: number; fy: number } | null {
  const canvas = uvCanvasRef.value
  if (!canvas) return null
  const rect = canvas.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null
  const span = 64 / uvZoom.value
  const fx = uvPanX.value + ((clientX - rect.left) / rect.width) * span
  const fy = uvPanY.value + ((clientY - rect.top) / rect.height) * span
  return { u: clamp(Math.floor(fx), 0, 63), v: clamp(Math.floor(fy), 0, 63), fx, fy }
}

function renderUV() {
  const canvas = uvCanvasRef.value
  if (!canvas) return
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const w = Math.max(1, Math.floor(canvas.clientWidth * dpr))
  const h = Math.max(1, Math.floor(canvas.clientHeight * dpr))
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w
    canvas.height = h
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.clearRect(0, 0, w, h)

  const span = 64 / uvZoom.value
  const pxScaleX = w / span
  const pxScaleY = h / span

  // Checkerboard background aligned to texture pixels
  const isDark = document.documentElement.dataset.theme === 'dark'
  ctx.fillStyle = isDark ? '#14141a' : '#f7f8fa'
  ctx.fillRect(0, 0, w, h)
  ctx.fillStyle = isDark ? 'rgba(255,255,255,0.045)' : 'rgba(15,23,42,0.045)'
  const startU = Math.max(0, Math.floor(uvPanX.value))
  const endU = Math.min(64, Math.ceil(uvPanX.value + span))
  const startV = Math.max(0, Math.floor(uvPanY.value))
  const endV = Math.min(64, Math.ceil(uvPanY.value + span))
  for (let v = startV; v < endV; v++) {
    for (let u = startU; u < endU; u++) {
      if ((u + v) % 2 === 1) {
        ctx.fillRect((u - uvPanX.value) * pxScaleX, (v - uvPanY.value) * pxScaleY, Math.ceil(pxScaleX), Math.ceil(pxScaleY))
      }
    }
  }

  // Draw crisp zoomed 64x64 skin texture
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(
    texCanvas,
    uvPanX.value, uvPanY.value, span, span,
    0, 0, w, h,
  )

  // Pixel grid when zoomed >= 1.8x or showGrid is active
  if (uvZoom.value >= 1.8 || showGrid.value) {
    ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.10)' : 'rgba(15,23,42,0.10)'
    ctx.lineWidth = 1
    ctx.beginPath()
    for (let u = startU; u <= endU; u++) {
      const x = Math.round((u - uvPanX.value) * pxScaleX) + 0.5
      ctx.moveTo(x, 0); ctx.lineTo(x, h)
    }
    for (let v = startV; v <= endV; v++) {
      const y = Math.round((v - uvPanY.value) * pxScaleY) + 0.5
      ctx.moveTo(0, y); ctx.lineTo(w, y)
    }
    ctx.stroke()
  }

  // Region guides (calm monochrome dashed outer vs subtle solid inner) + compact corner labels
  for (const r of UV_REGIONS) {
    const rx = (r.x - uvPanX.value) * pxScaleX
    const ry = (r.y - uvPanY.value) * pxScaleY
    const rw = r.w * pxScaleX
    const rh = r.h * pxScaleY
    if (rx + rw < 0 || rx > w || ry + rh < 0 || ry > h) continue
    ctx.save()
    ctx.strokeStyle = r.outer
      ? (isDark ? 'rgba(255, 255, 255, 0.42)' : 'rgba(15, 23, 42, 0.44)')
      : (isDark ? 'rgba(255, 255, 255, 0.22)' : 'rgba(15, 23, 42, 0.22)')
    ctx.lineWidth = Math.max(1, dpr)
    if (r.outer) ctx.setLineDash([4 * dpr, 3 * dpr])
    ctx.strokeRect(rx + 0.5, ry + 0.5, rw - 1, rh - 1)
    ctx.setLineDash([])
    // Region pill tag
    const tagSize = Math.round(9.5 * dpr)
    ctx.font = `700 ${tagSize}px Inter, "Microsoft YaHei UI", system-ui, sans-serif`
    const tw = ctx.measureText(r.label).width + 6 * dpr
    const th = tagSize + 4 * dpr
    if (rw >= tw + 4 && rh >= th + 4) {
      ctx.fillStyle = r.outer
        ? (isDark ? 'rgba(245, 246, 248, 0.88)' : 'rgba(15, 23, 42, 0.84)')
        : (isDark ? 'rgba(18, 18, 23, 0.82)' : 'rgba(15, 23, 42, 0.62)')
      ctx.fillRect(rx + 2 * dpr, ry + 2 * dpr, tw, th)
      ctx.fillStyle = r.outer && isDark ? '#08080b' : '#ffffff'
      ctx.fillText(r.label, rx + 5 * dpr, ry + 1.5 * dpr + tagSize)
    }
    ctx.restore()
  }

  // Hover highlight (either from 3D hover or 2D hover, showing full brush footprint in 2D!)
  const activeHover = uvHover.value || (hovered3D ? { u: hovered3D.u, v: hovered3D.v } : null)
  if (activeHover) {
    const half = Math.floor(brushSize.value / 2)
    const bx = uvHover.value ? clamp(activeHover.u - half, 0, 63) : activeHover.u
    const by = uvHover.value ? clamp(activeHover.v - half, 0, 63) : activeHover.v
    const bs = uvHover.value && tool.value !== 'bucket' && tool.value !== 'eyedropper' ? brushSize.value : 1
    ctx.strokeStyle = '#06b6d4'
    ctx.lineWidth = Math.max(2, 2 * dpr)
    ctx.strokeRect(
      (bx - uvPanX.value) * pxScaleX,
      (by - uvPanY.value) * pxScaleY,
      bs * pxScaleX,
      bs * pxScaleY,
    )
  }
}

function syncTexture() {
  if (gl && glTex) {
    gl.bindTexture(gl.TEXTURE_2D, glTex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, texCanvas)
  }
  render3D()
  renderUV()
}

// =========================================================================
// Pointer & Keyboard Handlers (3D + Zoomable 2D with Bresenham line drawing)
// =========================================================================
let dragging: null | '3d-paint' | '3d-orbit' | '2d-paint' | '2d-pan' = null
let lastClientX = 0
let lastClientY = 0
let lastUvU = -1
let lastUvV = -1
let strokeModified = false
let spaceHeld = false

function on3DPointerDown(e: PointerEvent) {
  const canvas = glCanvasRef.value
  if (!canvas) return
  canvas.setPointerCapture(e.pointerId)
  lastClientX = e.clientX
  lastClientY = e.clientY
  const isOrbit = e.button === 2 || e.button === 1 || orbitMode.value || spaceHeld
  if (!isOrbit) {
    const hit = pick3DPixel(e.clientX, e.clientY)
    if (hit) {
      dragging = '3d-paint'
      paintedThisStroke = new Set()
      strokeModified = paintAtHit3D(hit, e.altKey)
      if (tool.value === 'pencil' || tool.value === 'noise' || tool.value === 'bucket') addRecentColor(color.value)
      return
    }
  }
  dragging = '3d-orbit'
}

function on3DPointerMove(e: PointerEvent) {
  if (dragging === '3d-orbit') {
    cam.yaw -= (e.clientX - lastClientX) * 0.011
    cam.pitch = clamp(cam.pitch + (e.clientY - lastClientY) * 0.011, -1.25, 1.25)
    lastClientX = e.clientX
    lastClientY = e.clientY
    render3D()
    return
  }
  const hit = pick3DPixel(e.clientX, e.clientY)
  hovered3D = hit
  if (hit) {
    hoverText.value = `${PART_NAMES[hit.part]} · ${FACE_NAMES[hit.face]} · ${hit.layer === 'outer' ? '外层' : '内层'}  UV(${hit.u}, ${hit.v})`
    uvCoordText.value = `${hit.u}, ${hit.v}`
  } else {
    hoverText.value = '左键绘画 · 右键/空白处拖动旋转 · 滚轮缩放 · Alt 吸色'
    uvCoordText.value = '-- , --'
  }
  if (dragging === '3d-paint' && hit && tool.value !== 'bucket') {
    if (paintAtHit3D(hit, e.altKey)) strokeModified = true
  } else {
    render3D()
    renderUV()
  }
}

function on3DPointerUp() {
  if (dragging === '3d-paint' && strokeModified) pushHistory()
  dragging = null
  strokeModified = false
  paintedThisStroke.clear()
}

function on3DPointerLeave() {
  if (!dragging) {
    hovered3D = null
    render3D()
    renderUV()
  }
}

function on3DWheel(e: WheelEvent) {
  e.preventDefault()
  cam.dist = clamp(cam.dist + e.deltaY * 0.04, 24, 78)
  render3D()
}

function paint2DStamp(u: number, v: number, forceEyedropper: boolean): boolean {
  const activeTool: ToolId = forceEyedropper ? 'eyedropper' : tool.value
  if (activeTool === 'eyedropper') {
    const p = getPixel(u, v)
    if (p[3] > 10) setColor(rgbToHex(p[0], p[1], p[2]))
    return false
  }
  if (activeTool === 'bucket') {
    // Flood fill inside the enclosing UV region (never leaks across unrelated body parts)
    const reg = UV_REGIONS.find((r) => u >= r.x && u < r.x + r.w && v >= r.y && v < r.y + r.h)
    const bounds: FaceRect = reg ? { x: reg.x, y: reg.y, w: reg.w, h: reg.h } : { x: 0, y: 0, w: 64, h: 64 }
    floodFillInRect(bounds, u - bounds.x, v - bounds.y)
    syncTexture()
    return true
  }
  let changed = false
  const half = Math.floor(brushSize.value / 2)
  for (let dy = -half; dy < brushSize.value - half; dy++) {
    for (let dx = -half; dx < brushSize.value - half; dx++) {
      const nu = u + dx, nv = v + dy
      if (nu < 0 || nu >= 64 || nv < 0 || nv >= 64) continue
      const k = `${nu},${nv}`
      if (paintedThisStroke.has(k)) continue
      paintedThisStroke.add(k)
      applySinglePixelTool(nu, nv, activeTool, isOuterUVCoord(nu, nv))
      changed = true
    }
  }
  return changed
}

function paint2DLine(u0: number, v0: number, u1: number, v1: number, forceEyedropper: boolean): boolean {
  let changed = false
  let x = u0, y = v0
  const dx = Math.abs(u1 - u0), sx = u0 < u1 ? 1 : -1
  const dy = -Math.abs(v1 - v0), sy = v0 < v1 ? 1 : -1
  let err = dx + dy
  for (;;) {
    if (paint2DStamp(x, y, forceEyedropper)) changed = true
    if (x === u1 && y === v1) break
    const e2 = 2 * err
    if (e2 >= dy) { err += dy; x += sx }
    if (e2 <= dx) { err += dx; y += sy }
  }
  if (changed) syncTexture()
  return changed
}

function on2DPointerDown(e: PointerEvent) {
  const canvas = uvCanvasRef.value
  if (!canvas) return
  canvas.setPointerCapture(e.pointerId)
  lastClientX = e.clientX
  lastClientY = e.clientY
  const isPan = e.button === 2 || e.button === 1 || spaceHeld || orbitMode.value
  if (isPan) {
    dragging = '2d-pan'
    return
  }
  const pt = uvClientToTex(e.clientX, e.clientY)
  if (!pt) return
  dragging = '2d-paint'
  paintedThisStroke = new Set()
  lastUvU = pt.u
  lastUvV = pt.v
  strokeModified = paint2DStamp(pt.u, pt.v, e.altKey)
  if (strokeModified) syncTexture()
  if (tool.value === 'pencil' || tool.value === 'noise' || tool.value === 'bucket') addRecentColor(color.value)
}

function on2DPointerMove(e: PointerEvent) {
  const canvas = uvCanvasRef.value
  if (!canvas) return
  if (dragging === '2d-pan') {
    const rect = canvas.getBoundingClientRect()
    const span = 64 / uvZoom.value
    const dxTex = ((e.clientX - lastClientX) / rect.width) * span
    const dyTex = ((e.clientY - lastClientY) / rect.height) * span
    uvPanX.value -= dxTex
    uvPanY.value -= dyTex
    clampUvPan()
    lastClientX = e.clientX
    lastClientY = e.clientY
    renderUV()
    return
  }
  const pt = uvClientToTex(e.clientX, e.clientY)
  uvHover.value = pt ? { u: pt.u, v: pt.v } : null
  uvCoordText.value = pt ? `${pt.u}, ${pt.v}` : '-- , --'
  if (dragging === '2d-paint' && pt && tool.value !== 'bucket') {
    if (paint2DLine(lastUvU, lastUvV, pt.u, pt.v, e.altKey)) strokeModified = true
    lastUvU = pt.u
    lastUvV = pt.v
  } else {
    renderUV()
  }
}

function on2DPointerUp() {
  if (dragging === '2d-paint' && strokeModified) pushHistory()
  dragging = null
  strokeModified = false
  paintedThisStroke.clear()
}

function on2DPointerLeave() {
  if (!dragging) {
    uvHover.value = null
    uvCoordText.value = '-- , --'
    renderUV()
  }
}

function on2DWheel(e: WheelEvent) {
  e.preventDefault()
  const pt = uvClientToTex(e.clientX, e.clientY)
  const factor = e.deltaY < 0 ? 1.25 : 0.8
  setUvZoomCentered(uvZoom.value * factor, pt ? pt.fx : 32, pt ? pt.fy : 32)
}

// =========================================================================
// Actions & Controls
// =========================================================================
function setTool(t: ToolId) {
  tool.value = t
  orbitMode.value = false
}

function cycleBrushSize() {
  brushSize.value = brushSize.value === 1 ? 2 : brushSize.value === 2 ? 3 : 1
  renderUV()
}

function setColor(hex: string) {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return
  color.value = hex.toLowerCase()
  colorHexText.value = hex.toUpperCase()
}

function onHexCommit() {
  const v = colorHexText.value.trim()
  const normalized = v.startsWith('#') ? v : '#' + v
  if (/^#[0-9a-fA-F]{6}$/.test(normalized)) {
    setColor(normalized)
  } else {
    colorHexText.value = color.value.toUpperCase()
  }
}

function addRecentColor(hex: string) {
  const lower = hex.toLowerCase()
  recentColors.value = [lower, ...recentColors.value.filter((c) => c !== lower)].slice(0, 8)
}

function setLayer(l: LayerId) {
  layer.value = l
  if (l === 'outer' && !showOuter.value) showOuter.value = true
  render3D()
}

function togglePart(p: PartId) {
  visibleParts.value = { ...visibleParts.value, [p]: !visibleParts.value[p] }
  render3D()
}

function showAllParts() {
  visibleParts.value = { head: true, body: true, leftArm: true, rightArm: true, leftLeg: true, rightLeg: true }
  render3D()
}

function clearOuterLayer() {
  texCtx.clearRect(32, 0, 32, 16)
  texCtx.clearRect(0, 32, 56, 16)
  texCtx.clearRect(0, 48, 16, 16)
  texCtx.clearRect(48, 48, 16, 16)
  pushHistory()
  syncTexture()
  props.notify('已清空外层')
}

function copyInnerToOuter() {
  texCtx.drawImage(texCanvas, 0, 0, 32, 16, 32, 0, 32, 16)
  texCtx.drawImage(texCanvas, 0, 16, 56, 16, 0, 32, 56, 16)
  texCtx.drawImage(texCanvas, 16, 48, 16, 16, 0, 48, 16, 16)
  texCtx.drawImage(texCanvas, 32, 48, 16, 16, 48, 48, 16, 16)
  pushHistory()
  syncTexture()
  props.notify('已将内层复制到外层')
}

function setViewMode(mode: ViewMode) {
  viewMode.value = mode
  requestAnimationFrame(() => {
    render3D()
    renderUV()
  })
}

async function saveToLibrary(applyNow: boolean) {
  if (saving.value || applying.value) return
  if (applyNow && !props.account) {
    props.notify('请先登录或选择账号后再应用皮肤', true)
    return
  }
  if (applyNow) applying.value = true
  else saving.value = true
  try {
    const pngData = texCanvas.toDataURL('image/png')
    const name = skinName.value.trim() || '自定义皮肤'
    const item = await api.call('skinCreate', { png: pngData, name, model: model.value })
    emit('saved', item, applyNow)
  } catch (error) {
    props.notify(error instanceof Error ? error.message : String(error), true)
  } finally {
    saving.value = false
    applying.value = false
  }
}

async function exportPng() {
  if (exporting.value) return
  exporting.value = true
  try {
    const pngData = texCanvas.toDataURL('image/png')
    const ok = await api.call('skinExport', { png: pngData, name: skinName.value.trim() || 'custom-skin' })
    if (ok) props.notify('已导出 64×64 PNG 皮肤')
  } catch (error) {
    props.notify(error instanceof Error ? error.message : String(error), true)
  } finally {
    exporting.value = false
  }
}

function onKeyDown(e: KeyboardEvent) {
  const target = e.target as HTMLElement | null
  if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) return
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault()
    if (e.shiftKey) redo()
    else undo()
    return
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
    e.preventDefault()
    redo()
    return
  }
  const k = e.key.toLowerCase()
  if (k === 'b') setTool('pencil')
  else if (k === 'n') setTool('noise')
  else if (k === 'l') setTool('lighten')
  else if (k === 'd') setTool('darken')
  else if (k === 'g') setTool('bucket')
  else if (k === 'e') setTool('eraser')
  else if (k === 'i') setTool('eyedropper')
  else if (k === 'm') mirror.value = !mirror.value
  else if (e.code === 'Space') {
    e.preventDefault()
    spaceHeld = true
  }
}

function onKeyUp(e: KeyboardEvent) {
  if (e.code === 'Space') spaceHeld = false
}

watch([model, showGrid, showOuter], () => {
  if (!showOuter.value && layer.value === 'outer') layer.value = 'inner'
  render3D()
  renderUV()
})

let themeObs: MutationObserver | null = null

onMounted(() => {
  initWebGL()
  loadTemplate('pizza')
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)
  resizeObs = new ResizeObserver(() => {
    render3D()
    renderUV()
  })
  if (glCanvasRef.value) resizeObs.observe(glCanvasRef.value)
  if (uvCanvasRef.value) resizeObs.observe(uvCanvasRef.value)
  themeObs = new MutationObserver(() => {
    renderUV()
  })
  themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-accent', 'style'] })

  lastFrame = performance.now()
  const tick = (now: number) => {
    const dt = (now - lastFrame) / 1000
    lastFrame = now
    if (animatePose.value) {
      animTime += dt
      render3D()
    }
    rafId = requestAnimationFrame(tick)
  }
  rafId = requestAnimationFrame(tick)
})

onBeforeUnmount(() => {
  cancelAnimationFrame(rafId)
  resizeObs?.disconnect()
  themeObs?.disconnect()
  window.removeEventListener('keydown', onKeyDown)
  window.removeEventListener('keyup', onKeyUp)
})
</script>

<template>
  <section class="skin-editor" aria-label="自定义皮肤画室">
    <!-- Top Studio Action Strip -->
    <div class="se-topbar card">
      <div class="se-topbar-left">
        <button type="button" class="secondary se-sm-btn" :disabled="!canUndo" title="撤销 (Ctrl+Z)" @click="undo">
          <svg class="se-btn-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><path d="M3.5 6.5h6a3.5 3.5 0 1 1 0 7H7"/><path d="M6 4 3.5 6.5 6 9"/></svg>
          <span>撤销</span>
        </button>
        <button type="button" class="secondary se-sm-btn" :disabled="!canRedo" title="重做 (Ctrl+Y)" @click="redo">
          <svg class="se-btn-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><path d="M12.5 6.5h-6a3.5 3.5 0 1 0 0 7H9"/><path d="M10 4l2.5 2.5L10 9"/></svg>
          <span>重做</span>
        </button>
        <span class="se-sep" aria-hidden="true"></span>
        <select class="se-select" :value="templateKey" aria-label="起步模板" @change="onTemplateChange">
          <option value="pizza">模板：PIZZA 街头</option>
          <option value="steve">模板：经典 Steve</option>
          <option value="mannequin">模板：素白人偶</option>
          <option value="blank">模板：空白画布</option>
        </select>
        <button type="button" class="secondary se-sm-btn" :disabled="!currentSkinPng" title="将「我的皮肤」当前选中皮肤载入画室二次修改" @click="loadCurrentSelectedSkin">
          载入当前皮肤
        </button>
        <button type="button" class="secondary se-sm-btn" @click="triggerImportPng">导入 PNG</button>
        <input ref="fileInputRef" type="file" accept="image/png" hidden @change="onFilePicked">
      </div>
      <div class="se-topbar-right">
        <div class="se-seg" role="group" aria-label="画布布局">
          <button type="button" :class="{ 'is-active': viewMode === 'split' }" @click="setViewMode('split')">3D+2D 分屏</button>
          <button type="button" :class="{ 'is-active': viewMode === '3d' }" @click="setViewMode('3d')">专注 3D</button>
          <button type="button" :class="{ 'is-active': viewMode === '2d' }" @click="setViewMode('2d')">放大 2D</button>
        </div>
      </div>
    </div>

    <!-- 3-Column Workspace -->
    <div class="se-grid">
      <!-- Left Narrow Tool Dock -->
      <aside class="card se-dock" aria-label="绘画工具">
        <button type="button" class="se-tool" :class="{ 'is-active': !orbitMode && tool === 'pencil' }" title="画笔 (B)" @click="setTool('pencil')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter"><path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>
          <span>画笔</span>
        </button>
        <button type="button" class="se-tool" :class="{ 'is-active': !orbitMode && tool === 'noise' }" title="噪点笔 (N) · 自动明暗微抖动，更有 MC 颗粒质感" @click="setTool('noise')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter"><rect x="3" y="3" width="6" height="6"/><rect x="15" y="3" width="6" height="6" fill="currentColor" fill-opacity="0.35"/><rect x="9" y="9" width="6" height="6" fill="currentColor" fill-opacity="0.6"/><rect x="3" y="15" width="6" height="6" fill="currentColor" fill-opacity="0.25"/><rect x="15" y="15" width="6" height="6"/></svg>
          <span>噪点</span>
        </button>
        <button type="button" class="se-tool" :class="{ 'is-active': !orbitMode && tool === 'lighten' }" title="提亮笔 (L)" @click="setTool('lighten')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>
          <span>提亮</span>
        </button>
        <button type="button" class="se-tool" :class="{ 'is-active': !orbitMode && tool === 'darken' }" title="压暗笔 (D)" @click="setTool('darken')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/></svg>
          <span>压暗</span>
        </button>
        <button type="button" class="se-tool" :class="{ 'is-active': !orbitMode && tool === 'bucket' }" title="油漆桶 (G) · 填充当前面连通区域" @click="setTool('bucket')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter"><path d="m19 11-8-8-8.6 8.6a2 2 0 0 0 0 2.8l5.2 5.2c.8.8 2 .8 2.8 0L19 11Z"/><path d="m5 2 5 5"/><path d="M2 13h15"/><path d="M22 20a2 2 0 1 1-4 0c0-1.6 1.7-2.4 2-4 .3 1.6 2 2.4 2 4Z"/></svg>
          <span>填充</span>
        </button>
        <button type="button" class="se-tool" :class="{ 'is-active': !orbitMode && tool === 'eraser' }" title="橡皮擦 (E)" @click="setTool('eraser')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter"><path d="m7 21-4.3-4.3a2 2 0 0 1 0-2.8l10-10a2 2 0 0 1 2.8 0l5.6 5.6a2 2 0 0 1 0 2.8L13 21Z"/><path d="M22 21H7"/></svg>
          <span>橡皮</span>
        </button>
        <button type="button" class="se-tool" :class="{ 'is-active': !orbitMode && tool === 'eyedropper' }" title="吸色管 (I 或按住 Alt)" @click="setTool('eyedropper')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter"><path d="m2 22 1-1h3l9-9"/><path d="M3 21v-3l9-9"/><path d="m15 6 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3Z"/></svg>
          <span>吸色</span>
        </button>

        <span class="se-dock-sep" aria-hidden="true"></span>

        <button type="button" class="se-tool" title="切换笔刷大小 (1px / 2px / 3px)" @click="cycleBrushSize">
          <i class="se-size-dot" :style="{ width: (brushSize === 1 ? 6 : brushSize === 2 ? 9 : 12) + 'px', height: (brushSize === 1 ? 6 : brushSize === 2 ? 9 : 12) + 'px' }"></i>
          <span>{{ brushSize }}px</span>
        </button>
        <button type="button" class="se-tool" :class="{ 'is-active': mirror }" title="镜像对称 (M)" @click="mirror = !mirror">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter"><path d="M12 3v18"/><path d="M8 7 3 12l5 5V7Z"/><path d="m16 7 5 5-5 5V7Z"/></svg>
          <span>对称</span>
        </button>
        <button type="button" class="se-tool" :class="{ 'is-active': orbitMode }" title="拖拽视角/平移模式 (按住空格临时切换)" @click="orbitMode = !orbitMode">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter"><path d="M21 12a9 9 0 1 1-9-9"/><path d="M21 3v6h-6"/></svg>
          <span>视角</span>
        </button>
      </aside>

      <!-- Center Main Stage (3D + Zoomable 2D UV) -->
      <section class="card se-center">
        <div class="se-stage-bar">
          <div class="se-stage-bar-group">
            <div class="se-seg" role="group" aria-label="皮肤模型">
              <button type="button" :class="{ 'is-active': model === 'classic' }" @click="model = 'classic'">Steve 宽臂</button>
              <button type="button" :class="{ 'is-active': model === 'slim' }" @click="model = 'slim'">Alex 细臂</button>
            </div>
            <button type="button" class="secondary se-sm-btn" :class="{ 'is-active': showGrid }" @click="showGrid = !showGrid">像素网格</button>
            <button type="button" class="secondary se-sm-btn" :class="{ 'is-active': animatePose }" @click="animatePose = !animatePose">动作预览</button>
          </div>
          <div class="se-stage-bar-group">
            <button type="button" class="ghost se-sm-btn" @click="cam.yaw = 0; cam.pitch = 0.08; render3D()">正面</button>
            <button type="button" class="ghost se-sm-btn" @click="cam.yaw = Math.PI; cam.pitch = 0.08; render3D()">背面</button>
            <button type="button" class="ghost se-sm-btn" @click="cam.yaw = 0.42; cam.pitch = 0.14; cam.dist = 56; render3D()">重置视角</button>
          </div>
        </div>

        <div class="se-stage-split" :class="'mode-' + viewMode">
          <!-- 3D WebGL Direct Paint Stage -->
          <div v-show="viewMode !== '2d'" class="se-gl-wrap skin-viewport is-ready">
            <canvas
              ref="glCanvasRef"
              class="se-gl-canvas"
              :class="{ 'is-orbit': orbitMode, 'is-eyedropper': !orbitMode && tool === 'eyedropper' }"
              @contextmenu.prevent
              @pointerdown="on3DPointerDown"
              @pointermove="on3DPointerMove"
              @pointerup="on3DPointerUp"
              @pointerleave="on3DPointerLeave"
              @wheel="on3DWheel"
            ></canvas>
            <p v-if="webglError" class="se-gl-error muted small">当前环境无法启用 3D 绘画视图，可切换到「放大 2D」继续绘制。</p>
            <div class="se-hud-top">
              <span class="se-badge">{{ layer === 'outer' ? '当前：外层 (帽/衣袖)' : '当前：内层 (基础)' }}</span>
              <span v-if="mirror" class="se-badge is-accent">对称开</span>
            </div>
            <div class="se-hud-bottom">{{ hoverText }}</div>
          </div>

          <!-- Pro Zoomable & Pannable 2D UV Canvas -->
          <div v-show="viewMode !== '3d'" class="se-uv-wrap">
            <div class="se-uv-head">
              <strong class="se-uv-title">2D 贴图</strong>
              <div class="se-uv-zoom-bar">
                <button type="button" class="ghost se-xs-btn" title="缩小" @click="setUvZoomCentered(uvZoom / 1.4)">−</button>
                <span class="se-mono se-zoom-val">{{ uvZoomPercent }}</span>
                <button type="button" class="ghost se-xs-btn" title="放大" @click="setUvZoomCentered(uvZoom * 1.4)">+</button>
                <button type="button" class="ghost se-xs-btn" title="适应画布" @click="focusUvRegion('all')">适应</button>
              </div>
            </div>

            <!-- Quick Region Focus Bar -->
            <div class="se-uv-regions" role="group" aria-label="2D 区域快速聚焦">
              <button type="button" :class="{ 'is-active': uvFocusKey === 'all' }" @click="focusUvRegion('all')">全图</button>
              <button type="button" :class="{ 'is-active': uvFocusKey === 'head' }" @click="focusUvRegion('head')">头</button>
              <button type="button" :class="{ 'is-active': uvFocusKey === 'hat' }" @click="focusUvRegion('hat')">外帽</button>
              <button type="button" :class="{ 'is-active': uvFocusKey === 'body' }" @click="focusUvRegion('body')">躯干</button>
              <button type="button" :class="{ 'is-active': uvFocusKey === 'arms' }" @click="focusUvRegion('arms')">手臂</button>
              <button type="button" :class="{ 'is-active': uvFocusKey === 'legs' }" @click="focusUvRegion('legs')">腿部</button>
            </div>

            <div class="se-uv-canvas-box">
              <canvas
                ref="uvCanvasRef"
                class="se-uv-canvas"
                :class="{ 'is-pan': orbitMode }"
                @contextmenu.prevent
                @pointerdown="on2DPointerDown"
                @pointermove="on2DPointerMove"
                @pointerup="on2DPointerUp"
                @pointerleave="on2DPointerLeave"
                @wheel="on2DWheel"
              ></canvas>
            </div>

            <div class="se-uv-foot">
              <span class="muted se-uv-tip">
                <span v-if="uvCoordText !== '-- , --'" class="se-mono">UV({{ uvCoordText }}) · </span>滚轮缩放 · 右键/空格拖移
              </span>
              <div class="se-uv-actions">
                <button type="button" class="secondary se-xs-btn" title="将内层复制到外层做立体加厚" @click="copyInnerToOuter">复制内→外</button>
                <button type="button" class="secondary se-xs-btn" title="清空外层透明" @click="clearOuterLayer">清空外层</button>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- Right Inspector -->
      <aside class="card se-inspector" aria-label="颜色与图层设置">
        <!-- Color Picker -->
        <div class="se-block se-color-block">
          <div class="se-block-head">
            <span>画笔颜色</span>
            <span class="muted se-mini-hint">自定义 / 吸色</span>
          </div>
          <div class="se-color-bar">
            <label class="se-color-chip" :style="{ background: color }" title="点击打开调色板">
              <input type="color" :value="color" class="se-color-native-hidden" aria-label="选择颜色" @input="setColor(($event.target as HTMLInputElement).value)">
            </label>
            <input v-model="colorHexText" type="text" maxlength="7" class="se-hex-input se-mono" aria-label="十六进制色值" @change="onHexCommit">
          </div>
          <div class="se-swatch-grid">
            <button
              v-for="c in PRESET_COLORS"
              :key="c"
              type="button"
              class="se-swatch"
              :class="{ 'is-active': color.toLowerCase() === c, 'is-light': isLightSwatch(c) }"
              :style="{ background: c }"
              :title="c.toUpperCase()"
              @click="setColor(c)"
            ></button>
          </div>
          <div class="se-recent-section">
            <span class="muted se-mini-label">最近使用</span>
            <div class="se-swatch-grid se-recent-grid">
              <button
                v-for="c in recentColors"
                :key="'r-' + c"
                type="button"
                class="se-swatch is-recent"
                :class="{ 'is-active': !isPresetColor && color.toLowerCase() === c, 'is-light': isLightSwatch(c) }"
                :style="{ background: c }"
                :title="c.toUpperCase()"
                @click="setColor(c)"
              ></button>
            </div>
          </div>
        </div>

        <div class="se-divider"></div>

        <!-- Layer Toggle -->
        <div class="se-block">
          <div class="se-block-head">
            <span>绘制图层</span>
            <label class="se-check muted">
              <input v-model="showOuter" type="checkbox">
              显示外层
            </label>
          </div>
          <div class="se-seg se-seg-full" role="group" aria-label="绘制图层">
            <button type="button" :class="{ 'is-active': layer === 'inner' }" @click="setLayer('inner')">内层 · 基础</button>
            <button type="button" :class="{ 'is-active': layer === 'outer' }" @click="setLayer('outer')">外层 · 帽/衣袖</button>
          </div>
        </div>

        <div class="se-divider"></div>

        <!-- 6-Part Visibility Isolator -->
        <div class="se-block">
          <div class="se-block-head">
            <span>部位显隐隔离</span>
            <button type="button" class="ghost se-link-btn" @click="showAllParts">全部显示</button>
          </div>
          <div class="se-parts-row">
            <svg viewBox="0 0 96 112" class="se-humanoid" aria-label="点击切换部位显示">
              <g class="se-part" :class="{ 'is-hidden': !visibleParts.head }" @click="togglePart('head')">
                <rect x="32" y="4" width="32" height="28" rx="4" />
                <text x="48" y="21.5" text-anchor="middle" font-size="10">头</text>
              </g>
              <g class="se-part" :class="{ 'is-hidden': !visibleParts.body }" @click="togglePart('body')">
                <rect x="32" y="36" width="32" height="36" rx="4" />
                <text x="48" y="57.5" text-anchor="middle" font-size="10">躯干</text>
              </g>
              <g class="se-part" :class="{ 'is-hidden': !visibleParts.rightArm }" @click="togglePart('rightArm')">
                <rect x="13" y="36" width="15" height="36" rx="4" />
                <text x="20.5" y="57.5" text-anchor="middle" font-size="9.5">右</text>
              </g>
              <g class="se-part" :class="{ 'is-hidden': !visibleParts.leftArm }" @click="togglePart('leftArm')">
                <rect x="68" y="36" width="15" height="36" rx="4" />
                <text x="75.5" y="57.5" text-anchor="middle" font-size="9.5">左</text>
              </g>
              <g class="se-part" :class="{ 'is-hidden': !visibleParts.rightLeg }" @click="togglePart('rightLeg')">
                <rect x="32" y="76" width="14" height="32" rx="4" />
                <text x="39" y="95.5" text-anchor="middle" font-size="9.5">右</text>
              </g>
              <g class="se-part" :class="{ 'is-hidden': !visibleParts.leftLeg }" @click="togglePart('leftLeg')">
                <rect x="50" y="76" width="14" height="32" rx="4" />
                <text x="57" y="95.5" text-anchor="middle" font-size="9.5">左</text>
              </g>
            </svg>
            <p class="muted se-parts-hint">点击部位隐藏或显示，方便绘制腋下、颈底、腿内侧等死角。</p>
          </div>
        </div>

        <div class="se-divider"></div>

        <!-- Save / Apply / Export -->
        <div class="se-block">
          <label class="se-name-field">
            <span class="muted">皮肤名称</span>
            <input v-model="skinName" type="text" maxlength="32" placeholder="输入皮肤名称">
          </label>
          <div class="se-two-col">
            <button type="button" class="secondary se-sm-btn" :disabled="saving || applying" @click="saveToLibrary(false)">
              <PixelLoader v-if="saving" small label="保存中" />
              <template v-else>保存到皮肤库</template>
            </button>
            <button type="button" class="secondary se-sm-btn" :disabled="exporting" @click="exportPng">导出 PNG</button>
          </div>
          <button type="button" class="primary se-apply-btn" :disabled="!canApply" @click="saveToLibrary(true)">
            <PixelLoader v-if="applying" small label="正在应用" />
            <template v-else>{{ account ? '保存并应用皮肤' : '请先选择账号' }}</template>
          </button>
        </div>
      </aside>
    </div>
  </section>
</template>
