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
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { parseKnowledge, type KEdge, type KNode } from '../atlas/vueMap'
import { FE_MAP_SRC } from '../atlas/feMap.data'
import { layoutTree, type Placed, type Vec3 } from '../atlas/layout'
import { BANK_NODE_TO_TREE, BANK_TOPIC_TO_BRANCH, TREE_TO_BANK_NODE } from '../atlas/nodeMap'
import { buildStages } from '../atlas/learnPath'
import { FE_NOTES } from '../atlas/feNotes'
import { richDocOf } from '../atlas/docs'
import AtlasDocReader from '../components/AtlasDocReader.vue'
import { ipc } from '../lib/ipc'
import type { GraphNode } from '@shared/types'

/* ---------------------------------- 数据 ---------------------------------- */

const MAP = parseKnowledge(FE_MAP_SRC)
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
const DIST_MAX = 14000
const PITCH_LIMIT = 1.552

/** 整棵树的世界半径：初始相机要能一次装下，不能一进来就只看得到一角 */
const TREE_RADIUS = (() => {
  // 取 80 分位而不是最大值：少数离群节点会把半径拉大，导致整棵树缩成一小团
  const ds: number[] = []
  for (const p of POS.values()) ds.push(Math.hypot(p.pos.x, p.pos.y, p.pos.z))
  ds.sort((a, b) => a - b)
  return ds[Math.floor(ds.length * 0.8)] || 1
})()

const cam = { yaw: 0.62, pitch: -0.34, dist: 2600, panX: 0, panY: 28 }
const goal = { ...cam }
let vYaw = 0
let vPitch = 0

/* ---------------------------------- 状态 ---------------------------------- */

const canvas = ref<HTMLCanvasElement | null>(null)
const hoverId = ref<string | null>(null)
const selectedId = ref<string | null>(null)
const showLabels = ref(true)
const showEdges = ref(true)
const hint = ref('')

/* -------------------------------- 学习模式 -------------------------------- */

const router = useRouter()
/** all = 全览（默认看整棵树）；learn = 只显示已点亮的，做题一点点长出来 */
const mode = ref<'all' | 'learn'>('all')
/** 记住上次停在哪个模式：学习是连续的事，不该每次重进都掉回全览 */
const MODE_KEY = 'atlas.mode.v1'
try {
  if (localStorage.getItem(MODE_KEY) === 'learn') mode.value = 'learn'
} catch {
  /* 读不到就用默认值 */
}
watch(mode, (v) => {
  try {
    localStorage.setItem(MODE_KEY, v)
  } catch {
    /* ignore */
  }
})
/** 题库判定为已点亮的考点，启动时换算成树节点名 */
const litNames = ref<Set<string>>(new Set())
/** 题库里没有对应考点的节点：学习者自己确认学会，存本地叠加 */
const manualLit = ref<Set<string>>(new Set())
const litLoading = ref(true)
const LIT_KEY = 'atlas.manualLit.v1'

/* -------------------------------- 学习路线 -------------------------------- */

/**
 * 学习模式全暗时最大的问题是「不知道先点哪」。这里给一条有阶段的路线：
 * 阶段按「先跑出页面 → 懂响应式 → 路由 → 工程化 → 源码」排，阶段内父在子前、兄弟由易到难。
 * 它不是点亮规则（点亮仍由题库或手动标记决定），只是推荐顺序 + 一个明确的入口。
 */
const STAGES = buildStages(MAP.nodes)
const STAGE_KEY = 'atlas.skippedStages.v2'
const skippedStages = ref<Set<string>>(new Set())
try {
  const raw = localStorage.getItem(STAGE_KEY)
  if (raw) skippedStages.value = new Set<string>(JSON.parse(raw))
} catch {
  /* ignore */
}
watch(
  skippedStages,
  (v) => {
    try {
      localStorage.setItem(STAGE_KEY, JSON.stringify([...v]))
    } catch {
      /* ignore */
    }
  },
  { deep: true }
)
/** 当前阶段：第一个还有未点亮节点的、没被跳过的阶段 */
const currentStage = computed(() => {
  for (const st of STAGES) {
    if (skippedStages.value.has(st.id)) continue
    if (st.nodes.some((n) => !litIds.value.has(n.id))) return st
  }
  return STAGES[STAGES.length - 1]
})
const stageNo = computed(() => Math.max(1, STAGES.indexOf(currentStage.value) + 1))
const stageIds = computed(() => new Set(currentStage.value.nodes.map((n) => n.id)))
const stageDone = computed(() => currentStage.value.nodes.filter((n) => litIds.value.has(n.id)).length)
const stageTotal = computed(() => currentStage.value.nodes.length)
const stagePct = computed(() =>
  stageTotal.value ? Math.round((stageDone.value / stageTotal.value) * 100) : 0
)
/**
 * 推荐的下一个节点：阶段内第一个没点亮的。
 * 优先挑「当前可见」的——学习模式只画可见集，推荐一个看不见的节点等于没推荐。
 */
const nextNode = computed<KNode | null>(() => {
  const cand = currentStage.value.nodes.filter((n) => !litIds.value.has(n.id))
  if (!cand.length) return null
  const vis = learnVisible.value
  const visible = cand.filter((n) => !vis || vis.has(n.id))
  // 根和主枝是目录不是知识点：从枝下第一个具体节点起步，别让人从一句概括开始学
  const concrete = visible.filter((n) => n.depth >= 2)
  return concrete[0] ?? visible[0] ?? cand[0]
})

function startFromHere(): void {
  const n = nextNode.value
  if (!n) return
  mode.value = 'learn'
  focusNode(n.id)
}

function skipStage(): void {
  const s = new Set(skippedStages.value)
  s.add(currentStage.value.id)
  skippedStages.value = s
}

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

/* 点亮集合（树节点 id）：题库判定的 + 本地自己标的 */
const litIds = computed(() => {
  const out = new Set<string>()
  for (const name of litNames.value) {
    const n = MAP.byName.get(name)
    if (n) out.add(n.id)
  }
  for (const name of manualLit.value) {
    const n = MAP.byName.get(name)
    if (n) out.add(n.id)
  }
  return out
})

const litCount = computed(() => litIds.value.size)

/**
 * 学习模式可见集：已点亮 + 它们的祖先链（不然树断成孤岛，看不出自己在哪一枝）+
 * 前沿一层（父已亮、自己没亮，也就是「下一步能学的」）。
 * 一个都没点亮时退化成根 + 一级，给人一个起点，而不是空屏。
 */
const learnVisible = computed<Set<string> | null>(() => {
  if (mode.value !== 'learn') return null
  const keep = new Set<string>()
  for (const id of litIds.value) {
    keep.add(id)
    let cur = PARENT.get(id)
    while (cur) {
      keep.add(cur.id)
      cur = PARENT.get(cur.id)
    }
  }
  // 是否是「全新上手」（一个都没点亮）。必须在兜底填充之前判断：
  // 兜底会先塞进枝干，之后再用 keep.size 判断就永远是「已经点亮过了」。
  const freshStart = keep.size === 0
  if (freshStart) {
    // 一个都没点亮：给主干 + 主枝 + 主枝下第一层，让人有地方下手；
    // 只给主干和主枝的话是一棵不能展开的树，等于空屏
    for (const r of MAP.roots) keep.add(r.id)
    for (const n of MAP.nodes) if (n.depth <= 2) keep.add(n.id)
  }
  // 当前阶段的节点也画出来：左侧引导说「这一段该学」，画面就得能看到这一段。
  // 否则点亮的若是别的枝，当前阶段整枝不可见，推荐会退化成主干本身。
  // 注意这一句必须在空集判断之外：0 个点亮时阶段 1 的枝同样要可见。
  for (const id of stageIds.value) keep.add(id)
  // 选中节点的祖链与直接孩子，无条件可见。
  // 详情卡里的「下级」点过去必须落在真的、画得出来的节点上；不补这条，
  // 一个深度 3 的节点在「只画前两层」的集合里没有孩子，跳过去就是一片空白，
  // 连复位都跟着偏——空白处没有参照物。
  if (selectedId.value) {
    let cur: KNode | undefined = BY_ID.get(selectedId.value)
    while (cur) {
      keep.add(cur.id)
      cur = PARENT.get(cur.id)
    }
    for (const n of MAP.nodes) if (n.parentId === selectedId.value) keep.add(n.id)
  }
  // 前沿只展开一层：先取快照，避免边遍历边往同一个 Set 里加
  if (!freshStart) {
    for (const id of [...keep]) {
      for (const n of MAP.nodes) if (n.parentId === id) keep.add(n.id)
    }
  }
  return keep
})

/** 当前节点是否已点亮 */
const isLit = (id: string) => litIds.value.has(id)

/** 选中节点的正文；题库没有的节点返回空串 */
const selectedNote = computed(() => (selected.value ? FE_NOTES[selected.value.name] ?? '' : ''))
/**
 * 选中节点的富文档（带代码、图示、可运行示例）。没有的节点返回空串，
 * 此时详情卡继续走原来的纯文本正文——试点期只有少数节点有，不能假设都有。
 */
const selectedDoc = computed(() => (selected.value ? richDocOf(selected.value.name) : ''))
/** 阅读面板是否打开。切换节点时自动关掉，避免面板里的内容和选中的点对不上 */
const docOpen = ref(false)
watch(selectedId, () => {
  docOpen.value = false
})
/** 面板顶部的一行路径，让人知道自己读的是哪一枝 */
const docSubtitle = computed(() => selectedPath.value.join(' / '))
/**
 * 正文按空行分段，段内的 `xxx` 认成代码片段。
 * 为什么不直接 v-html：内容是自动生成的，走 v-html 等于把整页安全押在生成脚本上；
 * 拆成段 + 代码片后由 Vue 正常转义渲染，正文里写什么都不会变成标签。
 */
type NoteSeg = { code: boolean; text: string }
const NOTE_PARAS = computed<NoteSeg[][]>(() => {
  if (!selectedNote.value) return []
  return selectedNote.value
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) =>
      p
        .split(/(`[^`]+`)/g)
        .filter(Boolean)
        .map((s) =>
          s.length > 1 && s.startsWith('`') && s.endsWith('`')
            ? { code: true, text: s.slice(1, -1) }
            : { code: false, text: s }
        )
    )
})
/** 选中节点对应的题库考点（没有就不能「练这个考点」） */
const selectedBankId = computed(() => (selected.value ? TREE_TO_BANK_NODE[selected.value.name] ?? '' : ''))
/**
 * 实际能练的考点。概括层（根、主枝）自己没有题，此时往下找最近一个能定向练习的子孙——
 * 别让 query 空掉：练习页没 node 参数就随机抽全库题，抽到最难的，对刚点进来的人等于劝退。
 */
const practiceBank = computed(() => {
  if (selectedBankId.value) return selectedBankId.value
  const root = selected.value
  if (!root) return ''
  const queue = [root.id]
  const seen = new Set<string>()
  while (queue.length) {
    const id = queue.shift()!
    if (seen.has(id)) continue
    seen.add(id)
    const node = BY_ID.get(id)
    if (!node) continue
    const bid = TREE_TO_BANK_NODE[node.name]
    if (bid) return bid
    for (const c of MAP.nodes) if (c.parentId === id) queue.push(c.id)
  }
  return ''
})
/** 选中节点的点亮是不是题库判的（题库判的不能手动取消，否则会跟后端打架） */
const fromBank = computed(() => (selected.value ? litNames.value.has(selected.value.name) : false))

/** 选中节点的关系（先修 / 衍生 / 易混 / 陷阱），点一下就跳过去 */
const REL_LABEL: Record<KEdge['type'], string> = {
  prereq: '先修',
  extends: '衍生',
  contrast: '易混',
  pitfall: '陷阱',
  practice: '练习',
  relate: '相关'
}
const selectedRel = computed(() => {
  const id = selectedId.value
  if (!id) return []
  const out: { key: string; id: string; name: string; type: KEdge['type']; label: string; outbound: boolean }[] = []
  for (const e of MAP.edges) {
    if (e.from !== id && e.to !== id) continue
    const otherId = e.from === id ? e.to : e.from
    const other = BY_ID.get(otherId)
    if (!other) continue
    out.push({
      key: `${e.from}>${e.to}`,
      id: otherId,
      name: other.name,
      type: e.type,
      label: REL_LABEL[e.type],
      outbound: e.from === id
    })
  }
  return out.slice(0, 10)
})

function persistManual() {
  try {
    localStorage.setItem(LIT_KEY, JSON.stringify([...manualLit.value]))
  } catch {
    /* 隐私模式写不进去，不影响本次使用 */
  }
}

function toggleManual(name: string) {
  const s = new Set(manualLit.value)
  if (s.has(name)) s.delete(name)
  else s.add(name)
  manualLit.value = s
  persistManual()
}

/** 读题库点亮状态：只认 fe.vue.* 叶子考点，其余节点没有自己的题，lit 恒为 0 */
async function loadLit() {
  try {
    const rows = (await ipc.graph.tree('fe')) as GraphNode[]
    const s = new Set<string>()
    for (const r of rows) {
      const id = String(r.id ?? '')
      // 现在树覆盖整个前端：所有 fe.* 考点都要参与点亮，不只 Vue
      if (!id.startsWith('fe.') || !r.lit) continue
      const target = BANK_NODE_TO_TREE[id]
      if (target) s.add(target)
      else if (r.topic && BANK_TOPIC_TO_BRANCH[r.topic]) s.add(BANK_TOPIC_TO_BRANCH[r.topic])
    }
    litNames.value = s
  } catch (e) {
    console.warn('[atlas] 读取点亮状态失败', e)
  } finally {
    litLoading.value = false
  }
}

function practiceNode() {
  const bank = practiceBank.value
  router.push({ name: 'practice', query: bank ? { node: bank } : {} })
}

/** 八条主枝的名字，顺序与 BRANCH_RGB 一一对应 */
const BRANCH_NAMES = MAP.nodes.filter((n) => n.depth === 1).map((n) => n.name)
const branchName = (i: number) => BRANCH_NAMES[i] ?? ''

/** 把一个点拉到画面中心并凑近；双击和详情卡里的下级都走这里 */
function focusNode(id: string) {
  const placed = POS.get(id)
  if (!placed) return
  const at = project(placed.pos)
  if (!at) return
  // 取景距离按「这个节点和它的孩子铺开多大」算，而不是按深度写死。
  // 写死距离（曾经是 900 * (0.5 - depth*0.06)，深度 3 → 288）会把镜头推到
  // 父节点与孩子之间：孩子落在镜头后方，被投影裁掉，跳过去就只剩一个孤点，
  // 用户看到的「空白 / 怪异位置」就是这么来的。
  const kids = MAP.nodes.filter((n) => n.parentId === id)
  let spread = 0
  for (const k of kids) {
    const p = POS.get(k.id)
    if (!p) continue
    spread = Math.max(spread, Math.hypot(p.pos.x - placed.pos.x, p.pos.y - placed.pos.y, p.pos.z - placed.pos.z))
  }
  const half = Math.max(180, Math.min(cssW, cssH) * 0.34)
  const dist = kids.length
    // 有孩子：让最远的那个孩子落在画面 34% 半径内，再留 35% 余量
    ? spread * FOCAL / half * 1.35
    // 叶子：给一个固定的「看得清自己名字」的距离，不依赖深度
    : Math.max(520, placed.radius * FOCAL / 26)
  // 居中对齐要按相机空间算：屏幕位置 = 中心 + (pan + x1)·FOCAL/深度，
  // 想让它落在正中就得 pan = -x1，与 dist 无关。
  // 之前用「当前屏幕偏移 / 当前 f」反推 pan，再改 dist——缩放一变，同一个 pan
  // 对应的屏幕位置就变了，于是点会漂到画面偏下/偏侧，看起来像「复位到怪地方」。
  const cs = camSpace(placed.pos)
  goal.panX = -cs.x1
  goal.panY = -cs.y1
  goal.dist = Math.max(DIST_MIN, Math.min(DIST_MAX, dist))
  selectedId.value = id
}

/* -------------------------------- 投影与尺寸 ------------------------------- */

/** 世界坐标 → 相机空间（只旋转，不含平移与透视缩放） */
function camSpace(p: Vec3): { x1: number; y1: number; z2: number } {
  const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw)
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch)
  const x1 = p.x * cy - p.z * sy
  const z1 = p.x * sy + p.z * cy
  const y1 = p.y * cp - z1 * sp
  const z2 = p.y * sp + z1 * cp
  return { x1, y1, z2 }
}

/** 世界坐标 → 屏幕；返回 null 表示在相机背后 */
function project(p: Vec3): Screen | null {
  const { x1, y1, z2 } = camSpace(p)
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

/** 学习模式的起点标记：先占一个标签盒，后面的标签会自然避开它 */
function drawStartTag(at: Screen, px: number): void {
  if (!ctx) return
  const g = ctx
  const label = '从这里开始'
  g.font = '600 10.5px ui-sans-serif, "Segoe UI", system-ui, sans-serif'
  const w = g.measureText(label).width
  const padX = 6
  const h = 17
  const x = at.x - (w + padX * 2) / 2
  const y = at.y + px + 8
  if (y + h > cssH - 2 || x < 2 || x + w + padX * 2 > cssW - 2) return
  const box = { x1: x, y1: y, x2: x + w + padX * 2, y2: y + h }
  boxes.push(box)
  g.fillStyle = 'rgba(9, 14, 28, 0.92)'
  g.strokeStyle = 'rgba(127, 214, 255, 0.62)'
  g.lineWidth = 1
  g.beginPath()
  g.roundRect(box.x1, box.y1, box.x2 - box.x1, h, 5)
  g.fill()
  g.stroke()
  g.fillStyle = '#a8ddff'
  g.textBaseline = 'middle'
  g.fillText(label, box.x1 + padX, box.y1 + h / 2 + 0.5)
  g.textBaseline = 'top'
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
  // 相机状态调试钩子：QA 要断言缩放方向，靠投影均值反推不可靠（朝向一变就失真）
  ;(globalThis as unknown as Record<string, unknown>).__atlasCam = cam
  ;(globalThis as unknown as Record<string, unknown>).__atlasGoal = goal
  ;(globalThis as unknown as Record<string, unknown>).__atlasStep = stepCamera
  ;(globalThis as unknown as Record<string, unknown>).__atlasDrag = () => !!drag
  // 节点与关系给 QA 按数据定位用（不必靠猜屏幕坐标）
  ;(globalThis as unknown as Record<string, unknown>).__atlasNodes = MAP.nodes
  ;(globalThis as unknown as Record<string, unknown>).__atlasEdges = MAP.edges
  ;(globalThis as unknown as Record<string, unknown>).__atlasFocus = focusNode
  ;(globalThis as unknown as Record<string, unknown>).__atlasRender = render
  projected.clear()

  const maxLabelDepth = labelDepth()

  // 投影所有节点，算出可见度
  interface Item { node: KNode; at: Screen; vis: number; px: number; alpha: number; dim: number }
  const items: Item[] = []
  const visSet = learnVisible.value
  for (const node of MAP.nodes) {
    if (visSet && !visSet.has(node.id)) continue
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
    // 学习模式里没点亮的就是「下一步能学的」前沿，压暗，跟已点亮的一眼分开；
    // 当前阶段内的点再亮一档，让「这段该学什么」在画面里也有层次，而不只是靠左侧说明
    const dim = visSet
      ? litIds.value.has(node.id)
        ? 1
        : stageIds.value.has(node.id)
          ? 0.52
          : 0.3
      : 1
    items.push({ node, at, vis, px, dim, alpha: Math.min(1, 0.42 + node.depth * -0.04 + vis * 0.6) * dim })
  }

  // 结构线：父 → 子，先从根往外画，淡
  const visible = new Set(items.map((i) => i.node.id))
  g.lineWidth = 1
  if (showEdges.value) {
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
  if (showEdges.value) {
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
    // 学习模式：已点亮节点加一圈亮边，和「能学的」暗点区分开
    if (visSet && litIds.value.has(node.id)) {
      g.beginPath()
      g.arc(at.x, at.y, px + 2.2, 0, TAU)
      g.strokeStyle = rgb(col, 1.35, 0.5)
      g.lineWidth = 1
      g.stroke()
    }
    g.globalAlpha = 1
  }

  // 学习模式：给「下一步」画一颗唯一的呼吸光环 + 一句「从这里开始」。
  // 只推荐一个——同时点亮十个候选，等于又回到「不知道点哪」。
  const start = visSet && nextNode.value
    ? items.find((i) => i.node.id === nextNode.value!.id)
    : null
  if (start) {
    const t = (performance.now() % 2600) / 2600
    g.beginPath()
    g.arc(start.at.x, start.at.y, start.px + 3.5 + t * 8, 0, TAU)
    g.strokeStyle = `rgba(140, 205, 255, ${0.5 * (1 - t)})`
    g.lineWidth = 1.3
    g.stroke()
    drawStartTag(start.at, start.px)
  }

  // 标签：层级优先（主枝先占位），同级里子树大的优先
  const labeled = items
    .filter((i) => i.node.depth <= maxLabelDepth && i.vis > 0.35)
    .sort((x, y) => (x.node.depth - y.node.depth) || (y.node.size - x.node.size))
  for (const it of labeled) drawLabel(it.node, it.at, Math.min(1, it.vis * it.dim))
}

/**
 * 相机步进：一帧的阻尼 + 惯性。
 * 单独抽出来有两个原因：一是 frame 只剩「步进 + 渲染 + 排下一帧」，
 * 二是隐藏窗口里 rAF 会被节流，QA 必须能手推 N 帧才能测出真实手感。
 */
function stepCamera() {
  // 拖拽中把跟随系数调大（贴身跟手），松手回落到较软的系数（惯性收得自然）。
  const follow = drag ? 0.46 : 0.22
  cam.yaw += (goal.yaw - cam.yaw) * follow
  cam.pitch += (goal.pitch - cam.pitch) * follow
  cam.dist += (goal.dist - cam.dist) * (drag ? 0.4 : 0.2)
  cam.panX += (goal.panX - cam.panX) * follow
  cam.panY += (goal.panY - cam.panY) * follow

  // 惯性只在不拖拽时积分。拖拽期间 goal 由 pointermove 绝对写入，
  // 这里再推同一个值就会互相覆盖：指针停住相机自己飘，再动一下又被拉回，
  // 手感就是「拖的时候内容抽搐」。
  if (!drag && (Math.abs(vYaw) > 1e-5 || Math.abs(vPitch) > 1e-5)) {
    goal.yaw += vYaw
    goal.pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, goal.pitch + vPitch))
    vYaw *= 0.93
    vPitch *= 0.93
  }
}

function frame() {
  stepCamera()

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
    // 平移要像「用手抓画布」：鼠标往右拖，画面跟着往右走。
    // 投影是 x = 中心 + panX·f，所以 panX 必须与鼠标同向累加；
    // 反着写会得到「拖左看右」的相对运动，方向感整个颠倒。
    const k = goal.dist / FOCAL
    goal.panX = drag.panX + dx * k
    goal.panY = drag.panY + dy * k
  }
}

function onPointerUp() {
  if (drag && !moved && drag.mode === 'orbit') {
    selectedId.value = pick(downLocal.x, downLocal.y)
    hoverId.value = null
  }
  // 只是点一下不该带出惯性：手没动，松手后画面却继续转，会被当成抽搐
  if (!moved) {
    vYaw = 0
    vPitch = 0
  }
  drag = null
}

function onWheel(e: WheelEvent) {
  e.preventDefault()
  // 对数缩放：每格固定比例，越近放得越慢，缩到极远也不会一步跳飞。
  // 方向按滚轮直觉：向下滚 = 拉远（看全局），向上滚 = 推近（看细节）。
  const k = Math.exp(e.deltaY * 0.0015)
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

/** 让整棵树落在画面里：半径 × FOCAL / 半个短边，再留一点边距 */
function fitDist(): number {
  const half = Math.min(cssW, cssH) * 0.34
  return Math.max(1400, Math.min(DIST_MAX, (TREE_RADIUS * FOCAL) / Math.max(160, half)))
}

function reset() {
  goal.yaw = 0.62
  goal.pitch = -0.34
  goal.dist = fitDist()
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
  // 首次进入直接给「装得下整棵树」的距离，之后跟随用户自己的缩放
  {
    const d = fitDist()
    cam.dist = d
    goal.dist = d
  }
  observer = new ResizeObserver(() => {
    resize()
  })
  if (canvas.value?.parentElement) observer.observe(canvas.value.parentElement)
  raf = requestAnimationFrame(frame)

  // 本地手动标记：坏数据不该让整页起不来，解析失败就当没有
  try {
    const raw = localStorage.getItem(LIT_KEY)
    if (raw) manualLit.value = new Set<string>(JSON.parse(raw))
  } catch {
    /* ignore */
  }
  loadLit()

  // 调试钩子：QA 要断言「推荐了哪个节点」「当前第几阶段」，靠读画面文字不可靠
  const hook = globalThis as unknown as Record<string, unknown>
  hook.__atlasGuide = () => ({
    stage: currentStage.value.id,
    stageName: currentStage.value.name,
    next: nextNode.value?.id ?? null,
    nextName: nextNode.value?.name ?? null,
    done: stageDone.value,
    total: stageTotal.value
  })
  hook.__atlasSel = () => selectedId.value
  // 隐藏窗口里 rAF 被节流，帧率测不出来；直接调一次 render 量真实开销
  hook.__atlasRenderCost = () => {
    const t0 = performance.now()
    render()
    return Math.round((performance.now() - t0) * 100) / 100
  }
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

      <div v-if="mode === 'learn'" class="ax-guide">
        <div class="ax-gd-head">
          <b>第 {{ stageNo }} 阶段 · {{ currentStage.name }}</b>
          <span class="ax-gd-count">{{ stageDone }} / {{ stageTotal }}</span>
        </div>
        <div class="ax-gd-hint">{{ currentStage.hint }}</div>
        <div class="ax-gd-bar"><i :style="{ width: stagePct + '%' }" /></div>
        <div class="ax-gd-next">
          <template v-if="nextNode">下一步：<b>{{ nextNode.name }}</b></template>
          <template v-else>这一阶段都点过了，跳过它继续</template>
        </div>
        <div class="ax-gd-row">
          <button class="ax-gd-go" :disabled="!nextNode" @click="startFromHere">从这里开始</button>
          <button class="ax-gd-skip" @click="skipStage">{{ nextNode ? '跳过本阶段' : '下一阶段' }}</button>
        </div>
        <div class="ax-gd-foot">点亮靠做题判对，题库没覆盖的可以手动「标记已学」；这里只是建议顺序。</div>
      </div>

      <div class="ax-tools">
        <div class="ax-seg">
          <button :class="{ on: mode === 'all' }" @click="mode = 'all'">全览</button>
          <button :class="{ on: mode === 'learn' }" @click="mode = 'learn'">学习</button>
        </div>
        <button class="ax-btn" @click="reset">复位</button>
        <button class="ax-btn" :class="{ on: showLabels }" @click="showLabels = !showLabels">标签</button>
        <button class="ax-btn" :class="{ on: showEdges }" @click="showEdges = !showEdges">连线</button>
        <span v-if="mode === 'learn'" class="ax-scale">已点亮 {{ litCount }} / {{ MAP.nodes.length }}</span>
        <span v-else class="ax-scale">{{ MAP.nodes.length }} 节点 · {{ MAP.edges.length }} 关系</span>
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
        <div class="ax-cd-lit">
          <i class="ax-dot" :class="{ on: isLit(selected.id) }" />
          <span>{{ fromBank ? '题库判定已点亮' : isLit(selected.id) ? '已点亮（自己标记）' : '未点亮' }}</span>
          <button v-if="!fromBank" class="ax-cd-mini" @click="toggleManual(selected.name)">
            {{ manualLit.has(selected.name) ? '取消标记' : '标记已学' }}
          </button>
        </div>
        <p v-if="selected.desc" class="ax-cd-desc">{{ selected.desc }}</p>
        <div v-if="selectedNote" class="ax-cd-note">
          <p v-for="(para, i) in NOTE_PARAS" :key="i">
            <template v-for="(seg, j) in para" :key="j">
              <code v-if="seg.code">{{ seg.text }}</code>
              <template v-else>{{ seg.text }}</template>
            </template>
          </p>
        </div>
        <div v-else class="ax-cd-note ax-cd-note--empty">这一条还没有正文：先看上面的说明，或者直接去练这一支。</div>
        <div class="ax-cd-meta">
          <span>{{ selectedKids }} 个下级</span>
          <span>{{ selected.size }} 个节点在此枝下</span>
        </div>
        <div v-if="selectedRel.length" class="ax-cd-rel">
          <a
            v-for="r in selectedRel"
            :key="r.key"
            class="ax-rel"
            :class="[`is-${r.type}`, { inbound: !r.outbound }]"
            :title="r.outbound ? `本节点 → ${r.name}` : `${r.name} → 本节点`"
            @click="focusNode(r.id)"
          >
            <i>{{ r.label }}</i>{{ r.name }}
          </a>
        </div>
        <div class="ax-cd-actions">
          <button v-if="selectedDoc" class="ax-cd-doc" @click="docOpen = true">打开讲解</button>
          <button class="ax-cd-practice" @click="practiceNode">
            {{ selectedBankId ? '练这个考点' : practiceBank ? '练这一支的题目' : '去练习' }}
          </button>
        </div>
        <div v-if="childNames.length" class="ax-cd-kids">
          <a v-for="c in childNames" :key="c.id" @click="focusNode(c.id)">{{ c.name }}</a>
        </div>
        <button class="ax-cd-close" @click="selectedId = null">×</button>
      </div>

      <!-- 富文档面板：比详情卡宽得多，正文按可读行宽排版；面板内还可再全屏 -->
      <div v-if="docOpen && selectedDoc" class="ax-doc-wrap" @click.self="docOpen = false">
        <div class="ax-doc-panel">
          <AtlasDocReader
            :title="selected?.name || ''"
            :subtitle="docSubtitle"
            :markdown="selectedDoc"
          />
        </div>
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

.ax-guide {
  position: absolute; left: 14px; top: 52px; width: 292px;
  background: rgba(11, 16, 30, 0.92); border: 1px solid rgba(122, 162, 255, 0.18);
  border-radius: 11px; padding: 10px 12px 9px; backdrop-filter: blur(8px);
  font-size: 11px; color: #9fb0cc; line-height: 1.5;
}
.ax-gd-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px }
.ax-gd-head b { font-size: 11.5px; color: #d8e4f8; font-weight: 600 }
.ax-gd-count { font-size: 10px; color: #7fd6ff; font-variant-numeric: tabular-nums }
.ax-gd-hint { margin-top: 5px; color: #8fa1bd; font-size: 10.5px; line-height: 1.55 }
.ax-gd-bar {
  margin-top: 7px; height: 3px; border-radius: 2px;
  background: rgba(122, 162, 255, 0.12); overflow: hidden;
}
.ax-gd-bar i {
  display: block; height: 100%; border-radius: 2px;
  background: linear-gradient(90deg, #6ea8ff, #7fd6ff); transition: width 0.25s;
}
.ax-gd-next { margin-top: 7px; color: #b6c6de }
.ax-gd-next b { color: #e6eeff; font-weight: 600 }
.ax-gd-row { display: flex; gap: 6px; margin-top: 9px; align-items: center }
.ax-gd-go {
  padding: 5px 12px; border-radius: 7px; cursor: pointer; font-size: 11px; font-weight: 600;
  color: #0b1020; background: #8fb8f5; border: 0;
}
.ax-gd-go:hover:not(:disabled) { background: #a6c9fb }
.ax-gd-go:disabled { opacity: 0.45; cursor: default }
.ax-gd-skip {
  padding: 5px 10px; border-radius: 7px; cursor: pointer; font-size: 10.5px;
  background: rgba(122, 162, 255, 0.1); border: 1px solid rgba(122, 162, 255, 0.18); color: #a9bcd9;
}
.ax-gd-skip:hover { background: rgba(122, 162, 255, 0.2); color: #d5e2f7 }
.ax-gd-foot { margin-top: 8px; font-size: 9.5px; color: #6f8098; line-height: 1.5 }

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

.ax-seg {
  display: inline-flex; border-radius: 7px; overflow: hidden;
  border: 1px solid rgba(122, 162, 255, 0.16);
}
.ax-seg button {
  padding: 4px 10px; background: rgba(16, 22, 38, 0.86); border: 0;
  color: #9fb0cc; font-size: 11px; cursor: pointer;
}
.ax-seg button.on { background: rgba(122, 162, 255, 0.24); color: #e2ecfb }

.ax-cd-lit {
  display: flex; align-items: center; gap: 5px; margin-top: 6px;
  font-size: 10.5px; color: #8fa0bd;
}
.ax-dot { width: 6px; height: 6px; border-radius: 50%; background: rgba(140, 160, 190, 0.3); display: block }
.ax-dot.on { background: #7fd6ff; box-shadow: 0 0 6px rgba(127, 214, 255, 0.7) }
.ax-cd-mini {
  margin-left: auto; font-size: 10px; padding: 1px 7px; border-radius: 5px; cursor: pointer;
  background: rgba(122, 162, 255, 0.1); border: 1px solid rgba(122, 162, 255, 0.18); color: #a9bcd9;
}
.ax-cd-mini:hover { background: rgba(122, 162, 255, 0.2); color: #d5e2f7 }
.ax-cd-note {
  margin-top: 8px; font-size: 11.5px; line-height: 1.68; color: #c3d0e4;
  max-height: 34vh; overflow-y: auto; padding-right: 2px;
}
.ax-cd-note p + p { margin-top: 7px }
.ax-cd-note code {
  font-family: ui-monospace, 'Cascadia Code', Consolas, monospace;
  font-size: 10.5px; padding: 1px 4px; border-radius: 4px;
  background: rgba(122, 162, 255, 0.13); color: #bcd8ff;
  /* 新正文里的示例常常是整行模板（<component :is='x'>），nowrap 会横向溢出卡片 */
  white-space: normal; overflow-wrap: anywhere;
}
.ax-cd-note--empty { color: #7d8ba6 }
.ax-cd-actions { display: flex; gap: 6px; margin-top: 9px }
.ax-cd-doc {
  flex: 0 0 auto; padding: 5px 12px; border-radius: 7px; cursor: pointer;
  border: 1px solid rgba(122, 162, 255, 0.4); background: rgba(122, 162, 255, 0.16);
  color: #cfe0ff; font-size: 11.5px;
}
.ax-cd-doc:hover { background: rgba(122, 162, 255, 0.28); color: #eaf2ff }
/* 面板：不用真全屏，遮罩 + 居中大卡片；点遮罩关闭，宽度按可读行宽给 */
.ax-doc-wrap {
  position: absolute; inset: 0; z-index: 40;
  display: flex; align-items: center; justify-content: center;
  padding: 26px; background: rgba(3, 5, 11, 0.72); backdrop-filter: blur(3px);
}
.ax-doc-panel {
  display: flex; flex-direction: column; min-height: 0;
  width: min(920px, 100%); height: 100%;
  border: 1px solid rgba(122, 162, 255, 0.22); border-radius: 12px;
  background: #070b16; box-shadow: 0 22px 60px rgba(0, 0, 0, 0.6);
  overflow: hidden;
}
.ax-cd-practice {
  padding: 5px 11px; border-radius: 7px; cursor: pointer; font-size: 11px;
  color: #0b1020; background: #8fb8f5; border: 0; font-weight: 600;
}
.ax-cd-practice:hover { background: #a6c9fb }

.ax-legend {
  position: absolute; left: 14px; top: 12px; max-width: 40%;
  display: flex; flex-wrap: wrap; gap: 4px 10px;
  font-size: 10.5px; color: #93a3bf; pointer-events: none;
}
.ax-br { display: inline-flex; align-items: center; gap: 4px }
.ax-br i { width: 6px; height: 6px; border-radius: 50%; display: block }

.ax-card {
  position: absolute; right: 12px; top: 44px; width: 336px;
  max-height: calc(100% - 58px); overflow-y: auto;
  background: rgba(11, 16, 30, 0.94); border: 1px solid rgba(122, 162, 255, 0.18);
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

.ax-cd-rel { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 9px }
.ax-rel {
  display: inline-flex; align-items: center; gap: 4px;
  font-size: 10px; padding: 2px 7px 2px 5px; border-radius: 6px; cursor: pointer;
  color: #a9bcd9; background: rgba(122, 162, 255, 0.08);
  border: 1px solid rgba(122, 162, 255, 0.14);
}
.ax-rel i { font-style: normal; color: #7d90ae; font-size: 9.5px }
.ax-rel.is-prereq { border-color: rgba(126, 200, 255, 0.3) }
.ax-rel.is-contrast { border-color: rgba(255, 176, 120, 0.3) }
.ax-rel.is-pitfall { border-color: rgba(255, 120, 130, 0.32) }
.ax-rel.inbound::before { content: '←'; color: #66799a }
.ax-rel:hover { background: rgba(122, 162, 255, 0.2); color: #dbe6f8 }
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