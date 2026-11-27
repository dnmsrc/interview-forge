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
import { useRoute, useRouter } from 'vue-router'
import { parseKnowledge, type KEdge, type KNode } from '../atlas/vueMap'
import { buildStarMap } from '../atlas/starMap'
import { layoutTree, type Placed, type Vec3 } from '../atlas/layout'
import { BANK_NODE_TO_TREE, BANK_TOPIC_TO_BRANCH, TREE_TO_BANK_NODE_STRICT } from '../atlas/nodeMap'
import { buildStages } from '../atlas/learnPath'
import { axTone, mixRgb, type AxTone } from '../atlas/palette'
import { MEM_SEVERITY, daysUntil, dueText, memoryState, type MemState } from '../atlas/memory'
import { isDark } from '../lib/theme'
import { FE_NOTES } from '../atlas/feNotes'
import { richDocOf } from '../atlas/docs'
import AtlasDocReader from '../components/AtlasDocReader.vue'
import AtlasAskPanel from '../components/AtlasAskPanel.vue'
import { ipc } from '../lib/ipc'
import type { GraphNode } from '@shared/types'

/* ---------------------------------- 数据 ---------------------------------- */

/**
 * 星海 = 多片星云（前端 + 后端 + 公共基础 + AI Agent + 工程难题）。
 * 每域各自 parse + layout，再整体平移；见 atlas/starMap.ts。
 */
const STAR = buildStarMap()
const MAP = STAR
const POS = STAR.pos
const DOMAINS = STAR.domains
const DOMAIN_OF = STAR.domainOf

/** 每个域的标识色：标签条上的圆点与「当前所在星云」的高亮都用它 */
const DOMAIN_RGB: [number, number, number][] = [
  [110, 168, 255], // 前端
  [255, 159, 90],  // 后端
  [79, 214, 196],  // 公共基础
  [169, 140, 255], // AI Agent
  [255, 209, 102]  // 工程难题
]
const domainRgb = (key: string): [number, number, number] => {
  const d = DOMAINS.find((x) => x.key === key)
  return DOMAIN_RGB[d ? d.tone : 0] ?? DOMAIN_RGB[0]
}

/** 当前所在的星云：标签条据此高亮，点节点或飞域时都会更新 */
const activeDomain = ref('fe')
const activeDomainMeta = computed(() => DOMAINS.find((x) => x.key === activeDomain.value) ?? DOMAINS[0])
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
const DIST_MAX = 26000
const PITCH_LIMIT = 1.552

/** 左键轨道灵敏度（弧度/像素）。0.006 在高精度鼠标上跟不住手，略降一档更稳 */
const ORBIT_PER_PX = 0.0052
/** 按下位置附近多大范围内找「这一片内容的中心」（CSS 像素） */
const PIVOT_RADIUS = 240
/** 小于这个位移不算拖拽：鼠标微抖不该把「点击选中」变成「拖了一下」 */
const DRAG_DEAD = 4
/** 松手惯性上限（弧度/帧，60fps 约 120°/s）。不夹紧时一次快速甩动会转好几圈 */
const V_MAX = 0.035

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v))

/** 整片星海的世界半径：初始相机要能一次装下，不能一进来就只看得到一角 */
const STAR_RADIUS = (() => {
  // 取 92 分位而不是最大值：少数离群节点会把半径拉大，导致整片星系缩成一个小点
  const ds: number[] = []
  for (const p of POS.values()) ds.push(Math.hypot(p.pos.x, p.pos.y, p.pos.z))
  ds.sort((a, b) => a - b)
  return ds[Math.floor(ds.length * 0.92)] || 1
})()

const cam = { yaw: 0.62, pitch: -0.34, dist: 2600, panX: 0, panY: 28 }
const goal = { ...cam }
let vYaw = 0
let vPitch = 0

/**
 * 旋转轴心（世界坐标）。
 * 以前没有这个概念，所有旋转都绕世界原点——也就是树心，一个看不见的固定点。
 * 于是不管你在看哪一片，拖动都是在绕画面中间那个点转：想转个角度看清角落里的节点，
 * 它反而被甩到屏幕外，手感像「转的不是我看的东西」。
 * 现在由按下的位置决定：按在节点上就绕那颗星转，按在空白就绕光标附近这批内容的
 * 加权重心转。换轴心时补 pan/dist（见 setPivot），屏幕上不会跳。
 */
let pivot: Vec3 = { x: 0, y: 0, z: 0 }
/** 轴心名字，空串表示「这一片内容的重心」，给提示文案用 */
let pivotName = ''
/** 轴心指示圈透明度：拖动时淡入，松手后淡出 */
let pivotGlow = 0

/* ---------------------------------- 状态 ---------------------------------- */

const canvas = ref<HTMLCanvasElement | null>(null)
const hoverId = ref<string | null>(null)
const selectedId = ref<string | null>(null)
const showLabels = ref(true)
const showEdges = ref(true)
const hint = ref('')
/** 拖动中显示的「本次绕谁转」，只在按下到松手之间出现 */
const pivotTip = ref('')

/* -------------------------------- 学习模式 -------------------------------- */

const router = useRouter()
const route = useRoute()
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

/**
 * 专注：只留「已经学过的 + 眼下正在学的」，把同阶段里还没轮到的收掉。
 * 为什么不直接改默认：整段可见是「有全局感」的代价，阶段一大就是几百个暗点，
 * 真正要动手的那一个混在里面找不到。这是取舍，让用户自己选，别替他决定。
 */
const solo = ref(false)
const SOLO_KEY = 'atlas.solo.v1'
try {
  solo.value = localStorage.getItem(SOLO_KEY) === '1'
} catch {
  /* ignore */
}
watch(solo, (v) => {
  try {
    localStorage.setItem(SOLO_KEY, v ? '1' : '0')
  } catch {
    /* ignore */
  }
})

/** 节点名 → 记忆状态。数据来自 graph.tree 带回的 FSRS 聚合字段，不是本地猜的 */
const memByNode = ref<Map<string, MemState>>(new Map())
const memOf = (name: string): MemState | null => memByNode.value.get(name) ?? null

/** 当前主题的画布配色（跟随 html[data-theme]，与窗口一致） */
const tone = computed<AxTone>(() => axTone(isDark.value))

/** 稳定的字符串哈希 → 0..1，用于给节点的呼吸/脉冲错开相位（否则整屏同步闪） */
function idHash(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0) / 4294967296
}

/* -------------------------------- 学习路线 -------------------------------- */

/**
 * 学习模式全暗时最大的问题是「不知道先点哪」。这里给一条有阶段的路线：
 * 阶段按「先跑出页面 → 懂响应式 → 路由 → 工程化 → 源码」排，阶段内父在子前、兄弟由易到难。
 * 它不是点亮规则（点亮仍由题库或手动标记决定），只是推荐顺序 + 一个明确的入口。
 */
const STAGES = buildStages(
  // 学习路线是给前端那条线写的（阶段名、主干名都写死在前端树上）。
  // 把其它域一起喂进去，1200 多个后端/基础节点会全部掉进「进阶补全」，
  // 阶段进度被稀释成「永远学不完」，而它们本来也不该按前端的顺序学。
  MAP.nodes.filter((n) => DOMAIN_OF.get(n.id) === 'fe')
)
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
 * 当前阶段里第一个还没点亮的「具体」节点。
 * 刻意不按可见集过滤：专注模式要画的正是它，先按可见集过滤就永远取不到自己。
 */
const nextRaw = computed<KNode | null>(() => {
  const cand = currentStage.value.nodes.filter((n) => !litIds.value.has(n.id))
  if (!cand.length) return null
  // 根和主枝是目录不是知识点：从枝下第一个具体节点起步，别让人从一句概括开始学
  const concrete = cand.filter((n) => n.depth >= 2)
  return concrete[0] ?? cand[0] ?? null
})

/**
 * 推荐的下一个节点：预设在学的那一个。
 * 全览式学习模式下优先挑「当前可见」的——只画可见集时，推荐一个看不见的节点等于没推荐。
 */
const nextNode = computed<KNode | null>(() => {
  const raw = nextRaw.value
  if (!raw || solo.value) return raw
  const vis = learnVisible.value
  if (!vis || vis.has(raw.id)) return raw
  const cand = currentStage.value.nodes.filter((n) => !litIds.value.has(n.id))
  const visible = cand.filter((n) => !vis || vis.has(n.id))
  const concrete = visible.filter((n) => n.depth >= 2)
  return concrete[0] ?? visible[0] ?? raw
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
/** 同名知识点还出现在哪些别的星云（缓存三连、算法、CORS 预检都属于这种） */
const selectedAlsoIn = computed(() => {
  const n = selected.value
  if (!n) return []
  const own = DOMAIN_OF.get(n.id)
  return (STAR.dupNames.get(n.name) ?? [])
    .filter((k) => k !== own)
    .map((k) => DOMAINS.find((d) => d.key === k))
    .filter((d): d is (typeof DOMAINS)[number] => !!d)
})
/** 同一主题在别的星云也有（缓存三连、CORS、分布式锁、消息积压、算法） */
const selectedCrossTopics = computed(() => {
  const n = selected.value
  if (!n) return []
  return (STAR.crossTopic.get(n.id) ?? []).map((t) => ({
    label: t.label,
    domains: t.domains
      .map((k) => DOMAINS.find((d) => d.key === k))
      .filter((d): d is (typeof DOMAINS)[number] => !!d)
  }))
})
const selectedDomain = computed(() =>
  DOMAINS.find((d) => d.key === (selectedId.value ? DOMAIN_OF.get(selectedId.value) : '')) ?? null
)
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
 * 专注可见集：只留「已学过的 + 眼下正在学的」。
 * 收掉的正是「同阶段里还没轮到」的暗点——它们在整段视图里是进度感，
 * 在专注视图里纯属噪声，几百个里面找那一个等于没有重点。
 *
 * 保留直接下级是关键：学到一半想知道「这一支下面还有什么」是常态，
 * 只有孤零零一个点会让人以为学完就到头了。兄弟节点不保留：它们是并列的未学项，
 * 不属于「正在学」。
 */
function soloVisibleSet(): Set<string> {
  const keep = new Set<string>()
  const chain = (id: string) => {
    let cur: KNode | undefined = BY_ID.get(id)
    while (cur) {
      keep.add(cur.id)
      cur = PARENT.get(cur.id)
    }
  }
  for (const id of litIds.value) chain(id)
  const focus = nextRaw.value
  if (focus) {
    chain(focus.id)
    for (const n of MAP.nodes) if (n.parentId === focus.id) keep.add(n.id)
  }
  if (selectedId.value) {
    chain(selectedId.value)
    for (const n of MAP.nodes) if (n.parentId === selectedId.value) keep.add(n.id)
  }
  // 一个都没点亮：总得给个起点，否则是空屏
  if (!litIds.value.size) for (const r of MAP.roots) keep.add(r.id)
  return keep
}

/**
 * 学习模式可见集：已点亮 + 它们的祖先链（不然树断成孤岛，看不出自己在哪一枝）+
 * 前沿一层（父已亮、自己没亮，也就是「下一步能学的」）。
 * 一个都没点亮时退化成根 + 一级，给人一个起点，而不是空屏。
 */
const learnVisible = computed<Set<string> | null>(() => {
  if (mode.value !== 'learn') return null
  // 切到别的星云时只画那一片：阶段式揭幕是前端路线的机制，
  // 而且两块星云同时亮着会让人分不清「我现在在学哪条线」
  if (activeDomain.value !== 'fe') {
    const only = new Set<string>()
    for (const n of MAP.nodes) if (DOMAIN_OF.get(n.id) === activeDomain.value) only.add(n.id)
    return only
  }
  if (solo.value) return soloVisibleSet()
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

/** 专注模式收掉了多少个节点：必须显示，否则用户会以为树被删了 */
const hiddenCount = computed(() => {
  const v = learnVisible.value
  return v ? Math.max(0, MAP.nodes.length - v.size) : 0
})

/**
 * 待复习节点（按严重度+保留率排序）。
 * 不限于「已点亮」：记忆属于「练过」，不属于「达标」。用户做过的题即使还没点亮，
 * 到期同样会忘；只按 lit 过滤会把最该复习的那批全滤掉（实测 20 个过期考点里，
 * 点亮只有 3 个，那两个数字差得离谱才是真问题）。
 * 只收「忘了 / 在衰退」两档：全量列出来又变成一张清单，没人看。
 */
const memDue = computed<{ id: string; name: string; mem: MemState }[]>(() => {
  const out: { id: string; name: string; mem: MemState }[] = []
  for (const n of MAP.nodes) {
    const m = memOf(n.name)
    if (!m) continue
    if (m.bucket === 'forgotten' || m.bucket === 'fading') out.push({ id: n.id, name: n.name, mem: m })
  }
  out.sort(
    (a, b) => MEM_SEVERITY[a.mem.bucket] - MEM_SEVERITY[b.mem.bucket] || a.mem.retention - b.mem.retention
  )
  return out
})

/** 当前节点是否已点亮 */
const isLit = (id: string) => litIds.value.has(id)

/** 手动标记的节点没有 FSRS 数据：给最轻的一档呼吸，别让它像一张贴图 */
const MANUAL_MEM: MemState = {
  bucket: 'unknown',
  retention: 0,
  amp: 0.06,
  freq: 0.12,
  warn: 0,
  dueIn: null,
  label: '手动标记 · 没有复习排程'
}

/** 根 → 「正在学」的那条路径：电信号走这条通路，速度也更快 */
const learnTrail = computed<Set<string>>(() => {
  const s = new Set<string>()
  if (mode.value !== 'learn') return s
  let cur: KNode | null = nextRaw.value
  while (cur) {
    s.add(cur.id)
    cur = PARENT.get(cur.id) ?? null
  }
  return s
})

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
 * 详情卡只显示这一句：它是这条知识点的结论（数据里的首行）。
 * 以前卡片直接把整段说明铺在 336px 宽的侧栏里——四五百字，读起来是墙，
 * 用户的原话是「根本就不会去看」，所以卡片退回去只做「定位」，阅读交给讲解面板。
 */
const headline = computed(() => {
  const n = selected.value
  if (!n) return ''
  // 数据里的换行有两种：真实换行和字面 \n，两种都要认
  const lines = (n.desc || '').replace(/\\n/g, '\n').split('\n').map((s) => s.trim()).filter(Boolean)
  const first = lines[0] || NOTE_PARAS.value[0]?.map((s) => s.text).join('') || ''
  return first.length > 58 ? `${first.slice(0, 58)}…` : first
})

/**
 * 讲解正文。优先用富文档（带代码、图示、可运行示例）；没有就用「一句话结论 +
 * 正文段落 + 说明」拼一份，保证每个知识点点进去都有东西可读。
 * 这层兜底是刻意的：FE_NOTES 已经覆盖 1175 条，正文本身写着「你……为什么……
 * 坑是……」，内容并不缺，缺的一直是「在哪儿读」。
 */
const docMarkdown = computed(() => {
  if (!selected.value) return ''
  if (selectedDoc.value) return selectedDoc.value
  const parts: string[] = []
  if (headline.value) parts.push(`**${headline.value}**`)
  const paras = NOTE_PARAS.value
    .map((para) => para.map((s) => (s.code ? `\`${s.text}\`` : s.text)).join('').trim())
    .filter(Boolean)
  if (paras.length) parts.push(paras.join('\n\n'))
  // 卡片不再展示 desc 全文，所以它剩下的部分必须在这里接着，不能凭空消失
  const desc = (selected.value.desc || '').replace(/\\n/g, '\n').trim()
  const rest = desc.split('\n').slice(1).join('\n').trim()
  if (rest) parts.push('---\n\n' + rest)
  // 概括层（根、主枝）本身没有「坑」，正文会薄成一句话：补一段这一枝的导览，
  // 不让它成为唯一一个「点开讲解是空的」节点。
  const kids = MAP.nodes.filter((n) => n.parentId === selected.value!.id)
  if (kids.length && parts.length < 2) {
    parts.push(
      `## 这一枝有什么\n\n下面有 ${kids.length} 条分支，共 ${selected.value.size} 个节点。` +
        `想读哪一条，点卡片里的下级名字可以直接跳过去。`
    )
  }
  // 后端/公共基础/AI/工程那四片没有 FE_NOTES（那份笔记是给前端写的），
  // 叶子节点又是从父考点的 summary 里拆出来的、自身没有描述。
  // 不加这条，点开「拒绝策略」会得到一块空白面板——比内容少更糟糕。
  // 兜底用最近的祖先原文，不编内容：它就是这个叶子所属考点的说明。
  if (!parts.length) {
    let p = selected.value.parentId ? PARENT.get(selected.value.id) ?? null : null
    while (p && !p.desc) p = p.parentId ? PARENT.get(p.id) ?? null : null
    if (p?.desc) parts.push(`**属于「${p.name}」**\n\n${p.desc}`)
  }
  return parts.join('\n\n')
})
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
/**
 * 「去练习」的落点。原先只有两态：精确命中，或 query 空掉 → 练习页随机抽全库。
 * 后果是 1176 个树节点里有 83% 点了会抽到跟这个知识点无关的题
 * （用户点了 charset，抽到 Tree-shaking 的填空）。
 * 现在分五级，每一级都尽量留在同一支里；按钮会把真实落点写出来，不许「点 A 出 B」。
 */
/**
 * 「去练习」的落点。
 * ----------------------------------------------------------------------------
 * 只认严格命中：题库考点与树节点本来就是同一个东西（BANK_NODE_TO_TREE 里人工
 * 对齐过的 112 条）。曾经做过五级兜底（near / subtree / ancestor / branch），
 * 想让「点了总有题可练」，代价是「按 charset 点进去、抽到 Tree-shaking」——
 * 用户按名字点，拿到的是别的知识点，比没有入口更误导。
 * 现在没有专属题就不出练习按钮；想学这个点，走「打开讲解」。
 */
interface PracticeTarget { bankId: string }

const practiceTarget = computed<PracticeTarget | null>(() => {
  const root = selected.value
  if (!root) return null
  const strict = TREE_TO_BANK_NODE_STRICT[root.name]
  return strict ? { bankId: strict } : null
})
/** 选中节点的点亮是不是题库判的（题库判的不能手动取消，否则会跟后端打架） */
const fromBank = computed(() => (selected.value ? litNames.value.has(selected.value.name) : false))

/** 选中节点的记忆状态：没有任何做题记录的才不显示 */
const selectedMem = computed<MemState | null>(() => {
  const n = selected.value
  if (!n) return null
  const m = memOf(n.name)
  if (m) return m
  // 手动标记的节点没有 FSRS 数据，但「没有复习排程」本身就是要告诉用户的信息
  return litIds.value.has(n.id) ? MANUAL_MEM : null
})

/** 待复习里最该先看的那一个：直接定位过去，比给一张清单有效 */
function focusWeakest(): void {
  const first = memDue.value[0]
  if (!first) return
  mode.value = 'learn'
  focusNode(first.id)
}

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

/** 读题库点亮状态 + 记忆状态（node_mastery 的 FSRS 聚合）；只认 fe.* 考点，其余节点没有自己的题 */
async function loadLit() {
  try {
    const roots = (await ipc.graph.tree('fe')) as GraphNode[]
    // graph.tree 返回的是嵌套树（roots + children）。不拍平只遍历顶层根，
    // 叶子的 lit / retention 一个都读不到——之前就是这样，点亮集合恒为空，
    // 学习模式永远停在「全新上手」，而且复习动画没有任何真实数据可驱动。
    const flat: GraphNode[] = []
    const walk = (list: GraphNode[]) => {
      for (const n of list) {
        flat.push(n)
        if (Array.isArray(n.children) && n.children.length) walk(n.children)
      }
    }
    walk(roots)

    const s = new Set<string>()
    const mem = new Map<string, MemState>()
    // unknown 排在最后：没有数据不该盖掉另一个考点已有的真实记忆状态
    const rank = (m: MemState) => (m.bucket === 'unknown' ? 99 : MEM_SEVERITY[m.bucket])

    for (const r of flat) {
      const id = String(r.id ?? '')
      // 现在树覆盖整个前端：所有 fe.* 考点都要参与点亮，不只 Vue
      if (!id.startsWith('fe.')) continue
      const target = BANK_NODE_TO_TREE[id] ?? (r.topic ? BANK_TOPIC_TO_BRANCH[r.topic] : undefined)
      if (!target) continue
      if (r.lit) s.add(target)
      // 同一树节点可能对应多个考点（如「重排与重绘」对应 js.dom 与 browser.render 两条）：
      // 谁忘得更厉害就听谁的，宁可提前提醒，也别把一条该复习的枝漏掉。
      const ms = memoryState({
        retention: r.retention ?? 0,
        level: r.mastery_level ?? 0,
        nextReview: r.next_review ?? null
      })
      const prev = mem.get(target)
      if (!prev || rank(ms) < rank(prev)) mem.set(target, ms)
    }
    litNames.value = s
    memByNode.value = mem
  } catch (e) {
    console.warn('[atlas] 读取点亮状态失败', e)
  } finally {
    litLoading.value = false
  }
}

/**
 * 去练习前把「现在看到哪」存下来：练习页返回时按它复原，而不是回到刚打开的
 * 初始视角（重新装下整棵树、什么也没选中）。
 * 用 sessionStorage 而不是路由 query：相机有 5 个浮点数，塞进 URL 又长又脏，
 * 而这里只需要活过「练习页 → 星海」这一次跳转。
 */
// v2：星海从「一棵树」变成「多片星云」，世界坐标整体重排过。
// 沿用旧 key 会把升级前存的相机套到新布局上，表现为「一进来就卡在空白处」。
const VIEW_KEY = 'atlas:view.v2'

function snapshotView(): void {
  // 先把画面停稳再存。右键甩出去之后惯性还会带着转几帧，
  // 存一个「还在漂」的中间帧没有意义：回来时应该停在用户按下按钮那一刻，
  // 而不是继续把画面推出去一格。
  vYaw = 0
  vPitch = 0
  goal.yaw = cam.yaw
  goal.pitch = cam.pitch
  goal.dist = cam.dist
  goal.panX = cam.panX
  goal.panY = cam.panY
  try {
    sessionStorage.setItem(VIEW_KEY, JSON.stringify({
      nodeId: selectedId.value,
      cam: { ...cam },
      mode: mode.value
    }))
  } catch {
    /* 存不下就算了，返回时退化成默认视角，不该阻断跳转 */
  }
}

function practiceNode() {
  const t = practiceTarget.value
  if (!t) return
  snapshotView()
  router.push({ name: 'practice', query: { node: t.bankId, from: 'atlas' } })
}

/**
 * 每个域的顶层主枝名字，顺序与 BRANCH_RGB 一一对应。
 * 多域之后不能再给一张全局图例：五个域的顶层枝拼在一起有三十多个名字，
 * 图例本身会变成一面墙，而且点和颜色的对应关系还是错的（branch 是按域从 0 数的）。
 */
const BRANCH_NAMES_BY_DOMAIN = new Map<string, string[]>()
for (const d of DOMAINS) {
  BRANCH_NAMES_BY_DOMAIN.set(
    d.key,
    MAP.nodes.filter((n) => n.depth === 1 && DOMAIN_OF.get(n.id) === d.key).map((n) => n.name)
  )
}
const branchNames = computed(() => BRANCH_NAMES_BY_DOMAIN.get(activeDomain.value) ?? [])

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
  // 轴心先搬到这个节点上，但不补 pan/dist——下一步本来就要把它拉到正中，
  // 补偿只会让中途多绕一段。搬完之后它的相机空间坐标就是 (0,0)，
  // 居中只剩「平移归零」这一步，与 dist 无关。
  // 之前用「当前屏幕偏移 / 当前 f」反推 pan 再改 dist，缩放一变同一个 pan
  // 对应的屏幕位置就变了，点会漂到画面偏下/偏侧，看起来像「复位到怪地方」。
  setPivot(placed.pos, { name: BY_ID.get(id)?.name ?? '', compensate: false })
  goal.panX = 0
  goal.panY = 0
  goal.dist = clamp(dist, DIST_MIN, DIST_MAX)
  selectedId.value = id
  const dk = DOMAIN_OF.get(id)
  if (dk) activeDomain.value = dk
}

/**
 * 飞到一个域的星云：轴心搬到星云中心，取景距离按这片星云的包围半径算。
 * 用包围半径而不是固定距离，是因为「公共基础」那片比「工程难题」大十几倍，
 * 写死距离的后果是小的那几片缩成一点、大的那片只能看见局部。
 */
function focusDomain(key: string): void {
  const d = DOMAINS.find((x) => x.key === key)
  if (!d) return
  setPivot(d.center, { name: d.label, compensate: false })
  goal.panX = 0
  goal.panY = 0
  const half = Math.max(180, Math.min(cssW, cssH) * 0.52)
  goal.dist = clamp((d.radius * FOCAL) / half * 1.12, DIST_MIN, DIST_MAX)
  // 不选中任何节点：用户要的是「看这片星云」，不是「打开某个知识点」
  selectedId.value = null
  activeDomain.value = key
}

/**
 * 换旋转轴心。相机空间的旋转是线性的，所以「绕 B 转」只比「绕 A 转」差一个常数：
 *   R(p − B) = R(p − A) − R(B − A)
 * 把 R(B−A) 加进 pan、把它的 z 分量加进 dist，屏幕上每个点的位置连一个像素都不动，
 * 变的只是旋转的圆心。少补这一步，每次按下鼠标换轴心时整片星海都会「跳」一下。
 */
function setPivot(next: Vec3, opts: { name?: string; compensate?: boolean } = {}) {
  const dx = next.x - pivot.x
  const dy = next.y - pivot.y
  const dz = next.z - pivot.z
  pivot = { x: next.x, y: next.y, z: next.z }
  if (opts.name !== undefined) pivotName = opts.name
  if (opts.compensate === false) return
  if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) < 1e-6) return
  const r = rotVec(dx, dy, dz)
  // pan 和 dist 必须一起补：只补 pan 会让整片内容瞬间缩放，只补 dist 会让它整体平移
  goal.panX += r.x1
  goal.panY += r.y1
  cam.panX += r.x1
  cam.panY += r.y1
  goal.dist = clamp(goal.dist + r.z2, DIST_MIN, DIST_MAX)
  cam.dist = clamp(cam.dist + r.z2, DIST_MIN, DIST_MAX)
}

/**
 * 这一次按下该绕谁转：命中节点就用它；否则取光标附近这一片可见点的加权重心。
 * 后者对应「移动到哪个部分，就以哪个部分的聚集中心为圆心」——没点到具体的星时，
 * 也不该退回绕树心转。
 */
function pivotAt(x: number, y: number): { pos: Vec3; name: string } | null {
  const hit = pick(x, y)
  if (hit) {
    const placed = POS.get(hit)
    if (placed) return { pos: placed.pos, name: BY_ID.get(hit)?.name ?? '' }
  }
  let wx = 0
  let wy = 0
  let wz = 0
  let ws = 0
  for (const [id, at] of projected) {
    const placed = POS.get(id)
    if (!placed) continue
    const d = Math.hypot(at.x - x, at.y - y)
    if (d > PIVOT_RADIUS) continue
    // 贴到镜头前的点不能当圆心：绕它转时别的点会以极快的角速度扫过整块屏幕
    if (FOCAL / at.f < DIST_MIN * 1.3) continue
    // 权重用 1/(d+48) 而不是 1/d：紧贴光标的那个点不至于把邻居的贡献全吃掉
    const w = 1 / (d + 48)
    wx += placed.pos.x * w
    wy += placed.pos.y * w
    wz += placed.pos.z * w
    ws += w
  }
  if (ws > 0) return { pos: { x: wx / ws, y: wy / ws, z: wz / ws }, name: '' }
  return null
}

/* -------------------------------- 投影与尺寸 ------------------------------- */

/** 纯旋转：世界方向 → 相机方向（不含平移、不含轴心） */
function rotVec(x: number, y: number, z: number): { x1: number; y1: number; z2: number } {
  const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw)
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch)
  const x1 = x * cy - z * sy
  const z1 = x * sy + z * cy
  const y1 = y * cp - z1 * sp
  const z2 = y * sp + z1 * cp
  return { x1, y1, z2 }
}

/**
 * 世界坐标 → 相机空间（只旋转，不含平移与透视缩放）。
 * 关键在「减掉 pivot」：轴心自己永远落在相机空间原点，屏幕上就钉在一处，
 * 其余点绕着它转——这就是「以这个节点为圆心」。
 */
function camSpace(p: Vec3): { x1: number; y1: number; z2: number } {
  return rotVec(p.x - pivot.x, p.y - pivot.y, p.z - pivot.z)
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
  // 学习模式下标签是最有效的区分面：文字面积远大于圆点，字重与墨色的差
  // 在密集区也能一眼分开，而只靠点上那圈环，缩远就没了。
  const learned = isBranch || (!!learnVisible.value && litIds.value.has(node.id))
  const size = isBranch ? (node.depth === 0 ? 15 : 13) : 11.5
  ctx.font = `${learned ? 600 : 400} ${size}px ui-sans-serif, "Segoe UI", system-ui, sans-serif`
  const w = ctx.measureText(label).width
  const padX = 5
  const h = size + 5
  // 先试右边，挤就换左边，再挤就上下错开一格。
  // 只试「左右上」三个位置是不够的：密集区里同一水平带常被邻居的标签占满，
  // 结果明明有空间却直接放弃——已学标签被这样丢过一次。
  const rightX = at.x + placed.radius * at.f + 7
  const leftX = at.x - placed.radius * at.f - 7 - w - padX * 2
  const candidates: { x: number; y: number }[] = [
    { x: rightX, y: at.y - h / 2 },
    { x: leftX, y: at.y - h / 2 },
    { x: at.x - (w + padX * 2) / 2, y: at.y - placed.radius * at.f - h - 4 },
    { x: rightX, y: at.y - h / 2 - h - 2 },
    { x: rightX, y: at.y - h / 2 + h + 2 },
    { x: leftX, y: at.y - h / 2 + h + 2 }
  ]
  for (const c of candidates) {
    const box = { x1: c.x - padX, y1: c.y, x2: c.x + w + padX, y2: c.y + h }
    // 贴边的半截标签比没有更碍事，直接不画
    if (box.x1 < 2 || box.y1 < 2 || box.x2 > cssW - 2 || box.y2 > cssH - 2) continue
    if (boxes.some((b) => !(box.x2 < b.x1 || box.x1 > b.x2 || box.y2 < b.y1 || box.y1 > b.y2))) continue
    boxes.push(box)
    const col = colorOf(node, placed)
    const tn = tone.value
    // 底板给所有标签都垫上，只是层级越深越淡：密一点的区域文字才不糊
    const [pr, pg, pb, pa] = tn.plate
    const plate = (node.depth <= 1 ? 1 : node.depth === 2 ? 0.72 : 0.5) * pa
    g.globalAlpha = strength
    g.fillStyle = `rgba(${pr},${pg},${pb},${plate})`
    g.beginPath()
    g.roundRect(box.x1, box.y1, box.x2 - box.x1, box.y2 - box.y1, 4)
    g.fill()
    // 已学：墨色更深更实；未学：更浅更淡。主枝 (isBranch) 不参与区分，它是锚点。
    const ink = isBranch ? tn.labelGain * 1.06 : learned ? tn.litLabelGain : tn.unlitLabelGain
    const inkA = isBranch ? 0.98 : learned ? 0.98 : tn.unlitLabelA
    g.fillStyle = rgb(col, ink, inkA)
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
  const tn = tone.value
  g.fillStyle = tn.startBg
  g.strokeStyle = tn.startLine
  g.lineWidth = 1
  g.beginPath()
  g.roundRect(box.x1, box.y1, box.x2 - box.x1, h, 5)
  g.fill()
  g.stroke()
  g.fillStyle = tn.startText
  g.textBaseline = 'middle'
  g.fillText(label, box.x1 + padX, box.y1 + h / 2 + 0.5)
  g.textBaseline = 'top'
}

function render() {
  if (!ctx) return
  const g = ctx
  const tn = tone.value
  const nowS = performance.now() / 1000

  // 背景：深色是深空、浅色是冷灰底。同一套节点色在浅底上必须压深，
  // 否则黄/青分支贴在白底上几乎看不见（配色差异集中在 palette.ts）。
  const bg = g.createRadialGradient(cssW * 0.5, cssH * 0.46, 40, cssW * 0.5, cssH * 0.5, Math.max(cssW, cssH) * 0.78)
  bg.addColorStop(0, tn.bg0)
  bg.addColorStop(1, tn.bg1)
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
  // 轴心三件套：QA 要断言「绕谁转」和「圆心在屏幕上没动」，不能靠看截图猜
  ;(globalThis as unknown as Record<string, unknown>).__atlasPivot = () => ({ ...pivot, name: pivotName, glow: pivotGlow })
  ;(globalThis as unknown as Record<string, unknown>).__atlasPick = pick
  // QA：节点在屏幕上的位置（用来驱动真实点击）、选中、以及卡片当下到底显示了什么
  ;(globalThis as unknown as Record<string, unknown>).__atlasNodeScreen = (id: string) => {
    const p = POS.get(id)
    return p ? project(p.pos) : null
  }
  ;(globalThis as unknown as Record<string, unknown>).__atlasSelect = (id: string | null) => {
    selectedId.value = id
  }
  ;(globalThis as unknown as Record<string, unknown>).__atlasCard = () => ({
    headline: headline.value,
    practice: practiceTarget.value?.bankId ?? null,
    docChars: docMarkdown.value.length,
    docRich: !!selectedDoc.value,
    docOpen: docOpen.value
  })
  ;(globalThis as unknown as Record<string, unknown>).__atlasPivotScreen = () => project(pivot)
  ;(globalThis as unknown as Record<string, unknown>).__atlasRender = render
  ;(globalThis as unknown as Record<string, unknown>).__atlasTone = () => tone.value
  ;(globalThis as unknown as Record<string, unknown>).__atlasMem = () => memByNode.value
  ;(globalThis as unknown as Record<string, unknown>).__atlasDue = () => memDue.value
  projected.clear()

  const maxLabelDepth = labelDepth()
  const trail = learnTrail.value

  // 投影所有节点，算出可见度
  interface Item {
    node: KNode
    at: Screen
    vis: number
    px: number
    alpha: number
    dim: number
    lit: boolean
    mem: MemState | null
  }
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
    const isBranch = node.depth <= 1
    const lit = litIds.value.has(node.id)
    // 主枝是「概括层」：缩到最远也要在，所以给最小尺寸并强制可见；
    // 其余节点按真实像素连续淡出，缩远时自然退场。
    // 已学不参加这套衰减——缩到全景时它们就是「已经被找到」的那几个，
    // 跟着退场等于让用户永远找不到自己的进度。这才是「怎么调颜色都看不出来」
    // 的真正原因：差异被画在了会被缩放抹掉的地方。
    const px = Math.min(isBranch ? 13 : 11, Math.max(isBranch ? 3.2 : lit ? 2.7 : 0.7, rawPx))
    const vis = isBranch ? 1 : lit ? Math.max(0.62, smooth(0.55, 1.9, rawPx)) : smooth(0.55, 1.9, rawPx)
    if (vis <= 0.01) continue
    // 学习模式里没点亮的就是「下一步能学的」前沿，压暗，跟已点亮的一眼分开；
    // 当前阶段内的点再亮一档，让「这段该学什么」在画面里也有层次，而不只是靠左侧说明
    // 别的星云没有「阶段前沿」这回事（阶段是前端路线的），把那套 0.14 压暗
    // 套到后端头上，整片枝叶会暗到只剩骨架、看着像没数据。查阅区按 0.86 显示。
    const browse = activeDomain.value !== 'fe'
    const dim = visSet
      ? lit
        ? 1
        : browse
          ? 0.86
          : stageIds.value.has(node.id)
            ? 0.58
            : 0.14
      : 1
    // 记忆属于「练过」：只要有 FSRS 数据就呼吸，不要求已点亮。
    // 否则最该提醒的那批（练过、到期、还没达标）恰好被滤掉，等于只给记性好的做动画。
    const mem = memByNode.value.get(node.name) ?? (lit ? MANUAL_MEM : null)
    items.push({
      node,
      at,
      vis,
      px,
      dim,
      lit,
      mem,
      alpha: Math.min(1, 0.42 + node.depth * -0.04 + vis * 0.6) * dim
    })
  }

  // 结构线：父 → 子，先从根往外画，淡
  const visible = new Set(items.map((i) => i.node.id))
  g.lineWidth = 1
  // items 先转成 Map：原来在结构线循环里 items.find(...)，1176 个节点就是 O(n²)，
  // 每帧一百多万次比较——输入线程跟着抖，这也是「拖动发涩」的隐性来源之一。
  const itemOf = new Map(items.map((i) => [i.node.id, i]))
  if (showEdges.value) {
    for (const node of MAP.nodes) {
      if (!node.parentId) continue
      const a = POS.get(node.id)
      const b = POS.get(node.parentId)
      if (!a || !b) continue
      const pa = projected.get(node.id)
      const pb = projected.get(node.parentId)
      if (!pa || !pb || !visible.has(node.id)) continue
      const childVis = itemOf.get(node.id)?.vis ?? 0
      if (childVis < 0.12) continue
      const placed = POS.get(node.id)!
      const col = colorOf(node, placed)
      g.strokeStyle = rgb(col, 0.55, tn.edgeBase + childVis * 0.16)
      g.beginPath()
      g.moveTo(pb.x, pb.y)
      g.lineTo(pa.x, pa.y)
      g.stroke()

      // 电信号：沿「已学过的通路」从父流向子（信号传导的方向）。
      // 只画学习模式里已点亮的边与正在学的那条路径——否则整棵树会亮成霓虹灯，
      // 而「正在学」这件事就没重点了。
      const onTrail = trail.has(node.id)
      const litEdge = visSet && (litIds.value.has(node.id) || onTrail)
      if (litEdge) {
        const phase = (nowS * (onTrail ? 0.9 : 0.45) + idHash(node.id)) % 1
        // 浅底不能像深底那样往白色混——白点在白底上等于没画。
        // 改成把分支色压深、不透明度加一档，才是「浅色纸上的深墨水」。
        const flowCol = tn.dark ? mixRgb(col, [255, 255, 255], 0.3) : col
        const flowGain = tn.dark ? 1.15 : 0.7
        for (let k = 0; k < 3; k++) {
          const u = phase - k * 0.06
          if (u <= 0 || u >= 1) continue
          const fx = pb.x + (pa.x - pb.x) * u
          const fy = pb.y + (pa.y - pb.y) * u
          const fr = (onTrail ? 2.5 : 1.9) * (1 - k * 0.26) * (tn.dark ? 1 : 1.12)
          const fa = Math.min(
            1,
            (0.5 - k * 0.13) * (onTrail ? 1 : 0.78) * Math.min(1, childVis * 1.4) * (tn.dark ? 1 : 1.45)
          )
          g.fillStyle = rgb(flowCol, flowGain, fa)
          g.beginPath()
          g.arc(fx, fy, fr, 0, TAU)
          g.fill()
        }
      }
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
    const { node, at, vis, px, mem, lit } = it
    const placed = POS.get(node.id)!
    // 学习模式下「已学 / 还没学」要一眼分得开。
    // 只压暗不够：暗一点的蓝红黄仍然「有颜色」，扫过去还是一屏花点。
    // 只靠亮度也不够：节点缩到 3~4px 时，那点亮度差会被抗锯齿抹平，
    // 人眼在小面积上又最不擅长比亮度——所以真正的区分必须落到「形状」上：
    // 未学 = 灰掉的小实心点；已学 = 更大的核 + 一圈留白 + 外环（靶心）。
    // 有 FSRS 记忆的除外：那些是「练过但还没达标」，暖色呼吸必须留着。
    const inStage = !!visSet && !lit && stageIds.value.has(node.id)
    const faded = !!visSet && !lit && !inStage && !mem
    let col = colorOf(node, placed)
    let gain = inStage ? 1.05 : 1
    if (faded) {
      // 去饱和只抹掉色相，亮度留给 globalAlpha 去压——
      // 浅底上压暗等于「变深变醒目」，跟「淡出」正好相反。
      const gray = col[0] * 0.299 + col[1] * 0.587 + col[2] * 0.114
      const k = tn.unlitDesat
      col = [
        col[0] + (gray - col[0]) * k,
        col[1] + (gray - col[1]) * k,
        col[2] + (gray - col[2]) * k
      ]
      gain *= tn.unlitGain
    }
    // 已学补回亮度：主题统一压深会把已学也拖到中灰，跟未学挤在一起
    if (lit) gain *= tn.litGain
    // 已学的核放大一档：形状差异在缩略图级别仍然成立，亮度差异早就没了。
    // 主枝（星团核）本来就有尺寸上限，不再放大，免得破坏 size 与体积的对应关系。
    const coreR = visSet && lit && node.depth > 1 ? px * tn.litCoreScale : px
    let pulse = 0.5
    if (mem) {
      // 相位按 id 错开：否则整屏节点会像心跳监测仪一样整齐同步地闪，
      // 那是「警报」，不是「记忆」。
      const ph = idHash(node.id) * TAU
      const w = Math.sin(nowS * mem.freq * TAU + ph)
      pulse = (w + 1) / 2
      // 幅度 1.6 倍：amp 0.34（快忘了）能压到 0.46 再拉到 1.54，
      // 肉眼是明显的明暗交替；amp 0.05（刚复习）几乎只剩呼吸感。
      gain = 1 + mem.amp * w * 1.6
      // 越接近遗忘越往暖橙偏：颜色比亮度更早被注意到，也比闪烁不刺眼
      if (mem.warn > 0) col = mixRgb(col, tn.warnRgb, mem.warn * (0.35 + 0.55 * (1 - pulse)))
    }
    const hot = node.id === selectedId.value || node.id === hoverId.value
    if (hot) {
      g.beginPath()
      g.arc(at.x, at.y, px + 4.5, 0, TAU)
      g.strokeStyle = rgb(col, tn.dark ? 1.15 : 0.78, 0.55)
      g.lineWidth = 1.2
      g.stroke()
    }
    // 光晕：主枝画成「星团核」，缩到最远也能看出这一块有多大；其余只有点够大才画
    const haloR = node.depth <= 1
      ? px * (4.4 + Math.log2(1 + node.size) * 0.8)
      : px * 2.6
    if (node.depth <= 1 || px > 1.6) {
      // 光晕跟着呼吸走，比核心亮度更明显——深色底上「明暗交替」主要靠这圈扩散
      const haloA = 0.15 * vis * tn.haloGain * (0.5 + pulse) * (lit ? 1.7 : faded ? 0.26 : 1)
      const halo = g.createRadialGradient(at.x, at.y, px * 0.4, at.x, at.y, haloR)
      halo.addColorStop(0, rgb(col, 1, haloA))
      halo.addColorStop(1, rgb(col, 1, 0))
      g.fillStyle = halo
      g.beginPath()
      g.arc(at.x, at.y, haloR, 0, TAU)
      g.fill()
    }
    // 已学的核不跟着 dim 走半透明——它本来就是「实心」的那一档，
    // 半透明会让刚拉开的形状差异在密集区又糊回背景。
    g.globalAlpha = visSet && lit ? Math.max(it.alpha, 0.96) : it.alpha
    g.fillStyle = rgb(col, (node.depth <= 1 ? 1.08 : 0.94) * gain * tn.nodeGain)
    g.beginPath()
    g.arc(at.x, at.y, coreR, 0, TAU)
    g.fill()
    // 学习模式：已点亮节点 = 核 + 留白 + 外环。
    // 内缘必须留出足够空白：原来环只离核 1.8px，整体只会读成「稍大一点的点」，
    // 这正是「看不出区别」的根源——差异落在了看不见的地方。
    // 只对二级以下画环：主枝是半径十几像素的星团核，套一圈 = 凭空多出个「选中态」
    if (visSet && lit && node.depth > 1) {
      const gap = Math.max(3.2, coreR * 0.55)
      g.beginPath()
      g.arc(at.x, at.y, coreR + gap, 0, TAU)
      // 轮廓用「与背景反相」的墨色，而不是分支色：3px 的点上色相几乎读不出来，
      // 一圈深墨（浅底）/ 亮白（深底）却能把点的视觉重量直接翻倍。
      g.strokeStyle = rgb(tn.rimRgb, 1, tn.rimA * (0.86 + 0.14 * pulse))
      g.lineWidth = 1.55
      g.stroke()
    }
    // 快忘了的灯：一圈慢速外扩的暖色环。不做成「滴滴闪」是因为那是故障提示，
    // 而遗忘是渐进的——外扩的环更像「这一块正在被侵蚀」。
    if (mem && mem.bucket === 'forgotten') {
      g.beginPath()
      g.arc(at.x, at.y, Math.max(px, 1.6) + 3 + pulse * 2.4, 0, TAU)
      g.strokeStyle = rgb(tn.warnRgb, 1, 0.16 + 0.34 * (1 - pulse))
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
    const startRgb: [number, number, number] = tn.dark ? [140, 205, 255] : [37, 99, 235]
    g.beginPath()
    g.arc(start.at.x, start.at.y, start.px + 3.5 + t * 8, 0, TAU)
    g.strokeStyle = rgb(startRgb, 1, 0.5 * (1 - t))
    g.lineWidth = 1.3
    g.stroke()
    drawStartTag(start.at, start.px)
  }

  // 标签：层级优先（主枝先占位），同级里子树大的优先。
  // 已学节点的名字不受「缩远只留主枝」的限制：全景时点只有 2~3px，名字是唯一
  // 还读得出来的东西——6 个已学就是 6 个名字，比在 1176 个点里扫容易得多。
  // 上限 40 个：学得多了画面本身就是大片亮色，不必再靠标签逐个指认。
  const litLabelBudget = litIds.value.size <= 40
  const labeled = items
    .filter((i) => {
      if (!i.lit && i.vis <= 0.35) return false
      if (visSet && litLabelBudget && i.lit) return true
      return i.node.depth <= maxLabelDepth && i.vis > 0.35
    })
    .sort(
      (x, y) =>
        (y.lit ? 1 : 0) - (x.lit ? 1 : 0) ||
        x.node.depth - y.node.depth ||
        y.node.size - x.node.size
    )
  // 学习模式里未学的标签跟着淡，但要留个下限：全淡到看不见就失去了「下一步学什么」的指引
  for (const it of labeled) {
    drawLabel(it.node, it.at, it.lit ? 1 : Math.min(1, it.vis * Math.max(it.dim, 0.36)))
  }

  // 轴心圈画在最后：它标的是「接下来绕哪转」，不该被任何星点或标签挡住
  drawPivot()
}

/** 轴心指示：一圈虚线圈 + 十字，只在拖动时浮出来，松手后自己退场 */
function drawPivot() {
  if (!ctx || pivotGlow < 0.02) return
  const at = project(pivot)
  if (!at) return
  const g = ctx
  const a = Math.min(1, pivotGlow)
  // 暗底用冷白、亮底用深灰：两种主题下都要看得见，又不能比星点本身还抢
  const ink = tone.value.dark ? '232,240,255' : '52,64,86'
  g.save()
  // 1px/0.4 在深色底上几乎看不见（实测圆周采样只有背景亮度的 4 倍），
  // 轴心圈是「接下来绕哪转」的唯一提示，得让人一眼找到
  g.lineWidth = 1.4
  g.setLineDash([3, 4])
  g.strokeStyle = `rgba(${ink},${0.55 * a})`
  g.beginPath()
  g.arc(at.x, at.y, 17, 0, TAU)
  g.stroke()
  g.setLineDash([])
  g.strokeStyle = `rgba(${ink},${0.78 * a})`
  g.beginPath()
  g.moveTo(at.x - 5, at.y)
  g.lineTo(at.x + 5, at.y)
  g.moveTo(at.x, at.y - 5)
  g.lineTo(at.x, at.y + 5)
  g.stroke()
  // 实心点：十字交点上再落一个点，才不会被误读成「准星」而不是「圆心在哪里」
  g.fillStyle = `rgba(${ink},${0.9 * a})`
  g.beginPath()
  g.arc(at.x, at.y, 1.7, 0, TAU)
  g.fill()
  g.restore()
}

/**
 * 相机步进：一帧的阻尼 + 惯性。
 * 单独抽出来有两个原因：一是 frame 只剩「步进 + 渲染 + 排下一帧」，
 * 二是隐藏窗口里 rAF 会被节流，QA 必须能手推 N 帧才能测出真实手感。
 */
function stepCamera() {
  // 轴心指示圈：拖动时淡入，松手后慢慢退掉。留着它，才看得出下一次转的是哪
  const wantGlow = drag && drag.mode === 'orbit' ? 1 : 0
  pivotGlow += (wantGlow - pivotGlow) * (wantGlow ? 0.35 : 0.07)

  // 缩放始终走阻尼：滚轮是一格一格跳的，直接赋值会一顿一顿
  cam.dist += (goal.dist - cam.dist) * (drag ? 0.4 : 0.2)

  // 拖拽期间 yaw/pitch/pan 已由 pointermove 直接同步（跟手），这里再追一次只会
  // 让目标永远慢一帧——那半帧的差就是「黏」的来源。松手后才交给阻尼与惯性。
  if (drag) return

  cam.yaw += (goal.yaw - cam.yaw) * 0.22
  cam.pitch += (goal.pitch - cam.pitch) * 0.22
  cam.panX += (goal.panX - cam.panX) * 0.24
  cam.panY += (goal.panY - cam.panY) * 0.24

  // 惯性只在松手后积分。速度单位已改成「每帧弧度」并夹过上限，
  // 所以这里直接加就是正确量纲；再用 0.93 衰减，约 0.5s 收干净。
  if (Math.abs(vYaw) > 1e-5 || Math.abs(vPitch) > 1e-5) {
    goal.yaw += vYaw
    goal.pitch = clamp(goal.pitch + vPitch, -PITCH_LIMIT, PITCH_LIMIT)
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

interface DragState { x: number; y: number; mode: 'orbit' | 'pan' }
let drag: DragState | null = null
let moved = false
let lastT = 0
let downLocal = { x: 0, y: 0 }
let downClient = { x: 0, y: 0 }
/** hover 拾取节流时间戳：每次 pointermove 都遍历上千节点会让输入线程抖 */
let lastPick = 0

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

/** 一行结论：悬浮气泡只给这一句，整段说明留给讲解 */
function headOf(text: string, max = 46): string {
  const first = text.replace(/\\n/g, '\n').split('\n').map((s) => s.trim()).filter(Boolean)[0] ?? ''
  return first.length > max ? `${first.slice(0, max)}…` : first
}

function onPointerDown(e: PointerEvent) {
  // 按用户习惯对调：左键拖 = 平移画布（抓着手底下的东西走），
  // 右键拖 = 绕圆心旋转（想看侧面/背面时才换角度）。
  // Shift+左键 保留成旋转的备选：右键拖动在少数环境里会被系统手势吃掉。
  if (e.button === 0) {
    drag = { x: e.clientX, y: e.clientY, mode: e.shiftKey ? 'orbit' : 'pan' }
  } else if (e.button === 2) {
    drag = { x: e.clientX, y: e.clientY, mode: 'orbit' }
  } else {
    return
  }
  if (drag.mode === 'orbit') {
    // 圆心 = 按下时手底下的东西，整段拖动都绕它。
    // 按下后再找圆心就晚了：前面几帧已经绕旧轴心转过，手感会是「先甩一下再换心」。
    const at = toLocal(e)
    const pv = pivotAt(at.x, at.y)
    if (pv) setPivot(pv.pos, { name: pv.name })
    pivotTip.value = pv
      ? pv.name
        ? `绕「${pv.name}」转`
        : '绕这一片内容的重心转'
      : ''
  } else {
    pivotTip.value = ''
  }
  downLocal = toLocal(e)
  downClient = { x: e.clientX, y: e.clientY }
  moved = false
  lastT = performance.now()
  vYaw = 0
  vPitch = 0
  canvas.value?.setPointerCapture(e.pointerId)
}

function onPointerMove(e: PointerEvent) {
  const p = toLocal(e)
  if (!drag) {
    const now = performance.now()
    if (now - lastPick > 45) {
      lastPick = now
      hoverId.value = pick(p.x, p.y)
      hint.value = hoverId.value ? headOf(BY_ID.get(hoverId.value)?.desc || '') : ''
    }
    return
  }
  // 增量式：每次只取「相对上一次事件」的位移，并立刻把基准点前移。
  // 之前用「相对按下点的绝对差」去覆盖目标，再让相机以 0.46 的阻尼去追，
  // 鼠标每动一下屏幕只追一半，于是一帧内的多次事件互相叠加，看起来就是「黏 + 抖」。
  const dx = e.clientX - drag.x
  const dy = e.clientY - drag.y
  drag.x = e.clientX
  drag.y = e.clientY
  if (Math.hypot(e.clientX - downClient.x, e.clientY - downClient.y) > DRAG_DEAD) moved = true

  const now = performance.now()
  const dt = clamp(now - lastT, 6, 48)
  lastT = now

  if (drag.mode === 'orbit') {
    const dyaw = dx * ORBIT_PER_PX
    const dpitch = -dy * ORBIT_PER_PX
    goal.yaw += dyaw
    goal.pitch = clamp(goal.pitch + dpitch, -PITCH_LIMIT, PITCH_LIMIT)
    // 跟手：拖动期间不经过阻尼，指针到哪画面就到哪。
    // 松手后的缓动只负责「甩出去之后自己停住」，不负责跟手，两者混在一起才是黏。
    cam.yaw = goal.yaw
    cam.pitch = goal.pitch
    // 速度按 60fps 归一成「每帧增量」，再夹上限。直接用 dx/dt 在 dt=1ms 时会
    // 算出几十倍的值，松手瞬间画面能转好几圈——这就是「抖/乱飞」的主因。
    const perFrame = dyaw / (dt / 16.7)
    const perFrameP = dpitch / (dt / 16.7)
    vYaw = clamp(vYaw * 0.7 + perFrame * 0.3, -V_MAX, V_MAX)
    vPitch = clamp(vPitch * 0.7 + perFrameP * 0.3, -V_MAX, V_MAX)
  } else {
    // 平移要像「用手抓画布」：鼠标往右拖，画面跟着往右走。
    // 投影是 x = 中心 + panX·f，所以 panX 必须与鼠标同向累加；
    // 反着写会得到「拖左看右」的相对运动，方向感整个颠倒。
    const k = goal.dist / FOCAL
    goal.panX += dx * k
    goal.panY += dy * k
    cam.panX = goal.panX
    cam.panY = goal.panY
  }
}

function onPointerUp() {
  // 手停住 80ms 以上再松开，说明是「放稳」而不是「甩出」：这时还带惯性，
  // 就成了「我明明停下来了，画面自己还在转」——这正是之前那种失控感。
  if (performance.now() - lastT > 80) {
    vYaw = 0
    vPitch = 0
  }
  if (drag && !moved) {
    const id = pick(downLocal.x, downLocal.y)
    selectedId.value = id
    hoverId.value = null
    // 点中就把轴心交给它：接下来转动，绕的是这颗星，而不是树心。
    // 这里补 pan（compensate 默认 true），所以「点一下」画面不会动，只是圆心换了。
    const placed = id ? POS.get(id) : null
    if (placed && id) setPivot(placed.pos, { name: BY_ID.get(id)?.name ?? '' })
  }
  // 只是点一下不该带出惯性：手没动，松手后画面却继续转，会被当成抽搐
  if (!moved) {
    vYaw = 0
    vPitch = 0
  }
  pivotTip.value = ''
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
  const half = Math.min(cssW, cssH) * 0.4
  return Math.max(1400, Math.min(DIST_MAX, (STAR_RADIUS * FOCAL) / Math.max(160, half)))
}

/**
 * 把整片星海的屏幕包围盒补到画面正中。
 * 多片星云不是绕着原点半对称铺开的（后端在上、公共基础在左、AI 与工程在右下），
 * 光靠 panY=28 这类常数补偿，换个窗口尺寸就又偏了。
 * 直接用 goal 的 yaw/pitch/dist 做一次静态投影求包围盒，反推 pan。
 */
function centerOnStar(): void {
  const cy = Math.cos(goal.yaw), sy = Math.sin(goal.yaw)
  const cp = Math.cos(goal.pitch), sp = Math.sin(goal.pitch)
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (const pl of POS.values()) {
    const x = pl.pos.x, y = pl.pos.y, z = pl.pos.z
    const x1 = x * cy - z * sy
    const z1 = x * sy + z * cy
    const y1 = y * cp - z1 * sp
    const z2 = y * sp + z1 * cp
    const depth = goal.dist + z2
    if (depth < 14) continue
    const f = FOCAL / depth
    minX = Math.min(minX, x1 * f); maxX = Math.max(maxX, x1 * f)
    minY = Math.min(minY, y1 * f); maxY = Math.max(maxY, y1 * f)
  }
  if (!Number.isFinite(minX)) return
  goal.panX = -(minX + maxX) / 2
  goal.panY = -(minY + maxY) / 2
}

function reset() {
  goal.yaw = 0.62
  goal.pitch = -0.34
  goal.dist = fitDist()
  goal.panX = 0
  goal.panY = 0
  centerOnStar()
  // 轴心也回树心：复位就是「从零看整棵树」，留着上次的圆心会让下一次拖动莫名其妙
  pivot = { x: 0, y: 0, z: 0 }
  pivotName = ''
  pivotTip.value = ''
  vYaw = 0
  vPitch = 0
  selectedId.value = null
  hoverId.value = null
  // 复位 = 回到前端那片星云：其它域的偏移还在，轴心留在后端会显得「复位没复位」
  activeDomain.value = 'fe'
}

type CamSnap = { yaw: number; pitch: number; dist: number; panX: number; panY: number }
type ViewSnap = { nodeId: string | null; cam: CamSnap; mode?: string }

/**
 * 恢复「去练习之前」看到的画面。练习页返回时带着 atlas:view 快照，
 * 直接还原相机与选中节点；从别处（比如答题反馈里的「查看考点」）跳进来时
 * 只有 ?node=<题库考点 id>，那就只做聚焦。
 * 前置条件：POS 布局在模块初始化时已算好，这里可以直接取坐标。
 */
function restoreView(): void {
  let saved: ViewSnap | null = null
  try {
    const raw = sessionStorage.getItem(VIEW_KEY)
    if (raw) saved = JSON.parse(raw) as ViewSnap
    sessionStorage.removeItem(VIEW_KEY)
  } catch {
    saved = null
  }
  if (saved) {
    if (saved.cam) {
      cam.yaw = goal.yaw = saved.cam.yaw
      cam.pitch = goal.pitch = saved.cam.pitch
      cam.dist = goal.dist = saved.cam.dist
      cam.panX = goal.panX = saved.cam.panX
      cam.panY = goal.panY = saved.cam.panY
    }
    if (saved.mode) mode.value = saved.mode as typeof mode.value
    if (saved.nodeId && BY_ID.has(saved.nodeId)) {
      selectedId.value = saved.nodeId
      const placed = POS.get(saved.nodeId)
      if (placed) setPivot(placed.pos, { name: BY_ID.get(saved.nodeId)?.name ?? '' })
    }
    return
  }
  const q = route.query.node
  if (typeof q !== 'string' || !q) return
  const treeName = BANK_NODE_TO_TREE[q]
  const node = treeName ? MAP.nodes.find((n) => n.name === treeName) : null
  if (node) {
    selectedId.value = node.id
    focusNode(node.id)
  }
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
    // 只给距离不居中，第一屏会整片压在右下角——五片星云不是绕原点半对称铺开的
    centerOnStar()
    cam.panX = goal.panX
    cam.panY = goal.panY
  }
  // 若刚从练习页返回，用回来前那一帧覆盖掉「装下整棵树」的默认取景
  restoreView()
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
  // 专注模式与可见集：QA 要断言「收掉了多少个」「正在学的是哪个」，
  // 靠数画布像素不可靠（点会重叠、标签会避让）
  hook.__atlasVisible = () => learnVisible.value
  hook.__atlasSolo = () => solo.value
  hook.__atlasSetSolo = (v: boolean) => {
    solo.value = !!v
  }
  hook.__atlasMemCount = () => memByNode.value.size
  hook.__atlasLitCount = () => litIds.value.size
  hook.__atlasLitIds = () => [...litIds.value]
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
  <div class="atlas" :class="{ 'is-dark': isDark }">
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
      <div v-if="pivotTip" class="ax-pivot">{{ pivotTip }}</div>

      <div v-if="mode === 'learn'" class="ax-guide">
        <!-- 切到别的星云时不能还挂着前端的阶段卡：用户在看后端，却被告诉
             「第 1 阶段·先让页面上有东西」，那是在讲另一条线的事 -->
        <template v-if="activeDomain !== 'fe'">
          <div class="ax-gd-head">
            <b>{{ activeDomainMeta.label }} · 星云</b>
            <span class="ax-gd-count">{{ activeDomainMeta.count }} 点</span>
          </div>
          <div class="ax-gd-hint">{{ activeDomainMeta.desc }}</div>
          <div class="ax-gd-foot">
            学习路线目前只排到前端那条线；这片星云按主题并列，点节点读讲解、点「下级」往下走。
          </div>
          <div class="ax-gd-row">
            <button class="ax-gd-go" @click="focusDomain('fe')">回到前端星云</button>
          </div>
        </template>
        <template v-else>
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
        <div v-if="memDue.length" class="ax-gd-due" @click="focusWeakest">
          已有 {{ memDue.length }} 个学过的点在衰退 · 点这里看最该复习的
        </div>
        <div class="ax-gd-foot">点亮靠做题判对，题库没覆盖的可以手动「标记已学」；这里只是建议顺序。</div>
        </template>
      </div>

      <div class="ax-tools">
        <div class="ax-seg">
          <button :class="{ on: mode === 'all' }" @click="mode = 'all'">全览</button>
          <button :class="{ on: mode === 'learn' }" @click="mode = 'learn'">学习</button>
        </div>
        <button class="ax-btn" @click="reset">复位</button>
        <button class="ax-btn" :class="{ on: showLabels }" @click="showLabels = !showLabels">标签</button>
        <button class="ax-btn" :class="{ on: showEdges }" @click="showEdges = !showEdges">连线</button>
        <button
          v-if="mode === 'learn'"
          class="ax-btn"
          :class="{ on: solo }"
          :title="solo ? `只显示已学的和正在学的，已收掉 ${hiddenCount} 个未学节点` : '只留已学与正在学的，隐藏同阶段还没轮到的'"
          @click="solo = !solo"
        >专注</button>
        <button v-if="memDue.length" class="ax-btn ax-due" @click="focusWeakest">
          待复习 {{ memDue.length }}
        </button>
        <span v-if="mode === 'learn'" class="ax-scale">
          已点亮 {{ litCount }} / {{ MAP.nodes.length }}<template v-if="solo && hiddenCount"> · 已收 {{ hiddenCount }}</template>
        </span>
        <span v-else class="ax-scale">{{ MAP.nodes.length }} 节点 · {{ MAP.edges.length }} 关系</span>
      </div>

      <div class="ax-domains">
        <button
          v-for="d in DOMAINS"
          :key="d.key"
          class="ax-dom"
          :class="{ on: activeDomain === d.key }"
          :title="`${d.desc}（${d.count} 个知识点）`"
          @click="focusDomain(d.key)"
        >
          <i :style="{ background: `rgb(${domainRgb(d.key).join(',')})` }" />{{ d.label
          }}<em>{{ d.count }}</em>
        </button>
      </div>

      <div v-if="mode !== 'learn'" class="ax-legend">
        <span v-for="(nm, i) in branchNames" :key="i" class="ax-br">
          <i :style="{ background: `rgb(${BRANCH_RGB[i % BRANCH_RGB.length].join(',')})` }" />{{ nm }}
        </span>
      </div>

      <div v-if="selected" class="ax-card">
        <div class="ax-cd-head">
          <b>{{ selected.name }}</b>
          <span class="ax-cd-diff" :title="`难度 ${selected.diff}/5`">
            <i v-for="d in 5" :key="d" :class="{ lit: d <= selected.diff }" />
          </span>
        </div>
        <div v-if="selectedDomain" class="ax-cd-domain">
          <i :style="{ background: `rgb(${domainRgb(selectedDomain.key).join(',')})` }" />{{
            selectedDomain.label
          }}<span>·</span>{{ selectedDomain.count }} 个知识点
        </div>
        <div class="ax-cd-path">{{ selectedPath.join(' / ') }}</div>
        <div class="ax-cd-lit">
          <i class="ax-dot" :class="{ on: isLit(selected.id) }" />
          <span>{{ fromBank ? '题库判定已点亮' : isLit(selected.id) ? '已点亮（自己标记）' : '未点亮' }}</span>
          <button v-if="!fromBank" class="ax-cd-mini" @click="toggleManual(selected.name)">
            {{ manualLit.has(selected.name) ? '取消标记' : '标记已学' }}
          </button>
        </div>
        <p v-if="headline" class="ax-cd-desc">{{ headline }}</p>
        <div v-if="selectedMem" class="ax-cd-mem">
          <i class="ax-mem-bar"><b :class="selectedMem.bucket" :style="{ width: Math.round(selectedMem.retention * 100) + '%' }" /></i>
          <span class="ax-mem-txt">{{ selectedMem.label }}</span>
          <span class="ax-mem-due">{{ dueText(selectedMem.dueIn) }}</span>
        </div>
        <div v-if="selectedAlsoIn.length" class="ax-cd-dup">
          同名也在
          <a v-for="d in selectedAlsoIn" :key="d.key" @click="focusDomain(d.key)">{{ d.label }}</a>
        </div>
        <div v-for="t in selectedCrossTopics" :key="t.label" class="ax-cd-dup ax-cd-dup-topic">
          {{ t.label }} 也在
          <a v-for="d in t.domains" :key="d.key" @click="focusDomain(d.key)">{{ d.label }}</a>
        </div>
        <div v-if="!selectedKids && selected.depth <= 1" class="ax-cd-hollow">
          这一主题的细分还没接入题库（点开只有概括）
        </div>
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
          <button class="ax-cd-doc" @click="docOpen = true">打开讲解</button>
          <!-- 没有专属题就不出练习按钮：点了只会抽到别的知识点，比没有入口更误导 -->
          <button v-if="practiceTarget" class="ax-cd-practice" @click="practiceNode">练这个考点</button>
        </div>
        <div v-if="childNames.length" class="ax-cd-kids">
          <a v-for="c in childNames" :key="c.id" @click="focusNode(c.id)">{{ c.name }}</a>
        </div>
        <button class="ax-cd-close" @click="selectedId = null">×</button>
      </div>

      <!-- 富文档面板：比详情卡宽得多，正文按可读行宽排版；面板内还可再全屏 -->
      <div v-if="docOpen && selected" class="ax-doc-wrap" @click.self="docOpen = false">
        <div class="ax-doc-panel">
          <AtlasDocReader
            :title="selected?.name || ''"
            :subtitle="docSubtitle"
            :markdown="docMarkdown"
          >
            <!-- 讲解里也要能标已学：读到一半就确定看懂了，不该退出去再点详情卡 -->
            <template #head>
              <span v-if="fromBank" class="ax-doc-lit">已点亮（题库判定）</span>
              <button
                v-else-if="selected"
                type="button"
                class="ax-doc-mark"
                :class="{ on: isLit(selected.id) }"
                @click="toggleManual(selected.name)"
              >
                {{ manualLit.has(selected.name) ? '取消「已学」' : '标记已学' }}
              </button>
            </template>
            <!-- 读到不懂的地方就地提问：不用离开讲解、不用自己组织问题 -->
            <template #ask>
              <AtlasAskPanel
                :title="selected?.name || ''"
                :context="docMarkdown"
                :bank-node-id="practiceTarget?.bankId ?? null"
              />
            </template>
          </AtlasDocReader>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 颜色走全局语义 token（styles.css 的 --surface / --border / --text-*），
   Atlas 原来整套写死深色，于是切到浅色主题时这一页像一块黑斑。
   画布里的配色不在 CSS 里，在 palette.ts——canvas 拿不到 CSS 变量的自动继承。 */
.atlas {
  flex: 1; min-height: 0; display: flex; flex-direction: column;
  background: var(--bg); overflow: hidden;
  /* 遗忘提示用暖色：亮底要深一点的琥珀，暗底要亮一点，否则一个太糊一个太炸 */
  --ax-warn: #b45309;
  --ax-warn-bg: 12%;
  --ax-warn-bd: 38%;
}
/* 暗色皮肤用 class 而不是 :global(html[data-theme='dark'])：
   实测后者不会被编译进 scoped 样式表，变量根本覆盖不上。 */
.atlas.is-dark { --ax-warn: #fbbf24; --ax-warn-bg: 18%; --ax-warn-bd: 44% }
.ax-stage { position: relative; flex: 1; min-height: 0 }
.ax-stage canvas { width: 100%; height: 100%; display: block; cursor: grab; touch-action: none }
.ax-stage canvas:active { cursor: grabbing }

.ax-hint {
  position: absolute; left: 14px; bottom: 12px; max-width: 48%;
  font-size: 11.5px; line-height: 1.55; color: var(--text-dim);
  background: color-mix(in oklab, var(--surface) 88%, transparent);
  border: 1px solid var(--border);
  padding: 6px 10px; border-radius: 8px; pointer-events: none;
}

/* 拖动中的轴心提示：放右下，避开左下角的 hover 说明和左上的图例 */
.ax-pivot {
  position: absolute; right: 14px; bottom: 12px;
  font-size: 11px; letter-spacing: 0.02em; color: var(--text-dim);
  background: color-mix(in oklab, var(--surface) 86%, transparent);
  border: 1px solid var(--border);
  padding: 4px 11px; border-radius: 999px; pointer-events: none; white-space: nowrap;
}

.ax-guide {
  position: absolute; left: 14px; top: 52px; width: 292px;
  background: color-mix(in oklab, var(--surface) 93%, transparent);
  border: 1px solid var(--border);
  border-radius: 11px; padding: 10px 12px 9px; backdrop-filter: blur(8px);
  font-size: 11px; color: var(--text-dim); line-height: 1.5;
}
.ax-gd-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px }
.ax-gd-head b { font-size: 11.5px; color: var(--text); font-weight: 600 }
.ax-gd-count { font-size: 10px; color: var(--accent); font-variant-numeric: tabular-nums }
.ax-gd-hint { margin-top: 5px; color: var(--text-faint); font-size: 10.5px; line-height: 1.55 }
.ax-gd-bar {
  margin-top: 7px; height: 3px; border-radius: 2px;
  background: var(--surface-3); overflow: hidden;
}
.ax-gd-bar i {
  display: block; height: 100%; border-radius: 2px;
  background: linear-gradient(90deg, var(--accent), color-mix(in oklab, var(--accent) 52%, #fff));
  transition: width 0.25s;
}
.ax-gd-next { margin-top: 7px; color: var(--text-dim) }
.ax-gd-next b { color: var(--text); font-weight: 600 }
.ax-gd-row { display: flex; gap: 6px; margin-top: 9px; align-items: center }
.ax-gd-go {
  padding: 5px 12px; border-radius: 7px; cursor: pointer; font-size: 11px; font-weight: 600;
  color: #fff; background: var(--accent); border: 0;
}
.ax-gd-go:hover:not(:disabled) { background: color-mix(in oklab, var(--accent) 84%, #fff) }
.ax-gd-go:disabled { opacity: 0.45; cursor: default }
.ax-gd-skip {
  padding: 5px 10px; border-radius: 7px; cursor: pointer; font-size: 10.5px;
  background: var(--surface-2); border: 1px solid var(--border); color: var(--text-dim);
}
.ax-gd-skip:hover { background: var(--surface-3); color: var(--text) }
/* 记忆衰退提示：做成可点的入口，而不是一行说明文字 */
.ax-gd-due {
  margin-top: 8px; padding: 6px 8px; border-radius: 7px; cursor: pointer;
  font-size: 10.5px; line-height: 1.5; color: var(--ax-warn);
  background: color-mix(in oklab, #f59e0b var(--ax-warn-bg), var(--surface));
  border: 1px solid color-mix(in oklab, #f59e0b var(--ax-warn-bd), var(--border));
}
.ax-gd-due:hover { background: color-mix(in oklab, #f59e0b 22%, var(--surface)) }
.ax-gd-foot { margin-top: 8px; font-size: 9.5px; color: var(--text-faint); line-height: 1.5 }

.ax-tools {
  position: absolute; right: 12px; top: 10px; display: flex; align-items: center; gap: 6px;
  font-size: 11px; color: var(--text-faint);
}
.ax-btn {
  padding: 4px 10px; border-radius: 7px; cursor: pointer;
  background: color-mix(in oklab, var(--surface) 88%, transparent);
  border: 1px solid var(--border);
  color: var(--text-dim); font-size: 11px;
}
.ax-btn:hover { border-color: var(--border-2) }
.ax-btn.on {
  color: var(--text);
  border-color: color-mix(in oklab, var(--accent) 46%, var(--border));
  background: color-mix(in oklab, var(--accent) 12%, var(--surface));
}
/* 待复习入口：和普通按钮要一眼分开，否则没人会去点 */
.ax-due {
  color: var(--ax-warn);
  border-color: color-mix(in oklab, #f59e0b var(--ax-warn-bd), var(--border));
  background: color-mix(in oklab, #f59e0b var(--ax-warn-bg), var(--surface));
}
.ax-due:hover { background: color-mix(in oklab, #f59e0b 22%, var(--surface)) }
.ax-scale { opacity: 0.62; margin-left: 4px }

.ax-seg {
  display: inline-flex; border-radius: 7px; overflow: hidden;
  border: 1px solid var(--border);
}
.ax-seg button {
  padding: 4px 10px; background: color-mix(in oklab, var(--surface) 88%, transparent); border: 0;
  color: var(--text-dim); font-size: 11px; cursor: pointer;
}
.ax-seg button.on { background: color-mix(in oklab, var(--accent) 22%, transparent); color: var(--text) }

.ax-cd-lit {
  display: flex; align-items: center; gap: 5px; margin-top: 6px;
  font-size: 10.5px; color: var(--text-dim);
}
.ax-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--surface-3); display: block }
.ax-dot.on { background: var(--accent); box-shadow: 0 0 6px color-mix(in oklab, var(--accent) 60%, transparent) }
.ax-cd-mini {
  margin-left: auto; font-size: 10px; padding: 1px 7px; border-radius: 5px; cursor: pointer;
  background: var(--surface-2); border: 1px solid var(--border); color: var(--text-dim);
}
.ax-cd-mini:hover { background: var(--surface-3); color: var(--text) }
/* 记忆条：保留率越低条越短、色越暖，和画布上的呼吸是同一套判定 */
.ax-cd-mem {
  display: flex; align-items: center; gap: 6px; margin-top: 8px;
  font-size: 10.5px; color: var(--text-dim);
}
.ax-mem-bar {
  flex: 0 0 50px; height: 4px; border-radius: 2px;
  background: var(--surface-3); overflow: hidden;
}
.ax-mem-bar b { display: block; height: 100%; border-radius: 2px; background: var(--accent) }
.ax-mem-bar b.fading { background: #f59e0b }
.ax-mem-bar b.forgotten { background: #ef4444 }
.ax-mem-bar b.unknown { background: var(--border-2) }
.ax-mem-txt {
  flex: 1 1 auto; min-width: 0; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap;
}
.ax-mem-due { flex: 0 0 auto; color: var(--text-faint) }
.ax-cd-actions { display: flex; gap: 6px; margin-top: 9px }
.ax-cd-doc {
  flex: 0 0 auto; padding: 5px 12px; border-radius: 7px; cursor: pointer;
  border: 1px solid color-mix(in oklab, var(--accent) 42%, var(--border));
  background: color-mix(in oklab, var(--accent) 14%, transparent);
  color: var(--text); font-size: 11.5px;
}
.ax-cd-doc:hover { background: color-mix(in oklab, var(--accent) 26%, transparent) }
/* 面板：不用真全屏，遮罩 + 居中大卡片；点遮罩关闭，宽度按可读行宽给 */
.ax-doc-wrap {
  position: absolute; inset: 0; z-index: 40;
  display: flex; align-items: center; justify-content: center;
  padding: 26px; background: color-mix(in oklab, #000 45%, transparent);
  backdrop-filter: blur(3px);
}
.ax-doc-panel {
  display: flex; flex-direction: column; min-height: 0;
  /* 高度跟内容走：正文只有两三百字时不该撑成整屏黑底，长文档再由内部滚动 */
  width: min(920px, 100%); height: auto; max-height: 100%;
  border: 1px solid var(--border); border-radius: 12px;
  background: var(--surface); box-shadow: 0 22px 60px rgba(0, 0, 0, 0.35);
  overflow: hidden;
}
/* 讲解标题栏里的已学状态：和面板按钮同高，但不抢「全屏阅读」的位置 */
.ax-doc-lit {
  display: inline-flex; align-items: center;
  padding: 3px 9px; border-radius: 999px;
  font-size: 11px; color: var(--text-faint); border: 1px solid var(--border);
  white-space: nowrap;
}
.ax-doc-mark {
  padding: 4px 11px; border-radius: 6px; cursor: pointer; font-size: 11.5px;
  border: 1px solid var(--border); background: transparent; color: var(--text-dim);
  white-space: nowrap;
}
.ax-doc-mark:hover { color: var(--text); border-color: var(--accent) }
.ax-doc-mark.on {
  color: var(--accent);
  border-color: color-mix(in oklab, var(--accent) 42%, var(--border));
  background: color-mix(in oklab, var(--accent) 12%, transparent);
}
.ax-cd-practice {
  padding: 5px 11px; border-radius: 7px; cursor: pointer; font-size: 11px;
  color: #fff; background: var(--accent); border: 0; font-weight: 600;
}
.ax-cd-practice:hover { background: color-mix(in oklab, var(--accent) 84%, #fff) }

.ax-legend {
  position: absolute; left: 14px; top: 46px; max-width: 42%;
  display: flex; flex-wrap: wrap; gap: 4px 10px;
  font-size: 10.5px; color: var(--text-faint); pointer-events: none;
}
@media (max-width: 1180px) {
  /* 窄窗口里域标签会折成两行（一行放不下五个），下方的图例与阶段卡要跟着让位，
     否则标签条的折行正好压在卡片的标题上 */
  .ax-legend { top: 64px }
  .ax-guide { top: 64px }
}
@media (max-width: 900px) {
  /* 再窄下去标签条会换更多行，图例已经没有地方站，优先保住标签条（它才是导航） */
  .ax-legend { display: none }
}
.ax-br { display: inline-flex; align-items: center; gap: 4px }
.ax-br i { width: 6px; height: 6px; border-radius: 50%; display: block }

/* 域标签条：点一下把镜头搬到对应的那片星云。放在左上一行，因为它是「我在哪」的第一层信息 */
.ax-domains {
  position: absolute; left: 14px; top: 9px; z-index: 6;
  display: flex; align-items: center; gap: 5px; flex-wrap: wrap;
  /* 右上工具栏宽约 450px 且 right:12：不限制宽度的话，窄窗口里标签条会
     盖住「全览/学习」两个按钮——按钮还在，但点不到，比看不见更糟 */
  max-width: calc(100% - 480px);
}
.ax-dom {
  display: inline-flex; align-items: center; gap: 5px;
  padding: 4px 9px; border-radius: 999px; cursor: pointer; line-height: 1;
  background: color-mix(in oklab, var(--surface) 82%, transparent);
  border: 1px solid var(--border);
  color: var(--text-dim); font-size: 11px;
  backdrop-filter: blur(6px);
  transition: border-color 0.15s, background 0.15s, color 0.15s;
}
.ax-dom:hover { border-color: var(--border-2); color: var(--text) }
.ax-dom.on {
  color: var(--text);
  border-color: color-mix(in oklab, var(--accent) 50%, var(--border));
  background: color-mix(in oklab, var(--accent) 13%, var(--surface));
}
.ax-dom i { width: 7px; height: 7px; border-radius: 50%; display: block }
.ax-dom em { font-style: normal; font-size: 9.5px; opacity: 0.5; margin-left: 1px }

.ax-card {
  position: absolute; right: 12px; top: 44px; width: 336px;
  max-height: calc(100% - 58px); overflow-y: auto;
  background: color-mix(in oklab, var(--surface) 95%, transparent);
  border: 1px solid var(--border);
  border-radius: 11px; padding: 11px 12px 10px; backdrop-filter: blur(8px);
}
.ax-cd-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px }
.ax-cd-head b { font-size: 13px; color: var(--text); line-height: 1.35 }
.ax-cd-diff { display: inline-flex; gap: 2px; padding-top: 3px }
.ax-cd-diff i { width: 5px; height: 5px; border-radius: 50%; background: var(--surface-3) }
.ax-cd-diff i.lit { background: var(--accent) }
.ax-cd-domain {
  display: flex; align-items: center; gap: 4px; margin-top: 5px;
  font-size: 10px; color: var(--text-faint);
}
.ax-cd-domain i { width: 6px; height: 6px; border-radius: 50%; display: block }
.ax-cd-domain span { opacity: 0.5 }
.ax-cd-path {
  margin-top: 5px; font-size: 10.5px; color: var(--text-faint); line-height: 1.5;
  word-break: break-all;
}
/* 一句话结论：最多两行；读不完就去讲解面板，不在卡片里堆段落 */
.ax-cd-desc {
  margin: 7px 0 0; font-size: 11.5px; line-height: 1.6; color: var(--text-dim);
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
.ax-cd-dup {
  display: flex; align-items: center; gap: 5px; margin-top: 6px; flex-wrap: wrap;
  font-size: 10px; color: var(--text-faint);
}
.ax-cd-dup a {
  color: var(--accent); cursor: pointer; text-decoration: none;
  padding: 1px 5px; border-radius: 5px; border: 1px solid color-mix(in oklab, var(--accent) 30%, transparent);
}
.ax-cd-dup a:hover { background: color-mix(in oklab, var(--accent) 14%, transparent) }
/* 空壳主题：必须说清「这里没有细分」，否则用户点了以为自己漏看 */
.ax-cd-hollow {
  margin-top: 6px; padding: 4px 7px; border-radius: 6px; font-size: 10px; line-height: 1.45;
  color: var(--text-dim);
  background: color-mix(in oklab, var(--surface-3) 55%, transparent);
}
.ax-cd-meta { display: flex; gap: 12px; margin-top: 8px; font-size: 10.5px; color: var(--text-faint) }

.ax-cd-rel { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 9px }
.ax-rel {
  display: inline-flex; align-items: center; gap: 4px;
  font-size: 10px; padding: 2px 7px 2px 5px; border-radius: 6px; cursor: pointer;
  color: var(--text-dim); background: var(--surface-2);
  border: 1px solid var(--border);
}
.ax-rel i { font-style: normal; color: var(--text-faint); font-size: 9.5px }
.ax-rel.is-prereq { border-color: color-mix(in oklab, #7ec8ff 42%, var(--border)) }
.ax-rel.is-contrast { border-color: color-mix(in oklab, #ffb078 42%, var(--border)) }
.ax-rel.is-pitfall { border-color: color-mix(in oklab, #ff7882 44%, var(--border)) }
.ax-rel.inbound::before { content: '←'; color: var(--text-faint) }
.ax-rel:hover { background: var(--surface-3); color: var(--text) }
.ax-cd-kids { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 8px }
.ax-cd-kids a {
  font-size: 10.5px; padding: 2px 7px; border-radius: 6px; cursor: pointer;
  color: var(--text-dim); background: var(--surface-2);
  border: 1px solid var(--border);
}
.ax-cd-kids a:hover { background: var(--surface-3); color: var(--text) }
.ax-cd-close {
  position: absolute; right: 7px; bottom: 6px; background: transparent; border: 0;
  color: var(--text-faint); font-size: 15px; cursor: pointer; line-height: 1;
}
</style>