import type { PlayerObject } from 'skinview3d'

type EaseName =
  | 'linear'
  | 'inSine'
  | 'outSine'
  | 'inOutSine'
  | 'inQuad'
  | 'outQuad'
  | 'inOutQuad'
  | 'inOutCubic'
  | 'outBack'

type Keyframe = readonly [time: number, value: number, ease?: EaseName]

type ChannelName =
  | 'posY'
  | 'rootRx'
  | 'rootRy'
  | 'rootRz'
  | 'headRx'
  | 'headRy'
  | 'headRz'
  | 'bodyRx'
  | 'bodyRy'
  | 'bodyRz'
  | 'leftArmRx'
  | 'leftArmRy'
  | 'leftArmRz'
  | 'rightArmRx'
  | 'rightArmRy'
  | 'rightArmRz'
  | 'leftLegRx'
  | 'leftLegRy'
  | 'leftLegRz'
  | 'rightLegRx'
  | 'rightLegRy'
  | 'rightLegRz'

interface AnimationClip {
  name: string
  duration: number
  tracks: Partial<Record<ChannelName, readonly Keyframe[]>>
}

type Vec3 = [number, number, number]
type Quat = [number, number, number, number]

const DEG = Math.PI / 180

const easings: Record<EaseName, (t: number) => number> = {
  linear: (t) => t,
  inSine: (t) => 1 - Math.cos((t * Math.PI) / 2),
  outSine: (t) => Math.sin((t * Math.PI) / 2),
  inOutSine: (t) => -(Math.cos(Math.PI * t) - 1) / 2,
  inQuad: (t) => t * t,
  outQuad: (t) => 1 - (1 - t) * (1 - t),
  inOutQuad: (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
  inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  outBack: (t) => {
    const c1 = 1.35
    const c3 = c1 + 1
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2)
  },
}

function evalTrack(track: readonly Keyframe[] | undefined, t: number): number {
  if (!track || !track.length) return 0
  if (t <= track[0][0]) return track[0][1]
  const last = track[track.length - 1]
  if (t >= last[0]) return last[1]
  for (let i = 0; i < track.length - 1; i++) {
    const a = track[i]
    const b = track[i + 1]
    if (t >= a[0] && t <= b[0]) {
      const span = b[0] - a[0]
      if (span <= 0) return b[1]
      const u = (t - a[0]) / span
      const fn = easings[b[2] || 'inOutSine']
      return a[1] + (b[1] - a[1]) * fn(u)
    }
  }
  return 0
}

/** Euler XYZ -> unit quaternion [x, y, z, w] matching Three.js default 'XYZ' order. */
function quatFromEulerXYZ(rx: number, ry: number, rz: number): Quat {
  const c1 = Math.cos(rx * 0.5)
  const c2 = Math.cos(ry * 0.5)
  const c3 = Math.cos(rz * 0.5)
  const s1 = Math.sin(rx * 0.5)
  const s2 = Math.sin(ry * 0.5)
  const s3 = Math.sin(rz * 0.5)
  return [
    s1 * c2 * c3 + c1 * s2 * s3,
    c1 * s2 * c3 - s1 * c2 * s3,
    c1 * c2 * s3 + s1 * s2 * c3,
    c1 * c2 * c3 - s1 * s2 * s3,
  ]
}

function quatMul(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a
  const [bx, by, bz, bw] = b
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ]
}

function rotateVec(q: Quat, v: Vec3): Vec3 {
  const [qx, qy, qz, qw] = q
  const [vx, vy, vz] = v
  const tx = 2 * (qy * vz - qz * vy)
  const ty = 2 * (qz * vx - qx * vz)
  const tz = 2 * (qx * vy - qy * vx)
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ]
}

/**
 * Hand-choreographed keyframe clips tailored to Minecraft's blocky rig:
 * - Hierarchical waist-pivoted upper body: bodyRx/Ry/Rz carries head + both arms rigidly
 *   at their exact native Minecraft joint pivots (zero detached shoulders, zero neck/waist gaps)
 * - Correct Euler XYZ arm abduction signs: leftArmRz > 0 is OUTWARD (+X), rightArmRz < 0 is OUTWARD (-X)
 *   for ALL arm pitch angles (hanging, forward, or raised overhead)
 * - Carefully tuned joint angles so raised/swinging limbs never clip the head, torso, or each other
 */
const clips: readonly AnimationClip[] = [
  // 1. 歪头杀 — 好奇歪头 + 轻重心微偏 + 双臂微前自然垂放
  {
    name: 'curiousTilt',
    duration: 3.0,
    tracks: {
      posY: [[0, 0], [0.45, 0.22, 'outSine'], [2.1, 0.16, 'inOutSine'], [3.0, 0, 'inOutSine']],
      rootRz: [[0, 0], [0.55, 3.2, 'inOutSine'], [2.2, 2.8, 'inOutSine'], [3.0, 0, 'inOutSine']],
      bodyRy: [[0, 0], [0.55, 7, 'inOutSine'], [2.2, 6, 'inOutSine'], [3.0, 0, 'inOutSine']],
      headRz: [[0, 0], [0.62, 13, 'outBack'], [1.5, 11.5, 'inOutSine'], [2.15, 13.5, 'inOutSine'], [3.0, 0, 'inOutCubic']],
      headRy: [[0, 0], [0.6, 10, 'inOutSine'], [2.2, 9, 'inOutSine'], [3.0, 0, 'inOutSine']],
      headRx: [[0, 0], [0.6, 4, 'inOutSine'], [2.2, 3, 'inOutSine'], [3.0, 0, 'inOutSine']],
      leftArmRx: [[0, 0], [0.55, -16, 'inOutSine'], [2.2, -13, 'inOutSine'], [3.0, 0, 'inOutSine']],
      leftArmRz: [[0, 0], [0.55, 6, 'inOutSine'], [2.2, 5, 'inOutSine'], [3.0, 0, 'inOutSine']],
      rightArmRx: [[0, 0], [0.55, -16, 'inOutSine'], [2.2, -13, 'inOutSine'], [3.0, 0, 'inOutSine']],
      rightArmRz: [[0, 0], [0.55, -6, 'inOutSine'], [2.2, -5, 'inOutSine'], [3.0, 0, 'inOutSine']],
    },
  },
  // 2. 元气招手 — 躯干微倾反平衡 + 高举右手三连轻快挥手（右手全程外展，不穿头不脱臼）
  {
    name: 'cheerfulWave',
    duration: 3.4,
    tracks: {
      posY: [
        [0, 0], [0.45, 0.42, 'outQuad'], [0.85, 0.1, 'inOutSine'],
        [1.45, 0.34, 'inOutSine'], [2.05, 0.1, 'inOutSine'], [2.6, 0.28, 'inOutSine'], [3.4, 0, 'inOutSine'],
      ],
      bodyRz: [[0, 0], [0.5, 4.5, 'outBack'], [2.65, 5, 'inOutSine'], [3.4, 0, 'inOutCubic']],
      bodyRy: [[0, 0], [0.5, -5, 'inOutSine'], [2.65, -5, 'inOutSine'], [3.4, 0, 'inOutSine']],
      headRz: [[0, 0], [0.55, 6, 'outBack'], [1.5, 4, 'inOutSine'], [2.4, 6.5, 'inOutSine'], [3.4, 0, 'inOutCubic']],
      headRy: [[0, 0], [0.5, 9, 'inOutSine'], [2.6, 9, 'inOutSine'], [3.4, 0, 'inOutSine']],
      headRx: [[0, 0], [0.5, -4, 'inOutSine'], [2.6, -4, 'inOutSine'], [3.4, 0, 'inOutSine']],
      rightArmRx: [[0, 0], [0.48, -148, 'outBack'], [2.68, -148, 'linear'], [3.4, 0, 'inOutCubic']],
      // rightArmRz < 0 is OUTWARD (-X), held outward while raising & lowering past head height
      rightArmRz: [
        [0, 0], [0.24, -18, 'outSine'], [0.48, -18, 'linear'],
        [0.82, -38, 'inOutSine'], [1.16, -18, 'inOutSine'],
        [1.50, -38, 'inOutSine'], [1.84, -18, 'inOutSine'],
        [2.18, -38, 'inOutSine'], [2.56, -20, 'inOutSine'],
        [2.95, -18, 'linear'], [3.4, 0, 'inOutCubic'],
      ],
      leftArmRz: [[0, 0], [0.5, 10, 'outSine'], [2.65, 12, 'inOutSine'], [3.4, 0, 'inOutCubic']],
      leftArmRx: [[0, 0], [0.5, 10, 'inOutSine'], [2.65, 12, 'inOutSine'], [3.4, 0, 'inOutSine']],
    },
  },
  // 3. 开心拍手 — 双手身前四连轻快拍手 + 开心点头小颠（肩部紧贴躯干，双手在胸前干净拍合）
  {
    name: 'happyClap',
    duration: 2.9,
    tracks: {
      posY: [
        [0, 0],
        [0.45, 0.48, 'outQuad'], [0.68, 0, 'inQuad'],
        [0.95, 0.48, 'outQuad'], [1.18, 0, 'inQuad'],
        [1.45, 0.48, 'outQuad'], [1.68, 0, 'inQuad'],
        [1.95, 0.48, 'outQuad'], [2.22, 0, 'inQuad'],
        [2.9, 0, 'inOutSine'],
      ],
      headRx: [
        [0, 0],
        [0.45, 6, 'outQuad'], [0.7, -3, 'inOutSine'],
        [0.95, 6, 'outQuad'], [1.2, -3, 'inOutSine'],
        [1.45, 6, 'outQuad'], [1.7, -3, 'inOutSine'],
        [1.95, 6, 'outQuad'], [2.3, 0, 'inOutSine'],
        [2.9, 0, 'linear'],
      ],
      headRz: [[0, 0], [0.7, 5, 'inOutSine'], [1.5, -5, 'inOutSine'], [2.2, 4, 'inOutSine'], [2.9, 0, 'inOutSine']],
      leftArmRx: [[0, 0], [0.35, -74, 'outQuad'], [2.25, -74, 'linear'], [2.9, 0, 'inOutCubic']],
      rightArmRx: [[0, 0], [0.35, -74, 'outQuad'], [2.25, -74, 'linear'], [2.9, 0, 'inOutCubic']],
      // When arms point forward (Rx=-74°), leftArmRz < 0 & rightArmRz > 0 bring hands together in front
      leftArmRz: [
        [0, 0], [0.35, 3, 'outQuad'],
        [0.48, -17, 'inQuad'], [0.72, 4, 'outQuad'],
        [0.98, -17, 'inQuad'], [1.22, 4, 'outQuad'],
        [1.48, -17, 'inQuad'], [1.72, 4, 'outQuad'],
        [1.98, -17, 'inQuad'], [2.25, 2, 'outQuad'],
        [2.9, 0, 'inOutCubic'],
      ],
      rightArmRz: [
        [0, 0], [0.35, -3, 'outQuad'],
        [0.48, 17, 'inQuad'], [0.72, -4, 'outQuad'],
        [0.98, 17, 'inQuad'], [1.22, -4, 'outQuad'],
        [1.48, 17, 'inQuad'], [1.72, -4, 'outQuad'],
        [1.98, 17, 'inQuad'], [2.25, -2, 'outQuad'],
        [2.9, 0, 'inOutCubic'],
      ],
    },
  },
  // 4. 东张西望 — 好奇左右观察 + 小点头回看镜头（躯干带动双肩一起转）
  {
    name: 'lookAround',
    duration: 3.6,
    tracks: {
      bodyRy: [[0, 0], [0.65, 11, 'inOutCubic'], [1.35, 11, 'linear'], [2.25, -11, 'inOutCubic'], [2.9, -11, 'linear'], [3.6, 0, 'inOutCubic']],
      headRy: [[0, 0], [0.6, 30, 'outBack'], [1.3, 28, 'inOutSine'], [2.2, -30, 'outBack'], [2.85, -28, 'inOutSine'], [3.6, 0, 'inOutCubic']],
      headRz: [[0, 0], [0.65, 3.5, 'inOutSine'], [1.35, 3, 'linear'], [2.25, -3.5, 'inOutSine'], [2.9, -3, 'linear'], [3.6, 0, 'inOutSine']],
      headRx: [[0, 0], [0.6, -3, 'inOutSine'], [1.65, 5, 'inOutSine'], [2.25, -3, 'inOutSine'], [3.15, 4, 'inOutSine'], [3.6, 0, 'inOutSine']],
      leftArmRx: [[0, 0], [0.65, 10, 'inOutSine'], [2.25, -10, 'inOutSine'], [3.6, 0, 'inOutSine']],
      rightArmRx: [[0, 0], [0.65, -10, 'inOutSine'], [2.25, 10, 'inOutSine'], [3.6, 0, 'inOutSine']],
      leftArmRz: [[0, 0], [0.65, 5, 'inOutSine'], [2.9, 5, 'linear'], [3.6, 0, 'inOutSine']],
      rightArmRz: [[0, 0], [0.65, -5, 'inOutSine'], [2.9, -5, 'linear'], [3.6, 0, 'inOutSine']],
    },
  },
  // 5. 元气小跳 — 蓄力轻蹲 → 开心二连跳 + 双臂欢快张开
  {
    name: 'joyHop',
    duration: 2.6,
    tracks: {
      posY: [
        [0, 0], [0.24, -0.75, 'inQuad'],
        [0.62, 2.0, 'outQuad'], [1.02, -0.45, 'inQuad'],
        [1.42, 2.2, 'outQuad'], [1.86, -0.55, 'inQuad'],
        [2.25, 0.12, 'outSine'], [2.6, 0, 'inOutSine'],
      ],
      bodyRx: [
        [0, 0], [0.24, 5, 'inQuad'], [0.62, -3, 'outQuad'],
        [1.02, 4.5, 'inQuad'], [1.42, -3.5, 'outQuad'], [1.86, 4.5, 'inQuad'], [2.6, 0, 'outSine'],
      ],
      headRz: [[0, 0], [0.62, 8, 'inOutSine'], [1.42, -8, 'inOutSine'], [2.2, 0, 'inOutSine'], [2.6, 0, 'linear']],
      headRx: [[0, 0], [0.24, 4, 'inQuad'], [0.62, -6, 'outQuad'], [1.42, -7, 'outQuad'], [2.6, 0, 'inOutSine']],
      leftArmRx: [[0, 0], [0.24, 14, 'inQuad'], [0.62, -46, 'outBack'], [1.02, -10, 'inOutSine'], [1.42, -50, 'outBack'], [2.2, 0, 'inOutCubic'], [2.6, 0, 'linear']],
      rightArmRx: [[0, 0], [0.24, 14, 'inQuad'], [0.62, -46, 'outBack'], [1.02, -10, 'inOutSine'], [1.42, -50, 'outBack'], [2.2, 0, 'inOutCubic'], [2.6, 0, 'linear']],
      leftArmRz: [[0, 0], [0.24, 8, 'inQuad'], [0.62, 26, 'outQuad'], [1.02, 12, 'inOutSine'], [1.42, 30, 'outQuad'], [2.25, 0, 'inOutCubic'], [2.6, 0, 'linear']],
      rightArmRz: [[0, 0], [0.24, -8, 'inQuad'], [0.62, -26, 'outQuad'], [1.02, -12, 'inOutSine'], [1.42, -30, 'outQuad'], [2.25, 0, 'inOutCubic'], [2.6, 0, 'linear']],
      leftLegRx: [[0, 0], [0.62, -14, 'outQuad'], [1.02, 0, 'inQuad'], [1.42, -16, 'outQuad'], [1.86, 0, 'inQuad'], [2.6, 0, 'linear']],
      rightLegRx: [[0, 0], [0.62, -14, 'outQuad'], [1.02, 0, 'inQuad'], [1.42, -16, 'outQuad'], [1.86, 0, 'inQuad'], [2.6, 0, 'linear']],
    },
  },
  // 6. 小猫伸懒腰 — 慢慢高举双臂 V 字舒展 + 顶点轻晃 + 放松呼气（双臂自然外展，不穿头不脱臼）
  {
    name: 'catStretch',
    duration: 3.6,
    tracks: {
      posY: [[0, 0], [1.1, 0.75, 'inOutCubic'], [2.25, 0.8, 'inOutSine'], [3.1, -0.2, 'inOutSine'], [3.6, 0, 'outSine']],
      bodyRx: [[0, 0], [1.1, -5.5, 'inOutCubic'], [2.2, -6.5, 'inOutSine'], [3.15, 2, 'inOutSine'], [3.6, 0, 'outSine']],
      headRx: [[0, 0], [1.15, -13, 'inOutCubic'], [2.2, -14, 'inOutSine'], [3.15, 4, 'inOutSine'], [3.6, 0, 'outSine']],
      headRz: [[0, 0], [1.3, 5, 'inOutSine'], [1.85, -5, 'inOutSine'], [2.4, 3.5, 'inOutSine'], [3.6, 0, 'inOutSine']],
      leftArmRx: [[0, 0], [1.05, -154, 'inOutCubic'], [2.25, -158, 'inOutSine'], [3.2, 6, 'inOutCubic'], [3.6, 0, 'outSine']],
      rightArmRx: [[0, 0], [1.05, -154, 'inOutCubic'], [2.25, -158, 'inOutSine'], [3.2, 6, 'inOutCubic'], [3.6, 0, 'outSine']],
      // Outward V-stretch held wide while raising & lowering past head height
      leftArmRz: [[0, 0], [0.45, 22, 'outSine'], [1.05, 24, 'inOutSine'], [1.65, 30, 'inOutSine'], [2.25, 24, 'inOutSine'], [2.85, 22, 'linear'], [3.6, 0, 'inOutCubic']],
      rightArmRz: [[0, 0], [0.45, -22, 'outSine'], [1.05, -24, 'inOutSine'], [1.65, -30, 'inOutSine'], [2.25, -24, 'inOutSine'], [2.85, -22, 'linear'], [3.6, 0, 'inOutCubic']],
    },
  },
  // 7. 俏皮摇摆 — 轻柔左右节拍晃悠 + 反向歪头
  {
    name: 'idolSway',
    duration: 3.6,
    tracks: {
      posY: [
        [0, 0], [0.45, 0.4, 'outSine'], [0.9, 0, 'inSine'],
        [1.35, 0.4, 'outSine'], [1.8, 0, 'inSine'],
        [2.25, 0.4, 'outSine'], [2.7, 0, 'inSine'],
        [3.15, 0.25, 'outSine'], [3.6, 0, 'inSine'],
      ],
      rootRz: [[0, 0], [0.45, 5, 'inOutSine'], [1.35, -5, 'inOutSine'], [2.25, 5, 'inOutSine'], [3.15, -3.5, 'inOutSine'], [3.6, 0, 'inOutSine']],
      bodyRy: [[0, 0], [0.45, 9, 'inOutSine'], [1.35, -9, 'inOutSine'], [2.25, 9, 'inOutSine'], [3.15, -5, 'inOutSine'], [3.6, 0, 'inOutSine']],
      headRz: [[0, 0], [0.55, -8, 'inOutSine'], [1.45, 8, 'inOutSine'], [2.35, -8, 'inOutSine'], [3.2, 4, 'inOutSine'], [3.6, 0, 'inOutSine']],
      headRy: [[0, 0], [0.5, 8, 'inOutSine'], [1.4, -8, 'inOutSine'], [2.3, 8, 'inOutSine'], [3.6, 0, 'inOutSine']],
      leftArmRx: [[0, 0], [0.45, -22, 'inOutSine'], [1.35, 14, 'inOutSine'], [2.25, -22, 'inOutSine'], [3.15, 10, 'inOutSine'], [3.6, 0, 'inOutSine']],
      rightArmRx: [[0, 0], [0.45, 14, 'inOutSine'], [1.35, -22, 'inOutSine'], [2.25, 14, 'inOutSine'], [3.15, -14, 'inOutSine'], [3.6, 0, 'inOutSine']],
      leftArmRz: [[0, 0], [0.45, 12, 'inOutSine'], [1.35, 6, 'inOutSine'], [2.25, 12, 'inOutSine'], [3.6, 0, 'inOutSine']],
      rightArmRz: [[0, 0], [0.45, -6, 'inOutSine'], [1.35, -12, 'inOutSine'], [2.25, -6, 'inOutSine'], [3.6, 0, 'inOutSine']],
      leftLegRx: [[0, 0], [0.45, 11, 'inOutSine'], [1.35, -11, 'inOutSine'], [2.25, 11, 'inOutSine'], [3.6, 0, 'inOutSine']],
      rightLegRx: [[0, 0], [0.45, -11, 'inOutSine'], [1.35, 11, 'inOutSine'], [2.25, -11, 'inOutSine'], [3.6, 0, 'inOutSine']],
    },
  },
  // 8. 打瞌睡惊醒 — 小鸡啄米两连垂头 → 突然惊醒一抖 → 害羞左右看看
  {
    name: 'sleepyNod',
    duration: 4.0,
    tracks: {
      posY: [[0, 0], [2.15, -0.25, 'inOutSine'], [2.38, 0.55, 'outBack'], [2.75, 0, 'inOutSine'], [4.0, 0, 'linear']],
      bodyRx: [[0, 0], [1.0, 3, 'inOutSine'], [2.15, 4.5, 'inQuad'], [2.38, -2, 'outBack'], [2.8, 0, 'inOutSine'], [4.0, 0, 'linear']],
      headRx: [
        [0, 0], [0.95, 14, 'inQuad'], [1.22, 8, 'outSine'],
        [2.15, 19, 'inQuad'], [2.38, -8, 'outBack'],
        [2.85, 0, 'inOutSine'], [4.0, 0, 'linear'],
      ],
      headRz: [[0, 0], [2.15, 5, 'inOutSine'], [2.38, -4, 'outBack'], [3.1, 3, 'inOutSine'], [4.0, 0, 'inOutSine']],
      headRy: [[0, 0], [2.4, 0, 'linear'], [2.85, 17, 'inOutSine'], [3.35, -17, 'inOutSine'], [4.0, 0, 'inOutSine']],
      leftArmRz: [[0, 0], [2.15, 2, 'linear'], [2.38, 14, 'outBack'], [2.85, 3, 'inOutSine'], [4.0, 0, 'inOutSine']],
      rightArmRz: [[0, 0], [2.15, -2, 'linear'], [2.38, -14, 'outBack'], [2.85, -3, 'inOutSine'], [4.0, 0, 'inOutSine']],
      leftArmRx: [[0, 0], [2.15, 4, 'linear'], [2.38, -14, 'outBack'], [2.9, 0, 'inOutSine'], [4.0, 0, 'linear']],
      rightArmRx: [[0, 0], [2.15, 4, 'linear'], [2.38, -14, 'outBack'], [2.9, 0, 'inOutSine'], [4.0, 0, 'linear']],
    },
  },
]

const REST_DURATION = 2.0

interface TimelineSlot {
  clip: AnimationClip
  start: number
  end: number
}

const timeline: TimelineSlot[] = []
let totalDuration = 0
for (const clip of clips) {
  const start = totalDuration + REST_DURATION
  const end = start + clip.duration
  timeline.push({ clip, start, end })
  totalDuration = end
}

export interface BoneSnapshot {
  head: [number, number, number]
  body: [number, number, number]
  leftArm: [number, number, number]
  rightArm: [number, number, number]
  leftLeg: [number, number, number]
  rightLeg: [number, number, number]
}

export function snapshotBones(player: PlayerObject): BoneSnapshot {
  const s = player.skin
  return {
    head: [s.head.position.x, s.head.position.y, s.head.position.z],
    body: [s.body.position.x, s.body.position.y, s.body.position.z],
    leftArm: [s.leftArm.position.x, s.leftArm.position.y, s.leftArm.position.z],
    rightArm: [s.rightArm.position.x, s.rightArm.position.y, s.rightArm.position.z],
    leftLeg: [s.leftLeg.position.x, s.leftLeg.position.y, s.leftLeg.position.z],
    rightLeg: [s.rightLeg.position.x, s.rightLeg.position.y, s.rightLeg.position.z],
  }
}

export function resetSkinRig(player: PlayerObject, base: BoneSnapshot | null) {
  const s = player.skin
  player.rotation.order = 'YXZ'
  player.position.set(0, 0, 0)
  player.rotation.x = 0
  player.rotation.z = 0
  s.rotation.set(0, 0, 0)
  for (const key of ['head', 'body', 'leftArm', 'rightArm', 'leftLeg', 'rightLeg'] as const) {
    s[key].rotation.set(0, 0, 0)
    const p = base?.[key]
    if (p) s[key].position.set(p[0], p[1], p[2])
  }
}

function applyUpperBodyKinematics(
  player: PlayerObject,
  base: BoneSnapshot | null,
  bodyRx: number,
  bodyRy: number,
  bodyRz: number,
  headRx: number,
  headRy: number,
  headRz: number,
  leftArmRx: number,
  leftArmRy: number,
  leftArmRz: number,
  rightArmRx: number,
  rightArmRy: number,
  rightArmRz: number,
) {
  const s = player.skin

  // Exact native skinview3d joint pivots — kept rigidly attached to the torso (zero detached shoulders/neck/waist)
  const bHead: Vec3 = base?.head ?? [0, 0, 0]
  const bBody: Vec3 = base?.body ?? [0, -6, 0]
  const bLeftArm: Vec3 = base?.leftArm ?? [5, -2, 0]
  const bRightArm: Vec3 = base?.rightArm ?? [-5, -2, 0]

  const qTorso = quatFromEulerXYZ(bodyRx, bodyRy, bodyRz)
  const qHeadLocal = quatFromEulerXYZ(headRx, headRy, headRz)
  const qLeftArmLocal = quatFromEulerXYZ(leftArmRx, leftArmRy, leftArmRz)
  const qRightArmLocal = quatFromEulerXYZ(rightArmRx, rightArmRy, rightArmRz)

  const waistY = -12
  const placeOnTorso = (localOffset: Vec3): Vec3 => {
    const [rx, ry, rz] = rotateVec(qTorso, localOffset)
    return [rx, waistY + ry, rz]
  }

  // Body pivots around waist (0, -12, 0)
  const bodyPos = placeOnTorso([bBody[0], bBody[1] - waistY, bBody[2]])
  s.body.position.set(bodyPos[0], bodyPos[1], bodyPos[2])
  s.body.quaternion.set(qTorso[0], qTorso[1], qTorso[2], qTorso[3])

  // Head follows torso rigidly at exact neck pivot
  const headPos = placeOnTorso([bHead[0], bHead[1] - waistY, bHead[2]])
  const qHeadWorld = quatMul(qTorso, qHeadLocal)
  s.head.position.set(headPos[0], headPos[1], headPos[2])
  s.head.quaternion.set(qHeadWorld[0], qHeadWorld[1], qHeadWorld[2], qHeadWorld[3])

  // Arms follow torso rigidly at exact shoulder sockets (zero separation from body)
  const leftArmPos = placeOnTorso([bLeftArm[0], bLeftArm[1] - waistY, bLeftArm[2]])
  const qLeftWorld = quatMul(qTorso, qLeftArmLocal)
  s.leftArm.position.set(leftArmPos[0], leftArmPos[1], leftArmPos[2])
  s.leftArm.quaternion.set(qLeftWorld[0], qLeftWorld[1], qLeftWorld[2], qLeftWorld[3])

  const rightArmPos = placeOnTorso([bRightArm[0], bRightArm[1] - waistY, bRightArm[2]])
  const qRightWorld = quatMul(qTorso, qRightArmLocal)
  s.rightArm.position.set(rightArmPos[0], rightArmPos[1], rightArmPos[2])
  s.rightArm.quaternion.set(qRightWorld[0], qRightWorld[1], qRightWorld[2], qRightWorld[3])
}

export function applyCuteShowcaseFrame(
  player: PlayerObject,
  base: BoneSnapshot | null,
  time: number,
  delta: number,
  autoRotate: boolean,
) {
  resetSkinRig(player, base)
  const s = player.skin

  // Subtle living breathing layer present at all times
  const breath = Math.cos(time * 2.1) * 0.025 + 0.042
  const idleHeadY = Math.sin(time * 0.75) * 0.09
  const idleHeadX = Math.sin(time * 1.15) * 0.03

  const loopT = ((time % totalDuration) + totalDuration) % totalDuration
  const active = timeline.find((slot) => loopT >= slot.start && loopT <= slot.end)

  if (!active) {
    applyUpperBodyKinematics(
      player,
      base,
      0,
      0,
      0,
      idleHeadX,
      idleHeadY,
      Math.sin(time * 0.75) * 0.04,
      Math.sin(time * 1.3) * 0.025,
      0,
      breath,
      -Math.sin(time * 1.3) * 0.025,
      0,
      -breath,
    )
  } else {
    const localT = loopT - active.start
    const tr = active.clip.tracks
    const ev = (name: ChannelName) => evalTrack(tr[name], localT)

    // Smoothly attenuate ambient idle head drift during expressive clips
    const edgeFade = Math.min(1, localT / 0.35, (active.clip.duration - localT) / 0.35)
    const idleMix = 1 - Math.max(0, edgeFade) * 0.8

    player.position.y = ev('posY')
    player.rotation.x = ev('rootRx') * DEG
    player.rotation.z = ev('rootRz') * DEG

    // Attenuate ambient breathing Rz during clips that intentionally bring hands inward (happyClap)
    const breathMix = active.clip.name === 'happyClap' ? 1 - Math.max(0, edgeFade) : 1

    applyUpperBodyKinematics(
      player,
      base,
      ev('bodyRx') * DEG,
      ev('bodyRy') * DEG,
      ev('bodyRz') * DEG,
      ev('headRx') * DEG + idleHeadX * idleMix,
      ev('headRy') * DEG + idleHeadY * idleMix,
      ev('headRz') * DEG,
      ev('leftArmRx') * DEG,
      ev('leftArmRy') * DEG,
      ev('leftArmRz') * DEG + breath * breathMix,
      ev('rightArmRx') * DEG,
      ev('rightArmRy') * DEG,
      ev('rightArmRz') * DEG - breath * breathMix,
    )

    s.leftLeg.rotation.x = ev('leftLegRx') * DEG
    s.leftLeg.rotation.y = ev('leftLegRy') * DEG
    s.leftLeg.rotation.z = ev('leftLegRz') * DEG

    s.rightLeg.rotation.x = ev('rightLegRx') * DEG
    s.rightLeg.rotation.y = ev('rightLegRy') * DEG
    s.rightLeg.rotation.z = ev('rightLegRz') * DEG
  }

  if (autoRotate) {
    player.rotation.y += delta * 0.7
  }
}
