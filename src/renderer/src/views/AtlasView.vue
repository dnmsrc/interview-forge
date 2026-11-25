<script setup lang="ts">
/**
 * 知识星海 · Vue 知识树
 * ----------------------------------------------------------------------------
 * 一棵树，而不是一盘点：主干是 Vue，八条主枝（模板/响应式/组件/组合式/生命周期/
 * 路由状态/工程化/底层原理），每条枝继续分叉到具体 API 和踩过的坑。
 *
 * 三条实现取舍：
 *   1. 位置由布局算，不由数据里的顺序拍脑袋。径向树：子节点在父方向的锥内分叉，
 *      步长随深度衰减，所以主干近、叶子在梢，同一根枝的节点天然挨在一起。
 *   2. 缩放跨三个数量级（dist 120 ~ 26000），没有任何硬上限。可见性按「节点在屏幕
 *      上还剩几个像素」连续淡入淡出，所以缩小是自然的总结，放大是自然的展开。
 *   3. 标签按层级给：缩到最远只留八条主枝名，越近逐层展开，叶子名最后出现。
 *      标签做矩形避让，宁可少画也不叠。
 */
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { parseKnowledge, type KEdge, type KNode } from '../atlas/vueMap'
import { VUE_MAP_SRC } from '../atlas/vueMap.data'
import { layoutTree, type Placed, type Vec3 } from '../atlas/layout'

/* ---------------------------------- 数据 ---------------------------------- */

const MAP = parseKnowledge(VUE_MAP_SRC)
const POS = layoutTree(MAP.nodes)
const BY_ID = new Map(MAP.nodes.map((n) => [n.id, n]))
const PARENT = new Map<string, KNode>()
for (const n of MAP.nodes) {
  if (n.parentId) {
    const p = BY_ID.get(n.parentId)
    if (p) PARENT.set(n.id, p)
  }
}

/** 主干 + 八条主枝的配色；根用近白色 */
const BRANCH_RGB: [number, number, number][] = [
  [110, 168, 255], [79, 214, 196], [169, 140, 255], [255, 159, 90],
  [255, 209, 102], [126, 231, 135], [247, 120, 186], [154, 167, 199]
]
const ROOT_RGB: [number, number, number] = [232, 238, 249]

const TAU = Math.PI * 2
const FOCAL = 1050
const DIST_MIN = 200
const DIST_MAX = 4600
const PITCH_LIMIT = 1.552

const cam = { yaw: 0.62, pitch: -0.34, dist: 2300, panX: 0, panY: 28 }
const goal = { ...cam }
let vYaw = 0
let vPitch = 0

/* ---------------------------------- 状态 ---------------------------------- */

const canvas = ref<HTMLCanvasElement | null>(null)
const hoverId = ref<string | null>(null)
const selectedId = ref<string | null>(null)
const showLabels = ref(true)
const hint = ref('')

let ctx: CanvasRenderingContext2D | null = null
let cssW = 800
let cssH = 600
let dpr = 1
let raf = 0

interface Screen { x: number; y: number; f: number; s: number }
const projected = new Map<string, Screen>()

const selected = computed<KNode | null>(() => (selectedId.value ? BY_ID.get(selectedId.value) ?? null : null))
const selectedPath = computed(() => {
  const out: string[] = []
  let cur = selected.value
  while (cur) {
    out.unshift(cur.name)
    cur = PARENT.get(cur.id) ?? null
  }
  return out
})
const selectedKids = computed(() => {
  const id = selectedId.value
  return id ? MAP.nodes.filter((n) => n.parentId === id).length : 0
})
const childNames = computed(() => {
  const id = selectedId.value
  if (!id) return []
  return MAP.nodes.filter((n) => n.parentId === id).slice(0, 9)
})

/** 八条主枝的名字，顺序与 BRANCH_RGB 一一对应 */
const BRANCH_NAMES = MAP.nodes.filter((n) => n.depth === 1).map((n) => n.name)
const branchName = (i: number) => BRANCH_NAMES[i] ?? ''

/** 把一个点拉到画面中心并凑近；双击和详情卡里的下级都走这里 */
function focusNode(id: string) {
  const placed = POS.get(id)
  if (!placed) return
  const at = project(placed.pos)
  if (!at) return
  const node = BY_ID.get(id)
  goal.panX -= (at.x - cssW / 2) / at.f
  goal.panY -= (at.y - cssH / 2) / at.f
  const depth = node?.depth ?? 2
  goal.dist = Math.max(DIST_MIN, 900 * Math.max(0.16, 0.5 - depth * 0.06))
  selectedId.value = id
}

/* -------------------------------- 投影与尺寸 ------------------------------- */

/** 世界坐标 → 屏幕；返回 null 表示在相机背后 */
function project(p: Vec3): Screen | null {
  const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw)
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch)
  const x1 = p.x * cy - p.z * sy
  const z1 = p.x * sy + p.z * cy
  const y1 = p.y * cp - z1 * sp
  const z2 = p.y * sp + z1 * cp
  const depth = cam.dist + z2
  if (depth < 14) return null
  const f = FOCAL / depth
  return {
    x: cssW / 2 + (cam.panX + x1) * f,
    y: cssH / 2 + (cam.panY + y1) * f,
    f,
    s: f
  }
}

const rgb = (c: [number, number, number], k = 1, a = 1) =>
  `rgba(${Math.round(c[0] * k)},${Math.round(c[1] * k)},${Math.round(c[2] * k)},${a})`

function colorOf(node: KNode, placed: Placed): [number, number, number] {
  if (placed.branch < 0) return ROOT_RGB
  return BRANCH_RGB[placed.branch % BRANCH_RGB.length]
}

/** 屏幕像素半径 → 可见度（连续，避免硬切换） */
const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/**
 * 标签允许的最大层级：缩得越远越只留概括（主枝名），凑近才逐层展开到叶子。
 * 用 dist 分段而不是屏幕尺寸，是为了缩小时「HTML/CSS/JS 那种分类」先出来。
 */
function labelDepth(): number {
  const d = cam.dist
  if (d > 2600) return 1
  if (d > 1700) return 2
  if (d > 1150) return 3
  if (d > 700) return 4
  return 5
}

/* ---------------------------------- 渲染 ---------------------------------- */

const boxes: { x1: number; y1: number; x2: number; y2: number }[] = []

function drawLabel(node: KNode, at: Screen, strength: number) {
  if (!ctx || !showLabels.value) return
  const g = ctx
  const placed = POS.get(node.id)
  if (!placed) return
  const label = node.name
  const isBranch = node.depth <= 1
  const size = isBranch ? (node.depth === 0 ? 15 : 13) : 11.5
  ctx.font = `${isBranch ? 600 : 400} ${size}px ui-sans-serif, "Segoe UI", system-ui, sans-serif`
  const w = ctx.measureText(label).width
  const padX = 5
  const h = size + 5
  // 先试右边，挤就换左边，还不行就放弃这条标签（宁缺勿叠）
  const candidates: { x: number; y: number }[] = [
    { x: at.x + placed.radius * at.f + 7, y: at.y - h / 2 },
    { x: at.x - placed.radius * at.f - 7 - w - padX * 2, y: at.y - h / 2 },
    { x: at.x - (w + padX * 2) / 2, y: at.y - placed.radius * at.f - h - 4 }
  ]
  for (const c of candidates) {
    const box = { x1: c.x - padX, y1: c.y, x2: c.x + w + padX, y2: c.y + h }
    // 贴边的半截标签比没有更碍事，直接不画
    if (box.x1 < 2 || box.y1 < 2 || box.x2 > cssW - 2 || box.y2 > cssH - 2) continue
    if (boxes.some((b) => !(box.x2 < b.x1 || box.x1 > b.x2 || box.y2 < b.y1 || box.y1 > b.y2))) continue
    boxes.push(box)
    const col = colorOf(node, placed)
    // 底板给所有标签都垫上，只是层级越深越淡：密一点的区域文字才不糊
    const plate = node.depth <= 1 ? 0.72 : node.depth === 2 ? 0.5 : 0.34
    g.globalAlpha = strength
    g.fillStyle = `rgba(7,11,22,${plate})`
    g.beginPath()
    g.roundRect(box.x1, box.y1, box.x2 - box.x1, box.y2 - box.y1, 4)
    g.fill()
    g.fillStyle = rgb(col, isBranch ? 1.06 : 0.86, isBranch ? 0.98 : 0.8)
    g.textBaseline = 'top'
    g.fillText(label, c.x, c.y + 2)
    g.globalAlpha = 1
    return
  }
}

function render() {
  if (!ctx) return
  const g = ctx

  // 背景：中心稍亮的深空
  const bg = g.createRadialGradient(cssW * 0.5, cssH * 0.46, 40, cssW * 0.5, cssH * 0.5, Math.max(cssW, cssH) * 0.78)
  bg.addColorStop(0, '#0b1020')
  bg.addColorStop(1, '#05070f')
  g.fillStyle = bg
  g.fillRect(0, 0, cssW, cssH)

  boxes.length = 0
  // 调试钩子：渲染完可以查这一帧的标签盒有没有互相压（开发期用，无副作用）
  ;(globalThis as unknown as Record<string, unknown>).__atlasBoxes = boxes
  ;(globalThis as unknown as Record<string, unknown>).__atlasPts = projected
  projected.clear()

  const maxLabelDepth = labelDepth()

  // 投影所有节点，算出可见度
  interface Item { node: KNode; at: Screen; vis: number; px: number; alpha: number }
  const items: Item[] = []
  for (const node of MAP.nodes) {
    const placed = POS.get(node.id)
    if (!placed) continue
    const at = project(placed.pos)
    if (!at) continue
    projected.set(node.id, at)
    const rawPx = placed.radius * at.f
    // 主枝是「概括层」：缩到最远也要在，所以给最小尺寸并强制可见；
    // 其余节点按真实像素连续淡出，缩远时自然退场。
    const isBranch = node.depth <= 1
    const px = Math.min(isBranch ? 13 : 11, Math.max(isBranch ? 3.2 : 0.7, rawPx))
    const vis = isBranch ? 1 : smooth(0.55, 1.9, rawPx)
    if (vis <= 0.01) continue
    items.push({ node, at, vis, px, alpha: Math.min(1, 0.42 + node.depth * -0.04 + vis * 0.6) })
  }

  // 结构线：父 → 子，先从根往外画，淡
  const visible = new Set(items.map((i) => i.node.id))
  g.lineWidth = 1
  for (const node of MAP.nodes) {
    if (!node.parentId) continue
    const a = POS.get(node.id)
    const b = POS.get(node.parentId)
    if (!a || !b) continue
    const pa = projected.get(node.id)
    const pb = projected.get(node.parentId)
    if (!pa || !pb || !visible.has(node.id)) continue
    const childVis = items.find((i) => i.node.id === node.id)?.vis ?? 0
    if (childVis < 0.12) continue
    const placed = POS.get(node.id)!
    const col = colorOf(node, placed)
    g.strokeStyle = rgb(col, 0.55, 0.1 + childVis * 0.16)
    g.beginPath()
    g.moveTo(pb.x, pb.y)
    g.lineTo(pa.x, pa.y)
    g.stroke()
  }

  // 语义线：曲线，只画两端都看得见的
  const EDGE_COLOR: Record<KEdge['type'], [number, number, number]> = {
    prereq: [126, 200, 255],
    extends: [150, 235, 190],
    contrast: [255, 176, 120],
    pitfall: [255, 120, 130],
    practice: [210, 210, 130],
    relate: [170, 170, 220]
  }
  for (const e of MAP.edges) {
    if (!visible.has(e.from) || !visible.has(e.to)) continue
    const a = POS.get(e.from)
    const b = POS.get(e.to)
    const pa = projected.get(e.from)
    const pb = projected.get(e.to)
    if (!a || !b || !pa || !pb) continue
    // 缩远时跨枝的长线会横穿整棵树，把结构糊掉；只留就近的关系
    if (cam.dist > 1500 && Math.hypot(pa.x - pb.x, pa.y - pb.y) > 300) continue
    const mx = (pa.x + pb.x) / 2
    const my = (pa.y + pb.y) / 2
    const dx = pb.x - pa.x
    const dy = pb.y - pa.y
    const len = Math.hypot(dx, dy) || 1
    // 控制点向法线外推，避免和结构线糊在一起
    const cx = mx - (dy / len) * len * 0.16
    const cy = my + (dx / len) * len * 0.16
    const col = EDGE_COLOR[e.type]
    g.strokeStyle = rgb(col, 1, e.type === 'pitfall' ? 0.3 : 0.17)
    g.lineWidth = e.type === 'pitfall' ? 1.25 : 1
    g.beginPath()
    g.moveTo(pa.x, pa.y)
    g.quadraticCurveTo(cx, cy, pb.x, pb.y)
    g.stroke()
  }

  // 节点：远的先画
  items.sort((x, y) => x.at.f - y.at.f)
  for (const it of items) {
    const { node, at, vis, px } = it
    const placed = POS.get(node.id)!
    const col = colorOf(node, placed)
    const hot = node.id === selectedId.value || node.id === hoverId.value
    if (hot) {
      g.beginPath()
      g.arc(at.x, at.y, px + 4.5, 0, TAU)
      g.strokeStyle = rgb(col, 1.15, 0.55)
      g.lineWidth = 1.2
      g.stroke()
    }
    // 光晕：主枝画成「星团核」，缩到最远也能看出这一块有多大；其余只有点够大才画
    const haloR = node.depth <= 1
      ? px * (4.4 + Math.log2(1 + node.size) * 0.8)
      : px * 2.6
    if (node.depth <= 1 || px > 1.6) {
      const halo = g.createRadialGradient(at.x, at.y, px * 0.4, at.x, at.y, haloR)
      halo.addColorStop(0, rgb(col, 1, 0.15 * vis))
      halo.addColorStop(1, rgb(col, 1, 0))
      g.fillStyle = halo
      g.beginPath()
      g.arc(at.x, at.y, haloR, 0, TAU)
      g.fill()
    }
    g.globalAlpha = it.alpha
    g.fillStyle = rgb(col, node.depth <= 1 ? 1.08 : 0.94)
    g.beginPath()
    g.arc(at.x, at.y, px, 0, TAU)
    g.fill()
    g.globalAlpha = 1
  }

  // 标签：层级优先（主枝先占位），同级里子树大的优先
  const labeled = items
    .filter((i) => i.node.depth <= maxLabelDepth && i.vis > 0.35)
    .sort((x, y) => (x.node.depth - y.node.depth) || (y.node.size - x.node.size))
  for (const it of labeled) drawLabel(it.node, it.at, Math.min(1, it.vis))
}

function frame() {
  // 阻尼：拖动直接写 goal，相机追上去，手感有惯性但不飘
  cam.yaw += (goal.yaw - cam.yaw) * 0.22
  cam.pitch += (goal.pitch - cam.pitch) * 0.22
  cam.dist += (goal.dist - cam.dist) * 0.2
  cam.panX += (goal.panX - cam.panX) * 0.22
  cam.panY += (goal.panY - cam.panY) * 0.22

  if (Math.abs(vYaw) > 1e-5 || Math.abs(vPitch) > 1e-5) {
    goal.yaw += vYaw
    goal.pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, goal.pitch + vPitch))
    vYaw *= 0.93
    vPitch *= 0.93
  }

  // 画崩一次不该让整页停摆：异常照记，下一帧继续
  try {
    render()
  } catch (e) {
    console.error('[atlas] render failed', e)
  }
  raf = requestAnimationFrame(frame)
}

/* ---------------------------------- 交互 ---------------------------------- */

interface DragState { x: number; y: number; yaw: number; pitch: number; panX: number; panY: number; mode: 'orbit' | 'pan' }
let drag: DragState | null = null
let moved = false
let lastT = 0
let downLocal = { x: 0, y: 0 }

function toLocal(e: PointerEvent | WheelEvent): { x: number; y: number } {
  const el = canvas.value
  if (!el) return { x: 0, y: 0 }
  const r = el.getBoundingClientRect()
  return { x: e.clientX - r.left, y: e.clientY - r.top }
}

function pick(x: number, y: number): string | null {
  let best: string | null = null
  let bestD = Infinity
  for (const [id, at] of projected) {
    const placed = POS.get(id)
    if (!placed) continue
    const d = Math.hypot(at.x - x, at.y - y)
    const hit = Math.max(7, placed.radius * at.f + 5)
    if (d < hit && d < bestD) {
      bestD = d
      best = id
    }
  }
  return best
}

function onPointerDown(e: PointerEvent) {
  if (e.button === 2 || e.shiftKey) {
    drag = { ...goal, x: e.clientX, y: e.clientY, mode: 'pan' }
  } else if (e.button === 0) {
    drag = { ...goal, x: e.clientX, y: e.clientY, mode: 'orbit' }
  }
  downLocal = toLocal(e)
  moved = false
  lastT = performance.now()
  vYaw = 0
  vPitch = 0
  canvas.value?.setPointerCapture(e.pointerId)
}

function onPointerMove(e: PointerEvent) {
  const p = toLocal(e)
  if (!drag) {
    hoverId.value = pick(p.x, p.y)
    hint.value = hoverId.value ? BY_ID.get(hoverId.value)?.desc || '' : ''
    return
  }
  const dx = e.clientX - drag.x
  const dy = e.clientY - drag.y
  if (Math.abs(dx) + Math.abs(dy) > 3) moved = true
  if (drag.mode === 'orbit') {
    goal.yaw = drag.yaw + dx * 0.006
    goal.pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, drag.pitch - dy * 0.006))
    const now = performance.now()
    const dt = Math.max(1, now - lastT)
    vYaw = (dx * 0.006) / dt * 3.2
    vPitch = (-dy * 0.006) / dt * 3.2
    lastT = now
  } else {
    const k = goal.dist / FOCAL
    goal.panX = drag.panX - dx * k
    goal.panY = drag.panY - dy * k
  }
}

function onPointerUp() {
  if (drag && !moved && drag.mode === 'orbit') {
    selectedId.value = pick(downLocal.x, downLocal.y)
    hoverId.value = null
  }
  drag = null
}

function onWheel(e: WheelEvent) {
  e.preventDefault()
  // 对数缩放：每格固定比例，越近放得越慢，缩到极远也不会一步跳飞
  const k = Math.exp(-e.deltaY * 0.0015)
  const next = Math.max(DIST_MIN, Math.min(DIST_MAX, goal.dist * k))
  if (next === goal.dist) return
  // 以光标为锚：光标底下那一点缩放前后保持不动，否则不管点哪都往画面中心漂
  const p = toLocal(e)
  const f0 = FOCAL / goal.dist
  const f1 = FOCAL / next
  const dPan = 1 / f1 - 1 / f0
  // 只跟 70%：完全跟光标会让内容在边缘滚动时被推出画布
  goal.panX += (p.x - cssW / 2) * dPan * 0.7
  goal.panY += (p.y - cssH / 2) * dPan * 0.7
  goal.dist = next
}

function onDblClick(e: MouseEvent) {
  const p = toLocal(e as PointerEvent)
  const id = pick(p.x, p.y)
  if (id) focusNode(id)
}

function reset() {
  goal.yaw = 0.62
  goal.pitch = -0.34
  goal.dist = 2300
  goal.panX = 0
  goal.panY = 28
  vYaw = 0
  vPitch = 0
  selectedId.value = null
  hoverId.value = null
}

/* ---------------------------------- 生命周期 ------------------------------ */

let observer: ResizeObserver | null = null

function resize() {
  const el = canvas.value
  if (!el) return
  dpr = Math.min(2, window.devicePixelRatio || 1)
  const rect = el.getBoundingClientRect()
  cssW = Math.max(320, Math.round(rect.width))
  cssH = Math.max(240, Math.round(rect.height))
  el.width = Math.round(cssW * dpr)
  el.height = Math.round(cssH * dpr)
  ctx = el.getContext('2d')
  if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
}

onMounted(() => {
  resize()
  observer = new ResizeObserver(() => {
    resize()
  })
  if (canvas.value?.parentElement) observer.observe(canvas.value.parentElement)
  raf = requestAnimationFrame(frame)
})

onBeforeUnmount(() => {
  cancelAnimationFrame(raf)
  observer?.disconnect()
})
</script>

<template>
  <div class="atlas">
    <div class="ax-stage">
      <canvas
        ref="canvas"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
        @pointerleave="hoverId = null"
        @wheel="onWheel"
        @dblclick="onDblClick"
        @contextmenu.prevent
      />
      <div v-if="hint" class="ax-hint">{{ hint }}</div>

      <div class="ax-tools">
        <button class="ax-btn" @click="reset">复位</button>
        <button class="ax-btn" :class="{ on: showLabels }" @click="showLabels = !showLabels">标签</button>
        <span class="ax-scale">{{ MAP.nodes.length }} 节点 · {{ MAP.edges.length }} 关系</span>
      </div>

      <div class="ax-legend">
        <span v-for="(rgbArr, i) in BRANCH_RGB" :key="i" class="ax-br">
          <i :style="{ background: `rgb(${rgbArr.join(',')})` }" />{{ branchName(i) }}
        </span>
      </div>

      <div v-if="selected" class="ax-card">
        <div class="ax-cd-head">
          <b>{{ selected.name }}</b>
          <span class="ax-cd-diff" :title="`难度 ${selected.diff}/5`">
            <i v-for="d in 5" :key="d" :class="{ lit: d <= selected.diff }" />
          </span>
        </div>
        <div class="ax-cd-path">{{ selectedPath.join(' / ') }}</div>
        <p v-if="selected.desc" class="ax-cd-desc">{{ selected.desc }}</p>
        <div class="ax-cd-meta">
          <span>{{ selectedKids }} 个下级</span>
          <span>{{ selected.size }} 个节点在此枝下</span>
        </div>
        <div v-if="childNames.length" class="ax-cd-kids">
          <a v-for="c in childNames" :key="c.id" @click="focusNode(c.id)">{{ c.name }}</a>
        </div>
        <button class="ax-cd-close" @click="selectedId = null">×</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.atlas {
  flex: 1; min-height: 0; display: flex; flex-direction: column;
  background: #05070f; overflow: hidden;
}
.ax-stage { position: relative; flex: 1; min-height: 0 }
.ax-stage canvas { width: 100%; height: 100%; display: block; cursor: grab; touch-action: none }
.ax-stage canvas:active { cursor: grabbing }

.ax-hint {
  position: absolute; left: 14px; bottom: 12px; max-width: 48%;
  font-size: 11.5px; line-height: 1.55; color: #9fb0cc;
  background: rgba(8, 12, 24, 0.74); border: 1px solid rgba(122, 162, 255, 0.14);
  padding: 6px 10px; border-radius: 8px; pointer-events: none;
}

.ax-tools {
  position: absolute; right: 12px; top: 10px; display: flex; align-items: center; gap: 6px;
  font-size: 11px; color: #8ea0bd;
}
.ax-btn {
  padding: 4px 10px; border-radius: 7px; cursor: pointer;
  background: rgba(16, 22, 38, 0.86); border: 1px solid rgba(122, 162, 255, 0.16);
  color: #c2cee4; font-size: 11px;
}
.ax-btn:hover { border-color: rgba(122, 162, 255, 0.36) }
.ax-btn.on { color: #dfe8f7; border-color: rgba(122, 162, 255, 0.42) }
.ax-scale { opacity: 0.55; margin-left: 4px }

.ax-legend {
  position: absolute; left: 14px; top: 12px; max-width: 40%;
  display: flex; flex-wrap: wrap; gap: 4px 10px;
  font-size: 10.5px; color: #93a3bf; pointer-events: none;
}
.ax-br { display: inline-flex; align-items: center; gap: 4px }
.ax-br i { width: 6px; height: 6px; border-radius: 50%; display: block }

.ax-card {
  position: absolute; right: 12px; top: 44px; width: 274px;
  background: rgba(11, 16, 30, 0.92); border: 1px solid rgba(122, 162, 255, 0.18);
  border-radius: 11px; padding: 11px 12px 10px; backdrop-filter: blur(8px);
}
.ax-cd-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px }
.ax-cd-head b { font-size: 13px; color: #e4ecfb; line-height: 1.35 }
.ax-cd-diff { display: inline-flex; gap: 2px; padding-top: 3px }
.ax-cd-diff i { width: 5px; height: 5px; border-radius: 50%; background: rgba(140, 160, 190, 0.28) }
.ax-cd-diff i.lit { background: #7fa8e0 }
.ax-cd-path {
  margin-top: 5px; font-size: 10.5px; color: #7f8da8; line-height: 1.5;
  word-break: break-all;
}
.ax-cd-desc { margin: 7px 0 0; font-size: 11.5px; line-height: 1.6; color: #b8c6dd }
.ax-cd-meta { display: flex; gap: 12px; margin-top: 8px; font-size: 10.5px; color: #7f8da8 }
.ax-cd-kids { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 8px }
.ax-cd-kids a {
  font-size: 10.5px; padding: 2px 7px; border-radius: 6px; cursor: pointer;
  color: #9db4d6; background: rgba(122, 162, 255, 0.1);
  border: 1px solid rgba(122, 162, 255, 0.14);
}
.ax-cd-kids a:hover { background: rgba(122, 162, 255, 0.2); color: #d5e2f7 }
.ax-cd-close {
  position: absolute; right: 7px; bottom: 6px; background: transparent; border: 0;
  color: #6d7b96; font-size: 15px; cursor: pointer; line-height: 1;
}
</style>