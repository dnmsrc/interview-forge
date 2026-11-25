<script setup lang="ts">
/**
 * 知识星海（Atlas）· 三维考点星海
 * ----------------------------------------------------------------------------
 * 与 `/graph`（闯关目录 + 关系聚焦）并列的新入口，不替换它：老图谱按「学什么、下一关是谁」
 * 组织，回答的是线性推进；这一页回答的是「我这张知识地图长什么样」——450 个考点铺成一个
 * 可以转起来看的星海。
 *
 * 设计参考 github.com/asdfd3/3d-memory-sea（MIT）的三条取舍：
 *   1. 纯 Canvas 2D + 手写透视投影，不引 WebGL / 图库。450 点 + 1263 条语义边远没到需要
 *      3D 引擎的量级，瓶颈是投影与逐点绘制，不是光影。
 *   2. 位置不是随机的：簇先定球面上的方向，成员再在各自球壳里散开。这里把「簇」换成真实
 *      层级——板块 → 模块 → 章节 → 考点，四级同心球壳，于是星团形状本身就是知识结构。
 *   3. 颜色编码一个维度、大小编码另一个：颜色 = 板块（5 色，决定归属），半径 = 层级与权重，
 *      亮度与光环 = 掌握四态。掌握态不拿来当主色，因为 450 个点里 423 个还没碰过，
 *      全按掌握着色就是一片灰。
 *
 * 第一版只做基础：旋转/缩放/平移、悬停、点选、详情卡、板块过滤、复位、标签开关。
 * 刻意没做的（等验证过再加）：布局缓存、检索高亮、路径动画、节点拖拽、时间轴复盘。
 */
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, shallowRef } from 'vue'
import { useRouter } from 'vue-router'
import type { GraphNode } from '@shared/types'
import { RELATION_META, type RelationType } from '@shared/relations'
import { ipc } from '../lib/ipc'
import { DOMAIN_LABEL } from '../lib/ui'
import KnowledgeDrawer from '../components/KnowledgeDrawer.vue'

/* ---------------------------------- 常量 ---------------------------------- */

/** 固定顺序：布局必须与数据到达顺序无关，否则每次打开星团都会转到不同角度 */
const DOMAIN_ORDER = ['fe', 'be', 'cs', 'ai', 'eng'] as const
const DOMAIN_RGB: Record<string, [number, number, number]> = {
  fe: [110, 168, 255],   // 蓝
  be: [79, 214, 196],    // 青
  cs: [169, 140, 255],   // 紫
  ai: [255, 159, 90],    // 橙
  eng: [255, 209, 102]   // 金
}
const GOLDEN = 2.399963229728653
const FOCAL = 1050
const CAM0 = { yaw: 0.52, pitch: -0.42, dist: 1580, panX: 0, panY: 88 }
/** 四级同心球壳半径：第 N 层子节点围绕父节点张开的最远距离 */
const SHELL: Record<number, number> = { 2: 150, 3: 45, 4: 20 }
/** 五个板块在赤道圈上的半径，配合 y 轴微差形成倾斜星系盘 */
const DOMAIN_RING = 540

/* ---------------------------------- 数据 ---------------------------------- */

interface Star {
  id: string
  parentId: string | null
  title: string
  domain: string
  level: number
  mastery: number
  qTotal: number
  qDone: number
  weight: number
  summary: string | null
  x: number
  y: number
  z: number
  phase: number
  rgb: [number, number, number]
  /** 世界坐标下的核心半径（投影前），越大越重 */
  core: number
}

interface Edge {
  a: string
  b: string
  type: RelationType
  rgb: [number, number, number]
  alpha: number
}

/** 屏幕矩形，用于标签避让 */
interface Rect { x1: number; y1: number; x2: number; y2: number }

/* ---------------------------------- 状态 ---------------------------------- */

const router = useRouter()
const root = ref<HTMLElement | null>(null)
const canvas = ref<HTMLCanvasElement | null>(null)
const loading = ref(true)
const failed = ref('')
const ready = ref(false)

const counts = ref({ nodes: 0, edges: 0, lit: 0, learning: 0, stale: 0, fresh: 0 })

/** 非响应式渲染数据：每帧都要遍历，套上 Proxy 只会白白多一层拦截 */
let stars: Star[] = []
let edges: Edge[] = []
let structLinks: { a: Star; b: Star }[] = []
let byId = new Map<string, Star>()
let cam = { ...CAM0 }

const selected = shallowRef<Star | null>(null)
const visible = ref<Set<string>>(new Set(DOMAIN_ORDER))
const showLabels = ref(true)
const drawerOpen = ref(false)
const drawerNode = ref<string | null>(null)

const legend = computed(() =>
  DOMAIN_ORDER.map((d) => ({ id: d, label: DOMAIN_LABEL[d] ?? d, rgb: DOMAIN_RGB[d] }))
)

/* ------------------------------- 画布与相机 ------------------------------- */

let ctx: CanvasRenderingContext2D | null = null
let dpr = 1
let cssW = 0
let cssH = 0
let raf = 0
let running = false
let resizeObs: ResizeObserver | null = null
/** 上一帧的屏幕坐标，命中测试与 hover 都用它，避免重复投影 */
let screen = new Map<string, { x: number; y: number; f: number; depth: number }>()
/** 预渲染的光晕贴图：径向渐变逐帧建会拖慢 450 个点的绘制 */
let glowSprites = new Map<string, HTMLCanvasElement>()

function hash(str: string) {
  let h = 2166136261
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }
  return h >>> 0
}
const rand = (str: string) => (hash(str) % 100000) / 100000

function resize() {
  const el = canvas.value
  if (!el || !root.value) return
  cssW = root.value.clientWidth
  cssH = root.value.clientHeight
  dpr = Math.min(2, window.devicePixelRatio || 1)
  el.width = Math.floor(cssW * dpr)
  el.height = Math.floor(cssH * dpr)
  el.style.width = `${cssW}px`
  el.style.height = `${cssH}px`
  ctx?.setTransform(dpr, 0, 0, dpr, 0, 0)
}

function sprite(rgb: [number, number, number]) {
  const key = rgb.join(',')
  const hit = glowSprites.get(key)
  if (hit) return hit
  const size = 64
  const c = document.createElement('canvas')
  c.width = size
  c.height = size
  const g = c.getContext('2d')!
  const grd = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2)
  const [r, gg, b] = rgb
  grd.addColorStop(0, `rgba(${r},${gg},${b},1)`)
  grd.addColorStop(0.18, `rgba(${r},${gg},${b},0.62)`)
  grd.addColorStop(0.42, `rgba(${r},${gg},${b},0.20)`)
  grd.addColorStop(1, `rgba(${r},${gg},${b},0)`)
  g.fillStyle = grd
  g.fillRect(0, 0, size, size)
  glowSprites.set(key, c)
  return c
}

/* ---------------------------------- 布局 ---------------------------------- */

/** 斐波那契球面：n 个点在一个球壳上尽量均匀地铺开 */
function shellDirs(n: number, r: number, seed: string) {
  const out: { x: number; y: number; z: number }[] = []
  for (let i = 0; i < n; i++) {
    if (n === 1) {
      // 单子节点落在固定方向上：居中会和父点重合，看上去像一个点
      const a = rand(seed + 'a') * Math.PI * 2
      out.push({ x: Math.cos(a) * r * 0.7, y: r * 0.35, z: Math.sin(a) * r * 0.7 })
      continue
    }
    const y = 1 - (i / (n - 1)) * 2
    const ring = Math.sqrt(Math.max(0, 1 - y * y))
    const phi = i * GOLDEN + rand(seed + i) * 0.5
    // 压扁 y：球壳变成略扁的椭球，从默认俯角看层次更清楚
    out.push({ x: Math.cos(phi) * ring * r, y: y * r * 0.86, z: Math.sin(phi) * ring * r })
  }
  return out
}

function buildLayout(list: Star[]) {
  const kids = new Map<string, Star[]>()
  for (const s of list) {
    if (!s.parentId) continue
    const arr = kids.get(s.parentId) ?? []
    arr.push(s)
    kids.set(s.parentId, arr)
  }

  const centers = new Map<string, { x: number; y: number; z: number }>()
  DOMAIN_ORDER.forEach((d, i) => {
    const a = (i / DOMAIN_ORDER.length) * Math.PI * 2 + 0.55
    centers.set(d, {
      x: Math.cos(a) * DOMAIN_RING,
      y: Math.sin(a * 2) * DOMAIN_RING * 0.11,
      z: Math.sin(a) * DOMAIN_RING
    })
  })

  const place = (parent: Star, depth: number) => {
    const children = kids.get(parent.id)
    if (!children?.length) return
    const r = SHELL[depth + 1] ?? 18
    // 子节点数量对球壳做一点补偿：5 个子节点需要的壳比 2 个更大，否则挤成一坨
    const scaled = r * Math.max(0.72, Math.min(1.5, Math.sqrt(children.length / 4)))
    const dirs = shellDirs(children.length, scaled, parent.id)
    children.forEach((c, i) => {
      c.x = parent.x + dirs[i].x
      c.y = parent.y + dirs[i].y
      c.z = parent.z + dirs[i].z
      place(c, depth + 1)
    })
  }

  for (const s of list) {
    if (s.parentId) continue
    const c = centers.get(s.domain) ?? { x: 0, y: 0, z: 0 }
    s.x = c.x
    s.y = c.y
    s.z = c.z
    place(s, 1)
  }
}

/* -------------------------------- 数据装配 -------------------------------- */

const CORE_BY_LEVEL: Record<number, number> = { 1: 4.6, 2: 3.0, 3: 1.9, 4: 1.3 }

function toStars(roots: GraphNode[]): Star[] {
  const out: Star[] = []
  const walk = (n: GraphNode) => {
    const mastery = Number(n.masteryLevel ?? n.mastery_level ?? 0)
    const weight = Number(n.weight ?? 1)
    out.push({
      id: n.id,
      parentId: n.parent ?? null,
      title: n.title,
      domain: n.domain,
      level: n.level,
      mastery,
      qTotal: n.qTotal ?? 0,
      qDone: n.qDone ?? 0,
      weight,
      summary: n.summary ?? null,
      x: 0,
      y: 0,
      z: 0,
      phase: rand(n.id) * Math.PI * 2,
      rgb: DOMAIN_RGB[n.domain] ?? [170, 185, 210],
      core: (CORE_BY_LEVEL[n.level] ?? 1.2) * (1 + Math.min(0.5, (weight - 1) * 0.12))
    })
    for (const c of n.children ?? []) walk(c)
  }
  for (const r of roots) walk(r)
  return out
}

/** 语义边的视觉权重：进阶/依存是学习主链，要看得见；relate 有 800 多条，只能当雾 */
const EDGE_ALPHA: Record<RelationType, number> = {
  advance: 0.15, depend: 0.13, apply: 0.10, evolve: 0.09,
  parallel: 0.07, contrast: 0.075, analogy: 0.06, verify: 0.07, relate: 0.038
}

const hexRgb = (hex: string): [number, number, number] => {
  const v = hex.replace('#', '')
  return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)]
}

async function load() {
  loading.value = true
  failed.value = ''
  try {
    // tree 会先重算一次四态（到期未复习要当场变生疏），首次打开可能几百毫秒
    const [roots, es] = await Promise.all([ipc.graph.tree(), ipc.graph.edges()])
    stars = toStars(roots)
    byId = new Map(stars.map((s) => [s.id, s]))
    buildLayout(stars)

    edges = []
    for (const e of es) {
      const a = byId.get(e.from)
      const b = byId.get(e.to)
      if (!a || !b) continue
      const meta = RELATION_META[e.type]
      edges.push({
        a: e.from, b: e.to, type: e.type,
        rgb: hexRgb(meta?.hex.dark ?? '#8b949e'),
        alpha: EDGE_ALPHA[e.type] ?? 0.05
      })
    }
    structLinks = []
    for (const s of stars) {
      const p = s.parentId ? byId.get(s.parentId) : null
      if (p) structLinks.push({ a: p, b: s })
    }

    const c = { nodes: stars.length, edges: edges.length + structLinks.length, lit: 0, learning: 0, stale: 0, fresh: 0 }
    for (const s of stars) {
      if (s.mastery === 2) c.lit++
      else if (s.mastery === 1) c.learning++
      else if (s.mastery === 3) c.stale++
      else c.fresh++
    }
    counts.value = c
    ready.value = true
    // 仅开发环境暴露：QA 要精确点到某个考点，靠猜坐标不可靠。生产构建里这段会被 Vite 剔除。
    if (import.meta.env.DEV) {
      ;(window as any).__atlas = {
        stars: () => stars.map((s) => ({ id: s.id, title: s.title, domain: s.domain, level: s.level, mastery: s.mastery })),
        screen: () => Object.fromEntries(screen),
        cam: () => ({ ...cam })
      }
    }
  } catch (err) {
    failed.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
}

/* ---------------------------------- 渲染 ---------------------------------- */

function project(s: Star, t: number) {
  // 极小幅度的漂移，只为了让整片海「活着」；幅度必须远小于层间距，否则结构会散
  const wx = s.x + Math.sin(t / 3700 + s.phase) * 2.6
  const wy = s.y + Math.cos(t / 4300 + s.phase * 0.9) * 2.2
  const wz = s.z + Math.sin(t / 3100 + s.phase * 1.3) * 2.6
  const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw)
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch)
  const x1 = wx * cy - wz * sy
  const z1 = wx * sy + wz * cy
  const y1 = wy * cp - z1 * sp
  const z2 = wy * sp + z1 * cp
  const depth = cam.dist + z2
  const f = FOCAL / Math.max(180, depth)
  return {
    x: cssW / 2 + cam.panX * f + x1 * f,
    y: cssH / 2 + cam.panY * f + y1 * f,
    f,
    depth
  }
}

/** 掌握态的光环：未接触不画（423 个，画了就是噪声） */
function ringOf(s: Star): string | null {
  if (s.mastery === 1) return 'rgba(255,196,90,'
  if (s.mastery === 2) return 'rgba(104,224,147,'
  if (s.mastery === 3) return 'rgba(255,120,110,'
  return null
}

function drawSky(t: number) {
  if (!ctx) return
  ctx.save()
  for (let i = 0; i < 150; i++) {
    const x = ((hash(`sx${i}`) % 1000) / 1000) * cssW
    const y = ((hash(`sy${i}`) % 1000) / 1000) * cssH
    const a = 0.04 + ((Math.sin(t / 3000 + i) + 1) / 2) * 0.1
    ctx.fillStyle = `rgba(160,188,255,${a})`
    ctx.fillRect(x, y, 1, 1)
  }
  ctx.restore()
}

function frame(t: number) {
  if (!ctx) return
  raf = requestAnimationFrame(frame)
  ctx.clearRect(0, 0, cssW, cssH)
  drawSky(t)
  if (!ready.value) return

  const vis = visible.value
  const list = stars.filter((s) => vis.has(s.domain))
  const pos = new Map<string, { x: number; y: number; f: number; depth: number }>()
  for (const s of list) pos.set(s.id, project(s, t))
  screen = pos

  /* ---- 结构线（父子）：最淡的一层，用来让人看出星团是「章节包考点」 ---- */
  const structByDomain = new Map<string, Path2D>()
  for (const link of structLinks) {
    if (!vis.has(link.a.domain) || !vis.has(link.b.domain)) continue
    const A = pos.get(link.a.id)
    const B = pos.get(link.b.id)
    if (!A || !B) continue
    const p = structByDomain.get(link.b.domain) ?? new Path2D()
    p.moveTo(A.x, A.y)
    p.lineTo(B.x, B.y)
    structByDomain.set(link.b.domain, p)
  }
  ctx.lineWidth = 0.85
  for (const [domain, path] of structByDomain) {
    const [r, g, b] = DOMAIN_RGB[domain] ?? [150, 170, 200]
    ctx.strokeStyle = `rgba(${r},${g},${b},0.085)`
    ctx.stroke(path)
  }

  /* ---- 语义边：按 9 类分桶，每桶一次 stroke，避免 1263 次独立绘制 ---- */
  const edgeBuckets = new Map<RelationType, Path2D>()
  for (const e of edges) {
    const A = pos.get(e.a)
    const B = pos.get(e.b)
    if (!A || !B) continue
    // 两端都不可见时 pos 里没有，自然跳过
    const p = edgeBuckets.get(e.type) ?? new Path2D()
    p.moveTo(A.x, A.y)
    p.lineTo(B.x, B.y)
    edgeBuckets.set(e.type, p)
  }
  ctx.lineWidth = 0.9
  for (const [type, path] of edgeBuckets) {
    const meta = RELATION_META[type]
    const [r, g, b] = hexRgb(meta?.hex.dark ?? '#8b949e')
    ctx.strokeStyle = `rgba(${r},${g},${b},${EDGE_ALPHA[type] ?? 0.05})`
    ctx.stroke(path)
  }

  /* ---- 板块名：浮在每个星团的上方，作为整张图的坐标系 ---- */
  ctx.font = '600 13.5px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif'
  ctx.textAlign = 'center'
  // 用包围盒而不是点的平均位置：一个远处散点就能把平均值拉偏，标签会飘到团外面
  const domainBox = new Map<string, { minX: number; maxX: number; minY: number }>()
  for (const s of list) {
    const p = pos.get(s.id)
    if (!p) continue
    const b = domainBox.get(s.domain) ?? { minX: Infinity, maxX: -Infinity, minY: Infinity }
    b.minX = Math.min(b.minX, p.x)
    b.maxX = Math.max(b.maxX, p.x)
    b.minY = Math.min(b.minY, p.y)
    domainBox.set(s.domain, b)
  }
  // 板块名先占位：它是读图的第一层坐标，不能被模块名压住
  const taken: Rect[] = []
  const boxes: { domain: string; label: string; x: number; y: number; w: number; color: [number, number, number] }[] = []
  for (const [domain, b] of domainBox) {
    const label = DOMAIN_LABEL[domain] ?? domain
    const x = (b.minX + b.maxX) / 2
    const y = Math.max(26, b.minY - 13)
    const w = ctx.measureText(label).width + 18
    boxes.push({ domain, label, x, y, w, color: DOMAIN_RGB[domain] ?? [170, 185, 210] })
    taken.push({ x1: x - w / 2, y1: y - 12, x2: x + w / 2, y2: y + 8 })
  }
  for (const b of boxes) {
    const [r, g, bl] = b.color
    // 底板：名字压在线和点上会读不出来，垫一层近乎不透明的深色
    ctx.fillStyle = 'rgba(6,9,18,0.86)'
    ctx.strokeStyle = `rgba(${r},${g},${bl},0.28)`
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.roundRect(b.x - b.w / 2, b.y - 12, b.w, 20, 10)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = `rgba(${r},${g},${bl},0.95)`
    ctx.fillText(b.label, b.x, b.y + 2)
  }
  ctx.textAlign = 'left'

  /* ---- 点：远 → 近排序，后画的压住先画的 ---- */
  const order = list.slice().sort((a, b) => pos.get(b.id)!.depth - pos.get(a.id)!.depth)
  for (const s of order) {
    const p = pos.get(s.id)!
    // 层级决定基础亮度：一级板块像恒星，四级考点是星尘。全同亮度会让结构读不出来。
    const levelDim = s.level <= 2 ? 1 : s.level === 3 ? 0.84 : 0.72
    const dim = (s.mastery === 0 ? 0.62 : 1) * levelDim
    const isHot = selected.value?.id === s.id || hoverId === s.id
    const dot = Math.max(0.75, s.core * p.f * 2.1) * (isHot ? 1.9 : 1)
    const alpha = Math.min(1, (0.34 + p.f * 0.95) * dim) * (isHot ? 1 : 0.92)

    const glow = sprite(s.rgb)
    const gs = dot * (isHot ? 14 : 11)
    ctx.globalAlpha = alpha * (isHot ? 0.95 : 0.72)
    ctx.drawImage(glow, p.x - gs / 2, p.y - gs / 2, gs, gs)

    ctx.globalAlpha = alpha
    ctx.fillStyle = `rgba(${s.rgb[0]},${s.rgb[1]},${s.rgb[2]},${isHot ? 1 : 0.9})`
    ctx.beginPath()
    ctx.arc(p.x, p.y, dot, 0, Math.PI * 2)
    ctx.fill()

    const ring = ringOf(s)
    if (ring && (isHot || p.f > 0.5)) {
      ctx.globalAlpha = alpha * (isHot ? 0.9 : 0.5)
      ctx.strokeStyle = `${ring}${isHot ? 0.85 : 0.4})`
      ctx.lineWidth = isHot ? 1.5 : 1
      ctx.beginPath()
      ctx.arc(p.x, p.y, dot * (isHot ? 3.6 : 2.9), 0, Math.PI * 2)
      ctx.stroke()
    }
  }
  ctx.globalAlpha = 1

  /* ---- 标签：模块名按屏幕格子避让，只有接近时才出现 ---- */
  if (showLabels.value) drawModuleLabels(list, pos, taken)
  if (hoverId) drawHoverTag(pos)

  if (Date.now() - startedAt > 400) ready.value = true
}

function drawModuleLabels(
  list: Star[],
  pos: Map<string, { x: number; y: number; f: number }>,
  taken: Rect[]
) {
  if (!ctx) return
  const hits = (r: Rect) =>
    taken.some((t) => !(r.x2 < t.x1 || r.x1 > t.x2 || r.y2 < t.y1 || r.y1 > t.y2))
  ctx.font = '10.5px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif'
  ctx.textAlign = 'left'
  // 只标 level<=2，且只标最近的 20 个：43 个模块名全标出来必然叠成一片，
  // 剩下的靠悬停与选中补足（那时名字显示在详情卡里，信息更全）。
  const cands = list
    .filter((s) => s.level === 2)
    .sort((a, b) => (pos.get(b.id)?.f ?? 0) - (pos.get(a.id)?.f ?? 0))
  let drawn = 0
  for (const s of cands) {
    if (drawn >= 20) break
    const p = pos.get(s.id)
    if (!p || p.f < 0.58) continue
    if (p.x < 8 || p.x > cssW - 8 || p.y < 8 || p.y > cssH - 8) continue
    if (p.y < 104 && (p.x < 400 || p.x > cssW - 200)) continue
    if (p.y > cssH - 110 && (p.x < 600 || p.x > cssW - 340)) continue
    const label = s.title.length > 12 ? `${s.title.slice(0, 12)}…` : s.title
    const w = ctx.measureText(label).width
    const x = Math.round(p.x + 7)
    const y = Math.round(p.y - 4)
    const rect: Rect = { x1: x - 2, y1: y - 10, x2: x + w + 2, y2: y + 3 }
    if (x + w > cssW - 4 || hits(rect)) continue
    taken.push(rect)
    drawn++
    ctx.globalAlpha = Math.min(0.82, 0.5 + p.f * 0.4)
    ctx.fillStyle = `rgba(${s.rgb[0]},${s.rgb[1]},${s.rgb[2]},0.95)`
    ctx.fillText(label, x, y)
  }
  ctx.globalAlpha = 1
}

function drawHoverTag(pos: Map<string, { x: number; y: number }>) {
  if (!ctx || !hoverId) return
  const s = byId.get(hoverId)
  const p = pos.get(hoverId)
  if (!s || !p) return
  const label = s.title.length > 20 ? `${s.title.slice(0, 20)}…` : s.title
  ctx.font = '12px system-ui, -apple-system, "Microsoft YaHei", sans-serif'
  const w = ctx.measureText(label).width + 16
  const x = Math.min(cssW - w - 6, p.x + 12)
  const y = p.y - 30
  ctx.fillStyle = 'rgba(8,11,20,0.9)'
  ctx.strokeStyle = 'rgba(130,168,255,0.3)'
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.roundRect(x, y, w, 23, 7)
  ctx.fill()
  ctx.stroke()
  ctx.fillStyle = '#e3ecff'
  ctx.fillText(label, x + 8, y + 15)
}

/* ---------------------------------- 交互 ---------------------------------- */

let hoverId: string | null = null
let drag: { x: number; y: number; mode: 'orbit' | 'pan'; yaw: number; pitch: number; panX: number; panY: number } | null = null
let dragMoved = false
let startedAt = 0

function pick(mx: number, my: number): Star | null {
  let best: Star | null = null
  let bestDist = 17
  for (const s of stars) {
    if (!visible.value.has(s.domain)) continue
    const p = screen.get(s.id)
    if (!p) continue
    const d = Math.hypot(p.x - mx, p.y - my)
    if (d < bestDist) {
      bestDist = d
      best = s
    }
  }
  return best
}

/**
 * 用鼠标事件而不是 PointerEvent：CDP 的 Input.dispatchMouseEvent 只产生 mouse 事件，
 * 拿 pointer 监听去接会「拖动完全没反应」而 click 又正常——排查时极具误导性。
 * 监听到 window 上，拖动鼠标滑出画布也不会中断旋转。
 */
function localXY(e: MouseEvent) {
  const r = canvas.value!.getBoundingClientRect()
  return { x: e.clientX - r.left, y: e.clientY - r.top }
}

function onDown(e: MouseEvent) {
  if (e.button !== 0 && e.button !== 2) return
  const el = canvas.value
  if (!el || e.target !== el) return
  const { x, y } = localXY(e)
  drag = {
    x, y,
    mode: e.button === 2 ? 'pan' : 'orbit',
    yaw: cam.yaw, pitch: cam.pitch, panX: cam.panX, panY: cam.panY
  }
  dragMoved = false
  el.style.cursor = 'grabbing'
}

function onMove(e: MouseEvent) {
  const el = canvas.value
  if (!el) return
  if (drag) {
    const { x, y } = localXY(e)
    const dx = x - drag.x
    const dy = y - drag.y
    if (Math.hypot(dx, dy) > 4) dragMoved = true
    if (drag.mode === 'orbit') {
      cam.yaw = drag.yaw + dx * 0.0055
      // pitch 夹在 ±75°：越过极点后画面会翻面，读图会瞬间失去方向感
      cam.pitch = Math.max(-1.3, Math.min(1.3, drag.pitch - dy * 0.0055))
    } else {
      const k = cam.dist / FOCAL
      cam.panX = drag.panX - dx * k
      cam.panY = drag.panY - dy * k
    }
    return
  }
  if (e.target !== el) {
    hoverId = null
    return
  }
  const { x, y } = localXY(e)
  const hit = pick(x, y)
  hoverId = hit?.id ?? null
  el.style.cursor = hit ? 'pointer' : 'grab'
}

function onUp() {
  if (!drag) return
  drag = null
  if (canvas.value) canvas.value.style.cursor = hoverId ? 'pointer' : 'grab'
}

function onWheel(e: WheelEvent) {
  e.preventDefault()
  const factor = e.deltaY > 0 ? 1.07 : 0.935
  cam.dist = Math.min(3400, Math.max(520, cam.dist * factor))
}

function onClick(e: MouseEvent) {
  if (dragMoved) {
    dragMoved = false
    return
  }
  const { x, y } = localXY(e)
  const hit = pick(x, y)
  selected.value = hit
  if (hit) drawerNode.value = hit.id
}

function resetCam() {
  cam = { ...CAM0 }
  selected.value = null
  hoverId = null
  // 只有过滤状态下才需要重新取景：全览时 CAM0 就是手调好的构图，
  // 再按内容跨度自动伸缩反而会把画面推远（实测复位到 2493，比预期的 1580 远得多）
  if (!allVisible.value) recenter()
}

/**
 * 把可见内容重新框到画面中央。
 * 过滤掉板块后，剩下的星团还留在它原来的轨道位置上——不重新取景就会缩在角落，
 * 用户会以为「过滤把图弄丢了」。
 */
function recenter() {
  const list = stars.filter((s) => visible.value.has(s.domain))
  if (!list.length || !cssW || !cssH) return
  const box = () => {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, f = 0
    for (const s of list) {
      const p = project(s, 0)
      minX = Math.min(minX, p.x)
      maxX = Math.max(maxX, p.x)
      minY = Math.min(minY, p.y)
      maxY = Math.max(maxY, p.y)
      f += p.f
    }
    return { minX, maxX, minY, maxY, f: f / list.length }
  }
  const b0 = box()
  const span = Math.max(b0.maxX - b0.minX, b0.maxY - b0.minY)
  if (span > 1) {
    // f 与 dist 成反比，所以跨度与 dist 近似线性，调整一次即可
    const want = Math.min(cssW, cssH) * 0.72
    const k = Math.max(0.4, Math.min(2.4, span / want))
    cam.dist = Math.max(420, Math.min(3600, cam.dist * k))
  }
  const b1 = box()
  cam.panX += (cssW / 2 - (b1.minX + b1.maxX) / 2) / b1.f
  cam.panY += (cssH / 2 - (b1.minY + b1.maxY) / 2) / b1.f
}

function toggleDomain(d: string) {
  const next = new Set(visible.value)
  if (next.has(d)) next.delete(d)
  else next.add(d)
  // 全关掉会只剩空天幕，没有退路，所以至少留一个
  if (!next.size) next.add(d)
  visible.value = next
  recenter()
}

const allVisible = computed(() => visible.value.size === DOMAIN_ORDER.length)

function showAll() {
  visible.value = new Set(DOMAIN_ORDER)
  cam = { ...CAM0 }
}

function goPractice(id: string) {
  void router.push({ path: '/practice', query: { node: id } })
}

const selDomainLabel = computed(() => (selected.value ? DOMAIN_LABEL[selected.value.domain] ?? selected.value.domain : ''))
const selMastery = computed(() => {
  const m = selected.value?.mastery ?? 0
  return ['未接触', '学习中', '已掌握', '已生疏'][m] ?? '未接触'
})
const selMasteryTone = computed(() => {
  const m = selected.value?.mastery ?? 0
  return m === 2 ? 'ok' : m === 1 ? 'warn' : m === 3 ? 'bad' : 'dim'
})

/* ------------------------------- 生命周期 ------------------------------- */

function start() {
  if (running) return
  running = true
  raf = requestAnimationFrame(frame)
}
function stop() {
  running = false
  cancelAnimationFrame(raf)
}

onMounted(async () => {
  if (!canvas.value) return
  ctx = canvas.value.getContext('2d')
  resize()
  resizeObs = new ResizeObserver(() => resize())
  if (root.value) resizeObs.observe(root.value)
  // 挂在 window 上而不是 canvas 上：拖动到画布外时旋转不应中断
  window.addEventListener('mousemove', onMove)
  window.addEventListener('mouseup', onUp)
  startedAt = Date.now()
  start()
  await load()
  // 首次拿到数据后重排一次：canvas 尺寸此时才稳定
  resize()
})

onActivated(() => {
  // KeepAlive 回来时要重算尺寸并恢复循环，否则画布还停在离开时的窗口大小
  resize()
  window.addEventListener('mousemove', onMove)
  window.addEventListener('mouseup', onUp)
  start()
  if (!stars.length && !loading.value) void load()
})

onDeactivated(() => {
  stop()
  // 缓存的页面仍在 DOM 树外活着，window 监听必须摘掉，否则在别的页面上还会跑命中测试
  window.removeEventListener('mousemove', onMove)
  window.removeEventListener('mouseup', onUp)
})

onBeforeUnmount(() => {
  stop()
  window.removeEventListener('mousemove', onMove)
  window.removeEventListener('mouseup', onUp)
  resizeObs?.disconnect()
  glowSprites.clear()
})
</script>

<template>
  <div ref="root" class="atlas" :data-ready="ready ? '1' : '0'">
    <canvas
      ref="canvas"
      @mousedown="onDown"
      @click="onClick"
      @wheel="onWheel"
      @contextmenu.prevent
    />

    <!-- 左上：身份与总量 -->
    <div class="hud head">
      <div class="title-row">
        <h1>知识星海</h1>
        <span class="tag">实验版</span>
      </div>
      <p class="sub">每个点是一个考点，位置由层级决定，颜色看板块</p>
      <div class="stats">
        <span><b>{{ counts.nodes }}</b> 考点</span>
        <span class="sep" />
        <span><b>{{ counts.edges }}</b> 关系</span>
        <span class="sep" />
        <span><b>{{ counts.lit + counts.learning + counts.stale }}</b> 碰过</span>
      </div>
    </div>

    <!-- 右上：掌握四态图例。类名不能叫 .legend / .card / .pill：这三个是全局类，
         全局的 .legend 是「底部居中的图例」（left:50% + translateX + z-index:9），
         只覆盖一部分属性会把盒子拉满整个画布并吃掉所有鼠标事件——踩过。 -->
    <div class="hud ax-key">
      <div class="lg"><i class="dot m2" />已掌握 <b>{{ counts.lit }}</b></div>
      <div class="lg"><i class="dot m1" />学习中 <b>{{ counts.learning }}</b></div>
      <div class="lg"><i class="dot m3" />已生疏 <b>{{ counts.stale }}</b></div>
      <div class="lg"><i class="dot m0" />未接触 <b>{{ counts.fresh }}</b></div>
    </div>

    <!-- 左下：板块过滤 + 视图开关 -->
    <div class="hud tools">
      <div class="chips">
        <button class="chip" :class="{ on: allVisible }" @click="showAll">全部</button>
        <button
          v-for="d in legend" :key="d.id" class="chip" :class="{ on: visible.has(d.id) }"
          :style="{ '--c': `rgb(${d.rgb.join(',')})` }" @click="toggleDomain(d.id)"
        >
          <i class="sw" />{{ d.label }}
        </button>
      </div>
      <div class="acts">
        <button class="act" :class="{ on: showLabels }" @click="showLabels = !showLabels">标签</button>
        <button class="act" @click="resetCam">复位</button>
      </div>
    </div>

    <!-- 右下：选中详情 -->
    <div v-if="selected" class="hud ax-card">
      <button class="x" aria-label="关闭" @click="selected = null">×</button>
      <div class="k">{{ selDomainLabel }} · L{{ selected.level }}</div>
      <h3>{{ selected.title }}</h3>
      <div class="meta">
        <span class="ax-pill" :class="selMasteryTone">{{ selMastery }}</span>
        <span v-if="selected.qTotal">刷过 {{ selected.qDone }}/{{ selected.qTotal }} 题</span>
        <span v-else>暂无题目</span>
      </div>
      <p v-if="selected.summary" class="sum">{{ selected.summary }}</p>
      <div class="card-acts">
        <button class="primary" @click="goPractice(selected!.id)">去练习</button>
        <button @click="drawerOpen = true; drawerNode = selected!.id">知识全文</button>
      </div>
    </div>

    <div v-if="!selected" class="hint">拖动旋转 · 滚轮缩放 · 右键平移 · 点一颗星看详情</div>
    <div v-if="loading" class="veil">正在重算掌握状态与布局…</div>
    <div v-else-if="failed" class="veil err">读不到图谱：{{ failed }}</div>

    <KnowledgeDrawer
      v-model:open="drawerOpen"
      :node-id="drawerNode"
      @practice-node="(id: string) => goPractice(id)"
    />
  </div>
</template>

<style scoped>
.atlas {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  background:
    radial-gradient(120% 90% at 50% 40%, #0b1020 0%, #070911 55%, #04050a 100%);
  color: #cfd8ea;
  user-select: none;
}
canvas { position: absolute; inset: 0; display: block; cursor: grab; touch-action: none }

.hud {
  position: absolute;
  z-index: 3;
  background: rgba(10, 14, 24, 0.66);
  border: 1px solid rgba(122, 162, 255, 0.16);
  border-radius: 12px;
  backdrop-filter: blur(9px);
  box-shadow: 0 18px 48px -20px rgba(0, 0, 0, 0.8);
}

.head { top: 16px; left: 16px; padding: 12px 15px; max-width: 340px }
.title-row { display: flex; align-items: center; gap: 8px }
.head h1 { margin: 0; font-size: 15px; font-weight: 650; letter-spacing: 0.1em; color: #a8c4ff }
.tag {
  font-size: 10px; padding: 1px 7px; border-radius: 999px; color: #8aa0c8;
  border: 1px solid rgba(122, 162, 255, 0.28); background: rgba(122, 162, 255, 0.08);
}
.head .sub { margin: 6px 0 0; font-size: 11.5px; line-height: 1.5; color: #75839f }
.stats { margin-top: 9px; display: flex; align-items: center; gap: 9px; font-size: 11.5px; color: #8d9ab5 }
.stats b { color: #dfe8ff; font-weight: 650; font-variant-numeric: tabular-nums }
.stats .sep { width: 1px; height: 10px; background: rgba(122, 162, 255, 0.22) }

.ax-key { top: 16px; right: 16px; left: auto; bottom: auto; transform: none; padding: 10px 12px; display: grid; gap: 5px; z-index: 3 }
.lg { display: flex; align-items: center; gap: 7px; font-size: 11.5px; color: #93a1bb }
.lg b { margin-left: auto; padding-left: 12px; color: #dfe8ff; font-variant-numeric: tabular-nums }
.lg .dot { width: 7px; height: 7px; border-radius: 50% }
.dot.m0 { background: #7f8da8; opacity: 0.55 }
.dot.m1 { background: #ffc45a; box-shadow: 0 0 7px rgba(255, 196, 90, 0.7) }
.dot.m2 { background: #68e093; box-shadow: 0 0 7px rgba(104, 224, 147, 0.7) }
.dot.m3 { background: #ff786e; box-shadow: 0 0 7px rgba(255, 120, 110, 0.7) }

.tools { left: 16px; bottom: 16px; padding: 9px 10px; display: grid; gap: 8px; max-width: 560px }
.chips { display: flex; flex-wrap: wrap; gap: 5px }
.chip {
  display: inline-flex; align-items: center; gap: 5px;
  padding: 4px 9px; font-size: 11.5px; cursor: pointer;
  color: #8694b0; background: rgba(122, 162, 255, 0.07);
  border: 1px solid rgba(122, 162, 255, 0.16); border-radius: 999px;
  transition: color 0.15s, background 0.15s, border-color 0.15s;
}
.chip:hover { color: #cfdcf7; border-color: rgba(122, 162, 255, 0.34) }
.chip.on { color: #e8f0ff; background: rgba(122, 162, 255, 0.18); border-color: rgba(122, 162, 255, 0.42) }
.chip .sw { width: 6px; height: 6px; border-radius: 50%; background: var(--c, #8fa3c4); opacity: 0.9 }
.chip.on .sw { box-shadow: 0 0 8px var(--c, #8fa3c4) }
.acts { display: flex; gap: 5px }
.act {
  padding: 4px 11px; font-size: 11.5px; color: #8694b0; cursor: pointer;
  background: rgba(122, 162, 255, 0.07); border: 1px solid rgba(122, 162, 255, 0.16);
  border-radius: 8px;
}
.act:hover { color: #d8e4fb; border-color: rgba(122, 162, 255, 0.34) }
.act.on { color: #9fc0ff; background: rgba(122, 162, 255, 0.18) }

.ax-card { right: 16px; bottom: 16px; left: auto; top: auto; width: 322px; padding: 13px 15px 14px; animation: card-in 0.16s ease-out; z-index: 3 }
@keyframes card-in { from { transform: translateY(6px); opacity: 0.4 } }
.ax-card .x {
  position: absolute; top: 8px; right: 8px; width: 22px; height: 22px;
  display: grid; place-content: center; font-size: 15px; line-height: 1;
  color: #7d8aa6; background: transparent; border: 0; border-radius: 6px; cursor: pointer;
}
.ax-card .x:hover { color: #dbe6ff; background: rgba(122, 162, 255, 0.14) }
.ax-card .k { font-size: 10.5px; letter-spacing: 0.1em; color: #6d7b96; text-transform: uppercase }
.ax-card h3 { margin: 5px 0 8px; font-size: 14.5px; line-height: 1.42; font-weight: 620; color: #eaf1ff; padding-right: 18px }
.meta { display: flex; align-items: center; gap: 9px; font-size: 11.5px; color: #8b98b3 }
.ax-pill { padding: 1px 8px; border-radius: 999px; font-size: 11px }
.ax-pill.dim { color: #93a0ba; background: rgba(147, 160, 186, 0.14) }
.ax-pill.warn { color: #ffcb72; background: rgba(255, 196, 90, 0.14) }
.ax-pill.ok { color: #7ee6a4; background: rgba(104, 224, 147, 0.14) }
.ax-pill.bad { color: #ff9a91; background: rgba(255, 120, 110, 0.14) }
.ax-card .sum {
  margin: 9px 0 0; font-size: 12px; line-height: 1.6; color: #98a5c0;
  display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden;
}
.card-acts { margin-top: 11px; display: flex; gap: 7px }
.card-acts button {
  flex: 1; padding: 6px 10px; font-size: 12px; cursor: pointer; color: #b6c8e8;
  background: rgba(122, 162, 255, 0.1); border: 1px solid rgba(122, 162, 255, 0.24);
  border-radius: 8px;
}
.card-acts button:hover { background: rgba(122, 162, 255, 0.18); color: #e4edff }
.card-acts .primary { color: #0d1424; background: #8fb4ff; border-color: #8fb4ff; font-weight: 600 }
.card-acts .primary:hover { background: #a8c5ff; color: #0d1424 }

.hint {
  position: absolute; left: 50%; bottom: 17px; transform: translateX(-50%);
  z-index: 2; font-size: 11px; color: #4f5b74; pointer-events: none;
}
.veil {
  position: absolute; inset: 0; z-index: 4; display: grid; place-content: center;
  font-size: 13px; color: #8fa0c0; background: rgba(4, 6, 12, 0.55);
}
.veil.err { color: #ff9a9a }
</style>