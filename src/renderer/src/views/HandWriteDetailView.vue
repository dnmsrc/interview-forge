<script setup lang="ts">
/**
 * 手写代码 · 一题的导览页（原「关卡地图」）。
 *
 * 这一页从上到下回答三件事：
 *   1) 这一题要走完哪几站（地图：走过的实线、当前的虚线、没到的点线）；
 *   2) 站在的这一站是第几关、要写成什么样（关卡标题 + 摘要）；
 *   3) 动笔之前先看它怎么坏（前情：坏掉的场景、先问不答、这条路怎么被一步步逼过来）。
 *
 * 为什么前情搬到这里：
 * 以前它是关卡页里的「第一屏」——进关先拦一道，读完还得按「开始写」才进编辑器；
 * 同一个人第 2 遍又被 localStorage 挡一次，而且没有任何入口能回去再看。
 * 可「进关之前先看什么」本来就是这一页的职责：地图回答往哪走，前情回答为什么走这一站。
 * 于是前情只留一份、只在这一页读，读完底部那颗按钮一直在手边——不再多一个页面要同步维护。
 *
 * 地图不铺卡片网格：九张卡并排会读成「九条并列的目录项」，而这几关是一条链路上的前后工序。
 * 所以画成站牌——站点是圆环，路把它们连起来，走过的实线、当前的流动虚线、没到的点线。
 * 站牌只留序号和标题，其余信息在下面的正文里：地图负责「往哪走」，正文负责「这一站是什么」。
 *
 * 关卡上的标签直接挂知识图谱节点（levels[].nodes），点一下跳进图谱那一节。
 * 判题与进度来自服务端（项目闯关那边同一份进度），不在这里自造。
 */
import { computed, nextTick, onActivated, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '../components/Icon.vue'
import { DIFF_LABEL, dialog, renderMd, toast } from '../lib/ui'
import { ipc } from '../lib/ipc'
import type { HandWriteDetail, HandWriteLevel, ProjectPrelude, ProjectThinking } from '@shared/api'

const route = useRoute()
const router = useRouter()
const id = computed(() => String(route.params.id ?? ''))

const detail = ref<HandWriteDetail | null>(null)
const loading = ref(true)
const error = ref('')
const loaded = ref(false)

const levels = computed(() => detail.value?.levels ?? [])
const doneCount = computed(() => detail.value?.doneCount ?? 0)

/**
 * 前情（「先看它怎么坏」）与思考链跟判题、阶段一起存在项目那边：
 * 这一页借 project.detail 一并读来，不往手写题的 DTO 里再拷一份——
 * 拷了就有两个地方要同步，而这两样东西本来就只属于「这一关怎么讲」。
 * 读不到就当作没有：少一段前情，页面照样能进关。
 */
type Brief = { prelude: ProjectPrelude | null; thinking: ProjectThinking[] }
const briefs = ref<Record<string, Brief>>({})
const briefReady = ref(false)
const briefFor = ref('')

async function loadBriefs(projectId: string) {
  briefFor.value = projectId
  briefReady.value = false
  briefs.value = {}
  try {
    const p = await ipc.project.detail(projectId)
    const map: Record<string, Brief> = {}
    for (const lv of p.levels) map[lv.id] = { prelude: lv.prelude, thinking: lv.thinking ?? [] }
    briefs.value = map
  } catch {
    // 项目内容坏了/文件被挪走：导览页不因此打不开，只是这一屏没有前情可读
    briefs.value = {}
  } finally {
    briefReady.value = true
  }
}

async function load(silent = false) {
  // 路由参数还没就绪时（HMR 重建、直接深链第一次渲染）不要拿空 id 去查：
  // 查不到会落成「这道题不存在」，而组件之后不会自己再试一次
  if (!id.value) return
  if (!silent) loading.value = true
  if (!silent) error.value = ''
  try {
    const d = await ipc.handwrite.detail(id.value)
    detail.value = d
    if (!d) error.value = '这道手写题不存在，可能内容文件被移走了。'
    loaded.value = true
    // 前情只在换题时读一次：进度回来刷新（onActivated）不需要重读这堆讲稿
    if (!d) { briefReady.value = true }
    else if (!d.projectId) { briefReady.value = true }
    else if (briefFor.value !== d.projectId) void loadBriefs(d.projectId)
  } catch (e: unknown) {
    error.value = e instanceof Error ? e.message : String(e)
    toast.err(`关卡地图没加载出来：${error.value}`)
  } finally {
    loading.value = false
  }
}

watch(id, () => { void load() })

function back() { void router.push('/handwrite') }
function retry() { void load() }
function openNode(nodeId: string) {
  void router.push({ path: '/graph', query: { node: nodeId } })
}

/**
 * 关卡状态：已完成 / 当前 / 还没轮到。
 *
 * 状态名统一带 st- 前缀，不叫裸的 done/current/todo：这一页里还有「走过的路基 .bed.done」、
 * 「动笔之前的旧容器 .todo」这类同名类，裸状态名会串样式——真串过一次：还没到的站牌
 * 命中了遗留的 .todo { display: flex }，圆环和标题被挤到格子左边，量出来的圆心全错位，
 * 整条轨道跟着歪。加前缀之后，状态类只属于站牌和轨道。
 */
const firstTodo = computed(() => levels.value.find((l) => !l.done)?.index ?? 0)
function stateOf(index: number, done: boolean) {
  if (done) return 'st-done' as const
  return index === firstTodo.value ? 'st-current' as const : 'st-todo' as const
}
const STATE_TEXT = { 'st-done': '已完成', 'st-current': '当前', 'st-todo': '还没到' } as const

/** 选中哪一关：下面的正文跟着它走。默认选当前关，点站牌可以改 */
const sel = ref(0)
/** 右栏从「路」切成「动笔之前」的讲解。同一屏里换内容，不另开页面 */
const preOpen = ref(false)
const picked = computed<HandWriteLevel | null>(() => levels.value[sel.value] ?? null)
const brief = computed<Brief | null>(() => (picked.value ? briefs.value[picked.value.id] ?? null : null))
const prelude = computed(() => brief.value?.prelude ?? null)
const thinking = computed(() => brief.value?.thinking ?? [])
const md = (s: unknown): string => renderMd(s)

function pick(i: number) { sel.value = i; preOpen.value = false }
function step(d: number) {
  const n = levels.value.length
  if (!n) return
  sel.value = Math.min(n - 1, Math.max(0, sel.value + d))
}

function pad(n: number) { return String(n).padStart(2, '0') }

/**
 * 进关：判题内核与阶段进度仍然跑在项目闯关里（内容里的 project 字段，一份代码一份进度），
 * 但界面是这张题自己的「通电台」，不是项目闯关的工作台——
 * 手写题要的是「看电怎么走」，不是「填项目任务」。所以路由带题目 id，进 /handwrite/:id/:lv。
 */
/**
 * 项目闯关已**暂时下线**（2026-11-22）：这一页的关卡仍靠项目那边的判题内核跑，
 * 路由没了就进不去。所以按钮如实变成「暂时进不去」，而不是跳过去吃一个 404。
 * 后期整套替换时，把这条开关删掉即可恢复。
 */
const PROJECTS_OFF = true
const canEnter = computed(() => !PROJECTS_OFF && !!detail.value?.projectId && !!picked.value?.unlocked)
function enter() {
  if (PROJECTS_OFF) return
  const lv = picked.value
  const p = detail.value?.projectId
  if (!lv || !p || !lv.unlocked) return
  void router.push(`/handwrite/${detail.value?.id ?? ''}/${lv.id}`)
}
const enterText = computed(() => {
  const lv = picked.value
  if (!lv) return ''
  if (PROJECTS_OFF) return '项目闯关已暂时下线，先回工作台里写'
  if (!detail.value?.projectId) return '这道题还没接判题，暂时进不去'
  if (!lv.unlocked) return `先过第 ${lv.index - 1} 关`
  if (lv.done) return `回看第 ${lv.index} 关`
  if (lv.doneSteps > 0) return `接着写第 ${lv.index} 关 · 从第 ${lv.doneSteps + 1} 步`
  return `进入第 ${lv.index} 关`
})
function pct() {
  const total = detail.value?.levelCount ?? 0
  return total ? Math.round((doneCount.value / total) * 100) : 0
}

/**
 * 重新练这一关：把这一关当作没做过，从第 1 步重来。
 *
 * 写完一关之后再回来读前情，才有「上次是糊过去的」这种判断——
 * 所以这颗次要按钮放在这一页，走和服务端同一个 resetLevel（草稿/阶段/尝试次数一起清），
 * 不是前端假装清空。已发 XP 不回收：那是「做到过」的凭证，重练不该倒扣。
 * 没写过就不显示：没有「之前」可重来。
 */
const canRedo = computed(() => !!picked.value && (picked.value.done || picked.value.doneSteps > 0))
const redoing = ref(false)
function redo() {
  const lv = picked.value
  const p = detail.value?.projectId
  if (!lv || !p || redoing.value) return
  dialog.warning({
    title: `从第 1 步重新练第 ${lv.index} 关？`,
    content: '这一关的草稿、判题进度、尝试次数都清掉，回到第 1 步的开头。已经拿到的 XP 不回收。',
    positiveText: '从第 1 步重来',
    negativeText: '取消',
    onPositiveClick: async () => {
      redoing.value = true
      try {
        await ipc.project.resetLevel(p, lv.id)
        await load(true)
        // 进度清空之后进关自然落在第 1 步——不额外传「从哪步开始」
        void router.push(`/handwrite/${detail.value?.id ?? ''}/${lv.id}`)
      } catch (e: unknown) {
        toast.err(e instanceof Error ? e.message : String(e))
      } finally {
        redoing.value = false
      }
    }
  })
}

// 切回地图：右栏是重新挂上去的，圆环得重新量一遍才连得上线
watch(preOpen, () => {
  if (!preOpen.value) void nextTick(() => { measure(); startObserver() })
})

watch(levels, () => {
  const i = levels.value.findIndex((l) => !l.done)
  sel.value = i < 0 ? Math.max(0, levels.value.length - 1) : i
})

function onKey(e: KeyboardEvent) {
  // Esc 先关讲解（它在最上面一层），没有再退回列表
  if (e.key === 'Escape') {
    if (preOpen.value) { preOpen.value = false; return }
    return back()
  }
  // 用方向键在地图上走，比回头去点站牌顺手
  const t = e.target as HTMLElement | null
  if (t && /INPUT|TEXTAREA|SELECT/.test(t.tagName)) return
  if (e.key === 'ArrowRight') { step(1); e.preventDefault() }
  if (e.key === 'ArrowLeft') { step(-1); e.preventDefault() }
  // 回车 = 进这一关，和点底部那颗按钮是同一件事
  if (e.key === 'Enter') { enter(); e.preventDefault() }
}
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))

/* ---------------- 站牌与轨道 ----------------
 * 站牌是真实 DOM（标题长度不一、窗口宽窄不定），所以连线不能拿百分比硬算：
 * 每次布局变化后量一遍每个圆环的圆心，再按「同行横线 / 换行竖线 / 同列直下」连线。
 * 线从圆心出发、被圆环盖住中段，看起来就是一根穿站而过的轨道。
 */
const mapEl = ref<HTMLElement | null>(null)
const discEls = ref<HTMLElement[]>([])
const box = ref({ w: 0, h: 0 })
interface Dot { cx: number; cy: number }
const dots = ref<Dot[]>([])
const cols = ref(3)
let ro: ResizeObserver | null = null

/**
 * 一行放几站：先按宽度定上限（站牌再窄就压到一起了——一格没有 118px，
 * 标题就会折成三行以上、高度不可控），再在「行数最少」的前提下挑最后一行最满的列数，
 * 一样满取大列数。不能只按「空位最少」挑：一列排下去永远零空位，会把地图排成一条竖线。
 *
 * 上限按宽度算而不是写死档位：宽屏时 2 关就该并成一行（一行读完最省事），
 * 9 关在 1048px 里放得下 8 格，自然折成两行；窗口一窄上限跟着降，布局自己收拢。
 */
const MIN_CELL = 118
function pickCols(n: number, w: number) {
  if (n <= 0) return 1
  const cap = Math.min(n, Math.max(1, Math.floor((w - 8) / MIN_CELL)))
  let best = cap
  let bestRows = Number.POSITIVE_INFINITY
  let bestWaste = Number.POSITIVE_INFINITY
  for (let c = cap; c >= 1; c--) {
    const rows = Math.ceil(n / c)
    const waste = rows * c - n
    if (rows < bestRows || (rows === bestRows && waste < bestWaste)) {
      best = c
      bestRows = rows
      bestWaste = waste
    }
  }
  return best
}

/** 第 i 站在网格里的行列：偶数行左→右，奇数行右→左（编号仍按顺序走，读起来是折回来） */
function cellOf(i: number) {
  const per = cols.value
  const row = Math.floor(i / per)
  const k = i % per
  return { row: row + 1, col: (row % 2 === 0 ? k : per - 1 - k) + 1 }
}

function setDisc(el: Element | null, i: number) {
  if (el) discEls.value[i] = el as HTMLElement
}

function measure() {
  const host = mapEl.value
  if (!host) return
  const n = levels.value.length
  const w = host.clientWidth
  // 切页/隐藏的瞬间宽度是 0：这时候算列数会得到 1 列，布局一变再算又变回来，
  // 来回抖几轮就是死循环（真实踩过：整页卡死，CDP 的 evaluate 都不再回话）
  if (w < 120) return
  const next = pickCols(n, w)
  if (next !== cols.value) {
    cols.value = next
    queue()
    return
  }
  box.value = { w, h: host.clientHeight }
  const hr = host.getBoundingClientRect()
  dots.value = discEls.value.slice(0, n).map((el) => {
    const r = (el ?? host).getBoundingClientRect()
    return { cx: r.left - hr.left + r.width / 2, cy: r.top - hr.top + r.height / 2 }
  })
  // 站牌还没全部挂上（第一帧常见）：下一帧再量一次，最多试三回，别跟自己的布局死磕
  if (dots.value.length !== n || discEls.value.length < n) {
    if (tries++ < 3) queue()
  } else {
    tries = 0
  }
}

/** 量尺寸一律走 rAF 合并：ResizeObserver 自己改样式 → 再触发自己，是这类页面的经典死循环 */
let raf = 0
let tries = 0
function queue() {
  if (raf) return
  raf = requestAnimationFrame(() => { raf = 0; measure() })
}

/** 线末端离圆心留这一截：圆环半径 23，线端藏在圆环边缘下，别戳到数字上 */
const ARR = 24

/** 相邻两列的圆心距；只有一列时给一个够用的默认值 */
function colWidth() {
  const dx = Math.abs((dots.value[1]?.cx ?? 0) - (dots.value[0]?.cx ?? 0))
  return dx > 40 ? dx : 240
}

/**
 * 换行那一站的折返线走到列外侧的哪一列。
 * 不能直接从圆心往下——站牌标题就挂在圆环下面，竖线会从字上擦过去。
 * 也不能走出画布：贴边时收回来，宁可窄一点也别被裁掉。
 */
function turnX(i: number) {
  const a = dots.value[i]
  if (!a) return 0
  const dir = Math.floor(i / cols.value) % 2 === 0 ? 1 : -1
  return Math.min(box.value.w - 26, Math.max(26, a.cx + dir * (colWidth() / 2 + 16)))
}

function segD(i: number) {
  const a = dots.value[i]
  const b = dots.value[i + 1]
  if (!a || !b) return ''
  const rowA = Math.floor(i / cols.value)
  const rowB = Math.floor((i + 1) / cols.value)
  if (rowA === rowB) {
    const x = b.cx > a.cx ? b.cx - ARR : b.cx + ARR
    return `M ${a.cx.toFixed(1)} ${a.cy.toFixed(1)} H ${x.toFixed(1)}`
  }
  // 折返行正好落在上一行末站的正下方（5 列排 6 站就会出现）：直接竖着连下去，
  // 再往外绕一圈会画成一只耳朵，跟「继续往下走」的语义相反
  if (Math.abs(a.cx - b.cx) < 4) {
    return `M ${a.cx.toFixed(1)} ${a.cy.toFixed(1)} V ${(b.cy - ARR).toFixed(1)}`
  }
  const dir = rowA % 2 === 0 ? 1 : -1
  const outX = turnX(i)
  const R = 18
  const endX = b.cx - dir * ARR
  return [
    `M ${a.cx.toFixed(1)} ${a.cy.toFixed(1)}`,
    `H ${(outX - dir * R).toFixed(1)}`,
    `Q ${outX.toFixed(1)} ${a.cy.toFixed(1)} ${outX.toFixed(1)} ${(a.cy + R).toFixed(1)}`,
    `V ${(b.cy - R).toFixed(1)}`,
    `Q ${outX.toFixed(1)} ${b.cy.toFixed(1)} ${(outX - dir * R).toFixed(1)} ${b.cy.toFixed(1)}`,
    `H ${endX.toFixed(1)}`
  ].join(' ')
}

/**
 * 不画箭头：一条蛇形轨道已经说清了先后——线只连相邻两站，换行处只往外侧折一次，
 * 走完／当前／没到的三段颜色不同。再加箭头是给一条本就有方向的线额外补方向，
 * 反而每段都多一个实心三角要跟站牌抢注意力。
 */

/**
 * 路的尽头：最后一站之后再画一小截虚线 + 一个空心圈，表示「到此为止」。
 * 蛇形排法里最后一行的方向取决于行数奇偶，所以尾巴跟着拐。
 */
const tail = computed(() => {
  const last = dots.value[dots.value.length - 1]
  if (!last || !levels.value.length) return null
  const rows = Math.ceil(levels.value.length / cols.value)
  const dir = (rows - 1) % 2 === 0 ? 1 : -1
  const x0 = last.cx + dir * (ARR + 5)
  const x1 = x0 + dir * 22
  return { d: `M ${x0.toFixed(1)} ${last.cy.toFixed(1)} H ${x1.toFixed(1)}`, x: x1, y: last.cy }
})

const segs = computed(() => {
  const out: { d: string; state: 'st-done' | 'st-current' | 'st-todo' }[] = []
  for (let i = 0; i < levels.value.length - 1; i++) {
    out.push({ d: segD(i), state: stateOf(levels.value[i].index, levels.value[i].done) })
  }
  return out
})

function startObserver() {
  ro?.disconnect()
  const host = mapEl.value
  if (!host) return
  ro = new ResizeObserver(() => queue())
  ro.observe(host)
  for (const el of discEls.value) if (el) ro.observe(el)
}

watch(levels, async () => {
  discEls.value = []
  dots.value = []
  await nextTick()
  measure()
  startObserver()
})

onMounted(async () => {
  await load()
  await nextTick()
  measure()
  startObserver()
  window.addEventListener('resize', queue)
})

onActivated(async () => {
  // 从关卡页回来：进度可能变了（刚过了一步），静默重读一次，地图上的实线要跟着往前走。
  // 不能走会闪 loading 的那条路——回来时整页白一下，比不刷新还难受
  if (loaded.value) await load(true)
  if (mapEl.value) {
    await nextTick()
    measure()
  }
})
onBeforeUnmount(() => {
  ro?.disconnect()
  ro = null
  if (raf) { cancelAnimationFrame(raf); raf = 0 }
  window.removeEventListener('resize', queue)
})
</script>

<template>
  <div class="hwp">
    <header class="hud">
      <button class="hud-back" type="button" title="回手写代码列表（Esc）" @click="back">
        <Icon name="arrowLeft" :size="15" />
        <span>手写代码</span>
      </button>

      <template v-if="detail">
        <div class="hud-t">
          <h1>{{ detail.title }}</h1>
          <p v-if="detail.source">出自 {{ detail.source }}</p>
        </div>
        <span class="grow" />
        <span class="pill" :class="detail.difficulty >= 5 ? 'bad' : detail.difficulty === 4 ? 'warn' : 'info'">
          {{ DIFF_LABEL[detail.difficulty] || `难度 ${detail.difficulty}` }}
        </span>
        <div class="hud-prog" :title="`已完成 ${doneCount} / ${detail.levelCount} 关`">
          <b class="num">{{ doneCount }}</b><span class="faint num">/ {{ detail.levelCount }} 关</span>
          <div class="bar accent"><i :style="{ width: `${pct()}%` }" /></div>
        </div>
      </template>
      <span v-else-if="loading" class="hud-t"><p class="faint">读取关卡…</p></span>
    </header>

    <div v-if="loading" class="board">
      <div class="skeleton" style="height:220px;border-radius:var(--r-lg)" />
    </div>

    <div v-else-if="error || !detail" class="board">
      <div class="empty card error">
        <span class="ic"><Icon name="alert" :size="26" /></span>
        <span class="t">这道题打不开</span>
        <span class="d">{{ error }}</span>
        <span class="cta">
          <button class="btn" @click="retry"><Icon name="refresh" :size="14" /> 重试</button>
          <button class="btn ghost" @click="back"><Icon name="arrowLeft" :size="14" /> 回手写代码</button>
        </span>
      </div>
    </div>

    <template v-else>
      <div class="board">
        <!-- 左栏：这一关的情报。地图回答「往哪走」，这里回答「这一关做什么」 -->
        <aside v-if="picked" class="intel">
          <div class="intel-top">
            <span class="intel-n num">{{ pad(picked.index) }}</span>
            <span class="intel-st" :class="stateOf(picked.index, picked.done)">
              {{ STATE_TEXT[stateOf(picked.index, picked.done)] }}
            </span>
          </div>
          <h2 class="intel-t">{{ picked.title }}</h2>
          <p v-if="picked.summary" class="intel-s">{{ picked.summary }}</p>
          <p v-if="!picked.unlocked" class="intel-lock">
            <Icon name="lock" :size="11" /> 前一关还没过，先看；动手要等解锁
          </p>

          <!-- 动笔之前不另开一页：门就在这一栏，推开右栏讲，读完退回地图 -->
          <button
            v-if="prelude" type="button" class="pre-open" :class="{ on: preOpen }"
            :aria-expanded="preOpen" @click="preOpen = !preOpen"
          >
            <span class="pre-open-ic"><Icon name="brain" :size="14" /></span>
            <span class="pre-open-b">
              <b>动笔之前 · 先看它怎么坏</b>
              <em>{{ prelude.question }}</em>
            </span>
            <Icon name="chevronDown" :size="13" :class="['pre-open-ar', { flip: preOpen }]" />
          </button>

          <div v-if="picked.steps.length" class="intel-sec">
            <div class="intel-sec-h">
              <h4>要动手的 {{ picked.steps.length }} 步</h4>
              <p v-if="picked.stepCount" class="steps-prog">
                已过 <b>{{ picked.doneSteps }}</b> / {{ picked.stepCount }} 步
              </p>
            </div>
            <ol class="steps">
              <li v-for="(s, i) in picked.steps" :key="i">
                <span class="step-n num">{{ i + 1 }}</span>
                <span class="step-t">{{ s }}</span>
              </li>
            </ol>
          </div>

          <div v-if="picked.nodes.length" class="intel-sec">
            <h4>对着图谱里的</h4>
            <button
              v-for="n in picked.nodes" :key="n.id"
              class="node" type="button" :title="`在图谱里看：${n.title}`"
              @click="openNode(n.id)"
            >
              <Icon name="graph" :size="13" />
              <span class="node-t">{{ n.title }}</span>
              <Icon name="arrowRight" :size="12" />
            </button>
          </div>
        </aside>

        <!-- 右栏：默认是「路」；点左栏那颗，这一栏就地换成讲解，内容换位置不换页面 -->
        <main class="map-zone">
          <template v-if="preOpen && prelude">
            <div class="pre-bar">
              <button type="button" class="pre-back" @click="preOpen = false">
                <Icon name="arrowLeft" :size="13" /> 回地图
              </button>
              <span class="pre-kicker">动笔之前 · 先看它怎么坏</span>
            </div>

            <article class="pre">
              <h3 class="pre-q">{{ prelude.question }}</h3>

              <div class="pre-scene">
                <pre class="pre-code"><code>{{ prelude.scene.code }}</code></pre>
                <aside class="pre-side">
                  <div class="pre-side-k">{{ prelude.scene.title ?? '同一时刻，两个地方' }}</div>
                  <div
                    v-for="r in prelude.scene.view" :key="r.label"
                    class="pre-row" :class="{ stale: r.stale }"
                  >
                    <span class="pre-lb">{{ r.label }}</span>
                    <span class="pre-vl">{{ r.value }}</span>
                    <span v-if="r.stale" class="pre-tag">{{ r.tag ?? '没跟上' }}</span>
                  </div>
                  <p v-if="prelude.scene.note" class="pre-note">{{ prelude.scene.note }}</p>
                </aside>
              </div>

              <div class="pre-ask">
                <span class="pre-ask-h">先别往下看，想十秒</span>
                <ol>
                  <li v-for="(a, i) in prelude.ask" :key="i">{{ a }}</li>
                </ol>
              </div>

              <details class="pre-fold">
                <summary>想过了 → {{ prelude.route ?? '这条路怎么一步步走到这一关的做法' }}</summary>
                <ol class="pre-approach">
                  <li v-for="(p, i) in prelude.approach" :key="i">
                    <b>{{ p.idea }}</b>
                    <p>{{ p.flaw }}</p>
                  </li>
                </ol>
                <p class="pre-land">{{ prelude.landing }}</p>
              </details>

              <details v-if="thinking.length" class="pre-fold">
                <summary>我当时真实的思考过程（{{ thinking.length }} 段）</summary>
                <article v-for="(t, i) in thinking" :key="i" class="pre-think">
                  <h4>{{ t.title }}</h4>
                  <div class="pre-md" v-html="md(t.md)" />
                </article>
              </details>
            </article>
          </template>

          <template v-else>
            <div class="road-head">
              <p v-if="detail.tagline" class="road-tag">{{ detail.tagline }}</p>
              <div v-if="detail.tags.length" class="road-tags">
                <span
                  v-for="t in detail.tags" :key="t.id"
                  class="pill" :class="t.kind === 'stack' ? 'purple' : 'cyan'"
                >{{ t.label }}</span>
              </div>
            </div>

            <div class="stage">
              <div ref="mapEl" class="map">
                <svg class="rail" :viewBox="`0 0 ${box.w} ${box.h}`" aria-hidden="true">
                  <path v-for="(s, idx) in segs" :key="`bed-${idx}`" :d="s.d" class="bed" :class="s.state" />
                  <path v-for="(s, idx) in segs" :key="idx" :d="s.d" class="seg" :class="s.state" />
                  <g v-if="tail" class="tail">
                    <path :d="tail.d" />
                    <circle :cx="tail.x" :cy="tail.y" r="3.5" />
                  </g>
                </svg>

                <div class="stops" :style="{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }">
                  <button
                    v-for="(lv, i) in levels" :key="lv.id"
                    class="stop" :class="[stateOf(lv.index, lv.done), { picked: i === sel }]"
                    :style="{ gridRow: cellOf(i).row, gridColumn: cellOf(i).col }"
                    type="button"
                    :title="`${pad(lv.index)} ${lv.title}`"
                    @click="pick(i)"
                  >
                    <!-- ref 必须挂在圆环上：button 还包着标题，中心比圆心低，轨道会从圆环下方穿过去 -->
                    <span class="disc" :ref="(el) => setDisc(el as Element | null, i)">
                      <span class="disc-n num">{{ pad(lv.index) }}</span>
                      <span v-if="lv.done" class="disc-ok"><Icon name="check" :size="10" /></span>
                    </span>
                    <span class="stop-t">{{ lv.title }}</span>
                  </button>
                </div>

                <p v-if="!levels.length" class="map-empty card">
                  <Icon name="layers" :size="22" />
                  <span>这道题的关卡还没编出来。</span>
                </p>
              </div>

              <p v-if="levels.length" class="map-hint">
                <Icon name="info" :size="12" />点站牌换左栏的情报，回车直接进这一关
              </p>
            </div>
          </template>
        </main>
      </div>

      <!-- 动作条：读前情读到哪都不用往回滚去找那颗按钮 -->
      <footer v-if="picked" class="act">
        <div class="act-in">
          <span class="act-now">
            <span class="act-n num">{{ pad(picked.index) }}</span>
            <span class="act-t">{{ picked.title }}</span>
          </span>
          <span class="act-hint">写代码、跑测试都在那一关里；中途退出会留着草稿和进度。</span>
          <button v-if="canRedo && picked.unlocked" class="act-redo" type="button" :disabled="redoing" @click="redo">
            <Icon name="refresh" :size="12" />
            <span>从第 1 步重新练</span>
          </button>
          <button class="act-go" type="button" :disabled="!canEnter" @click="enter">
            <Icon :name="picked.done ? 'check' : 'arrowRight'" :size="15" />
            <span>{{ enterText }}</span>
          </button>
        </div>
      </footer>
    </template>
  </div>
</template>

<style scoped>
/* 这一页自己就是滚动容器：返回条才能 sticky 在内容之上，动作条才能 sticky 在内容之下 */
.hwp { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column }

/* ---------- 顶部返回条 ---------- */
.hud {
  position: sticky; top: 0; z-index: 4;
  display: flex; align-items: center; gap: var(--sp-3);
  padding: var(--sp-3) var(--sp-6);
  background: var(--bg);
  border-bottom: 1px solid var(--border);
  box-shadow: 0 8px 12px -12px color-mix(in oklab, #000 30%, transparent);
  min-height: 56px;
  flex: 0 0 auto;
}
.hud-back {
  display: inline-flex; align-items: center; gap: 5px; flex: 0 0 auto;
  padding: 6px 10px 6px 8px; border-radius: var(--r-md);
  border: 1px solid var(--border); background: var(--surface);
  color: var(--text-dim); font: inherit; font-size: var(--fs-sm); font-weight: 550; cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out);
}
.hud-back:hover { background: var(--surface-2); color: var(--text); border-color: var(--border-2) }
.hud-t { min-width: 0; display: grid; gap: 1px }
.hud-t h1 { margin: 0; font-size: var(--fs-lg); font-weight: 650; letter-spacing: -.01em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis }
.hud-t p { margin: 0; font-size: var(--fs-xs); color: var(--text-dim) }
.hud-prog { display: flex; align-items: center; gap: 6px; flex: 0 0 auto; width: 150px }
.hud-prog b { font-size: var(--fs-base) }
.hud-prog .bar { flex: 1 1 auto; height: 5px }
.hud-prog .num { flex: 0 0 auto }

/* ---------- 正文：一条宽度，从上往下读 ---------- */
.board {
  flex: 1 0 auto;
  width: 100%;
  max-width: 1180px;
  margin-inline: auto;
  padding: var(--sp-4) var(--sp-6) var(--sp-5);
  display: grid;
  grid-template-columns: minmax(0, 322px) minmax(0, 1fr);
  gap: var(--sp-6);
  align-items: stretch;
}

/* ---------- 这一题：一句目标 + 标签 ---------- */
.road { display: flex; flex-direction: column; gap: var(--sp-3); min-width: 0 }
.road-head { display: flex; align-items: center; gap: var(--sp-3); flex-wrap: wrap }
.road-tag { margin: 0; font-size: var(--fs-sm); line-height: var(--lh-snug); color: var(--text-dim); min-width: 0 }
.road-tags { display: flex; flex-wrap: wrap; gap: 4px; margin-left: auto }

/* ---------- 地图：一条穿站而过的轨道 ---------- */
/* 「路」这一层吃满右栏的剩余高度，把地图和它下面那行提示当成一整块放在正中：
   原来地图贴顶、提示贴着动作条，两关的题中间空出半屏，看着像画到一半停了。
   用 safe center：九关折成两行、或窗口变窄被压扁时，宁可贴顶也不从上面裁掉一截。 */
.stage {
  flex: 1 1 auto; min-height: 0;
  display: flex; flex-direction: column; justify-content: safe center; gap: var(--sp-3);
}
.map { position: relative; min-width: 0; padding: var(--sp-2) 0 }
/* 极淡的方格纸：让站牌浮在「地图」上，而不是浮在空白里；四周渐隐，不切边 */
.map::before {
  content: ''; position: absolute; inset: 0; pointer-events: none;
  background-image: radial-gradient(circle, var(--border) 1.2px, transparent 1.2px);
  background-size: 24px 24px;
  background-position: 8px 8px;
  -webkit-mask-image: radial-gradient(ellipse 78% 66% at 50% 50%, #000 32%, transparent 100%);
  mask-image: radial-gradient(ellipse 78% 66% at 50% 50%, #000 32%, transparent 100%);
  opacity: .9;
}

.rail { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; overflow: visible }
.seg { fill: none; stroke-width: 5; stroke-linecap: round; stroke-linejoin: round }
.seg.st-todo { stroke: color-mix(in oklab, var(--text-faint) 70%, transparent); stroke-dasharray: 1 11 }
/* 当前这一段不再做「无限流动」：它是无限动画，会让整页的合成层一直重绘，
   和页面进入动画撞在一起时整页文字会变浅（见 App.vue 里 view-in 那条）。
   点线本身就够表达「正在走」——虚线间距比走完的实线松散，状态已经很清楚了。 */
.seg.st-current { stroke: color-mix(in oklab, var(--accent) 82%, transparent); stroke-dasharray: 2 12 }
.seg.st-done { stroke: color-mix(in oklab, var(--ok) 85%, transparent) }
/* 走过的路带一点光：地图上「已经到过哪儿」不用文字说 */
.seg.st-done, .seg.st-current { filter: drop-shadow(0 0 5px color-mix(in oklab, var(--accent) 30%, transparent)) }

/* 路基：同一条线下面压一条更宽的淡色带，路才有厚度，不像用直尺画的一条线 */
.bed { fill: none; stroke-width: 14; stroke-linecap: round; stroke-linejoin: round; opacity: .08 }
.bed.st-done { stroke: var(--ok) }
.bed.st-current { stroke: var(--accent); opacity: .1 }
.bed.st-todo { stroke: var(--text-faint) }

.tail path { fill: none; stroke: color-mix(in oklab, var(--text-faint) 70%, transparent); stroke-width: 2; stroke-dasharray: 2 6 }
.tail circle { fill: var(--bg); stroke: color-mix(in oklab, var(--text-faint) 85%, transparent); stroke-width: 2 }

/* 站牌：圆环 + 标题。行距是轨道的竖线长度，别压到 2×圆环以内 */
.stops { position: relative; display: grid; row-gap: 56px; align-items: start }
.stop {
  display: grid; justify-items: center; gap: 8px;
  padding: 0; border: 0; background: none; font: inherit; color: inherit; cursor: pointer;
  min-width: 0;
}
.disc {
  position: relative; display: grid; place-items: center;
  width: 46px; height: 46px; border-radius: 50%;

  border: 2px solid color-mix(in oklab, var(--text-faint) 82%, transparent);
  background: linear-gradient(180deg, var(--surface-2), var(--bg));
  box-shadow: inset 0 1px 0 color-mix(in oklab, #fff 45%, transparent), 0 2px 5px color-mix(in oklab, #000 9%, transparent);
  color: var(--text-faint);
  transition: transform var(--dur-fast) var(--ease-out), border-color var(--dur-fast) var(--ease-out),
    background-color var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out);
}
.disc-n { font-size: 12.5px; font-weight: 650; letter-spacing: .02em; line-height: 1 }
.disc-ok {
  position: absolute; right: -3px; top: -3px;
  display: grid; place-items: center; width: 15px; height: 15px; border-radius: 50%;
  background: var(--ok); color: #fff;
}

.stop.st-current .disc {
  transform: scale(1.1);
  border-color: var(--accent);
  background: linear-gradient(180deg, color-mix(in oklab, var(--accent) 92%, #fff), var(--accent));
  color: #fff;
  box-shadow: 0 0 0 5px color-mix(in oklab, var(--accent) 14%, transparent);
}
/* 「当前」是放大的蓝圈加一圈光，不做呼吸脉冲：那又是一个无限动画。
   一页里挂两个无限动画（虚线流动 + 光晕脉冲），和页面进入动画叠在一起就会把整页文字合成淡。 */
.stop.st-done .disc { border-color: color-mix(in oklab, var(--ok) 55%, transparent); color: var(--ok) }

/* 正在读前情的那一站：外圈再来一道细环，和「当前关」区分开。
   用 outline 不用 box-shadow——当前站有 box-shadow 光环，两者会互相盖掉 */
.stop.picked .disc { outline: 2px solid var(--text); outline-offset: 3px }
.stop:hover:not(.st-current) .disc { transform: translateY(-2px) }

/* 标题固定两行的高度：各站标题一长一短，行高跟着变，地图就会在切关时整体挪位。
   留够两行的空格，宁可有空白，也不要让地图跳 */
.stop-t {
  font-size: 12px; line-height: 1.45; text-align: center; color: var(--text-dim);
  height: calc(2 * 1.45 * 12px);
  max-width: 132px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
.stop.st-current .stop-t, .stop.picked .stop-t { color: var(--text); font-weight: 560 }
.stop.st-todo .stop-t { color: color-mix(in oklab, var(--text-dim) 88%, transparent) }

.map-empty { display: flex; align-items: center; gap: var(--sp-2); padding: var(--sp-4); color: var(--text-dim) }

/* ---------- 左栏：这一关的情报 ---------- */
.intel {
  min-width: 0;
  display: flex; flex-direction: column; gap: var(--sp-3);
  padding: var(--sp-4);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  /* 右栏很长时，情报留在手边；它自己的高度不会超过一屏 */
  position: sticky;
  top: calc(var(--sp-4) + 56px);
  align-self: start;
}
.intel-top { display: flex; align-items: center; gap: 9px }
.intel-n { font-size: 26px; font-weight: 700; line-height: 1; letter-spacing: -.02em }
.intel-st {
  font-size: 10.5px; font-weight: 600; letter-spacing: .02em;
  padding: 2px 7px; border-radius: var(--r-pill);
  color: var(--text-faint); background: var(--surface-2);
}
.intel-st.st-current { color: var(--accent); background: color-mix(in oklab, var(--accent) 12%, transparent) }
.intel-st.st-done { color: var(--ok); background: color-mix(in oklab, var(--ok) 12%, transparent) }
.intel-t { margin: 0; font-size: var(--fs-xl); font-weight: 660; line-height: var(--lh-tight); letter-spacing: -.02em }
.intel-s { margin: 0; font-size: var(--fs-sm); line-height: var(--lh-loose); color: var(--text-dim) }
.intel-lock {
  display: flex; align-items: center; gap: 4px; margin: 0;
  font-size: 11.5px; color: var(--text-faint);
}
.intel-sec { display: flex; flex-direction: column; gap: 6px; padding-top: var(--sp-3); border-top: 1px solid var(--border) }
.intel-sec-h { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap }
.intel-sec h4 { margin: 0; font-size: 11px; font-weight: 650; letter-spacing: .05em; color: var(--text-faint) }
.intel-sec .steps { gap: 2px }
.intel-sec .step-t { line-height: 1.75 }

/* 动笔之前的入口：一整块可点，右侧箭头开合；它只是一扇门，不摊内容 */
.pre-open {
  display: grid; grid-template-columns: 26px minmax(0, 1fr) 14px;
  align-items: center; gap: 8px;
  width: 100%; padding: var(--sp-2) var(--sp-2) var(--sp-2) 6px;
  border: 1px solid var(--border);
  border-left: 2px solid var(--accent);
  border-radius: var(--r-md);
  background: color-mix(in oklab, var(--accent) 6%, var(--surface));
  color: var(--text); font: inherit; text-align: left; cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-out), border-color var(--dur-fast) var(--ease-out);
}
.pre-open:hover { background: color-mix(in oklab, var(--accent) 11%, var(--surface)) }
.pre-open.on { background: color-mix(in oklab, var(--accent) 14%, var(--surface)) }
.pre-open-ic {
  display: grid; place-items: center; width: 24px; height: 24px; border-radius: 50%;
  color: var(--accent); background: color-mix(in oklab, var(--accent) 14%, transparent);
}
.pre-open-b { display: flex; flex-direction: column; gap: 1px; min-width: 0 }
.pre-open-b b { font-size: var(--fs-sm); font-weight: 650 }
.pre-open-b em {
  font-style: normal; font-size: 11.5px; line-height: 1.5; color: var(--text-dim);
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
.pre-open-ar { color: var(--text-faint); transition: transform var(--dur-fast) var(--ease-out) }
.pre-open-ar.flip { transform: rotate(180deg) }

/* ---------- 右栏 ---------- */
.map-zone {
  min-width: 0;
  display: flex; flex-direction: column; gap: var(--sp-3);
  /* 讲解铺在这一栏里，宽度由右栏决定、不由窗口决定：窗口 1204 时右栏只剩 610，
     代码块和右边那张对照卡会被压成一条——按容器宽度换行，别按视口断点猜 */
  container-type: inline-size;
}

/* 地图下面一行小字：告诉人这一屏怎么用，不占地方 */
.map-hint {
  display: flex; align-items: center; justify-content: center; gap: 5px;
  margin: 0; font-size: 11.5px; color: var(--text-faint);
}
.pre-bar { display: flex; align-items: center; gap: var(--sp-3); min-height: 30px }
.pre-back {
  display: inline-flex; align-items: center; gap: 4px;
  padding: 4px 9px 4px 7px; border-radius: var(--r-pill);
  border: 1px solid var(--border); background: var(--surface);
  color: var(--text-dim); font: inherit; font-size: 11.5px; cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out);
}
.pre-back:hover { background: var(--surface-2); color: var(--text) }

/* ---------- 动笔之前（前情） ---------- */
.pre { display: flex; flex-direction: column; gap: var(--sp-4); min-width: 0 }
.pre-kicker {
  margin: 0; font-size: var(--fs-xs); font-weight: 600; letter-spacing: .02em; color: var(--accent);
}
.pre-q {
  margin: 0; max-width: 940px;
  font-size: var(--fs-xl); font-weight: 650; letter-spacing: -.3px; line-height: var(--lh-snug);
}
/* 坏掉这件事必须同屏看见：上下排的话，人得先滚一下才对比得出来 */
.pre-scene {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(0, .8fr);
  gap: var(--sp-3);
  align-items: start;
}
/* 容器查询得写在基础规则后面：两条同权重，谁在后面谁说了算。
   先写的那版被下面的两列规则盖掉了，右栏 600 宽时代码块还是横向滚。 */
@container (max-width: 720px) {
  .pre-scene { grid-template-columns: minmax(0, 1fr) }
}
.pre-code {
  margin: 0;
  padding: var(--sp-3) var(--sp-4);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  font-family: var(--mono);
  font-size: 12.5px;
  line-height: 1.72;
  color: var(--text);
  overflow-x: auto;
  white-space: pre;
  tab-size: 2;
}
.pre-side {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  padding: var(--sp-3) var(--sp-4);
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
}
.pre-side-k { font-size: var(--fs-xs); color: var(--text-faint) }
.pre-row {
  display: flex;
  align-items: baseline;
  gap: var(--sp-2);
  font-family: var(--mono);
  font-size: 12.5px;
}
.pre-lb { flex: 1 1 auto; min-width: 0; color: var(--text-dim); overflow: hidden; text-overflow: ellipsis }
.pre-vl { flex: none; font-weight: 600; font-variant-numeric: tabular-nums; color: var(--text) }
.pre-row.stale .pre-vl { color: var(--bad) }
.pre-tag {
  flex: none;
  font-family: var(--font);
  font-size: 10px;
  font-weight: 600;
  color: var(--bad);
  background: color-mix(in oklab, var(--bad) 10%, var(--surface));
  border-radius: var(--r-pill);
  padding: 1px 6px;
}
.pre-note { margin: var(--sp-1) 0 0; font-size: var(--fs-sm); line-height: var(--lh-snug); color: var(--text-dim) }

.pre-ask {
  border-left: 2px solid var(--accent);
  padding: 2px 0 2px var(--sp-3);
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.pre-ask-h { font-size: var(--fs-xs); font-weight: 600; color: var(--accent) }
.pre-ask ol { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 2px }
.pre-ask li { font-size: var(--fs-base); line-height: var(--lh-snug); color: var(--text) }

/* 答案默认收起：先让人自己想，展开也还是就地长出来，不弹窗、不跳走 */
.pre-fold {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  padding: 0 var(--sp-4);
  flex: none;
}
.pre-fold > summary {
  cursor: pointer;
  padding: var(--sp-3) 0;
  font-size: var(--fs-sm);
  font-weight: 600;
  color: var(--text-dim);
  list-style: none;
}
.pre-fold > summary::-webkit-details-marker { display: none }
.pre-fold > summary::before { content: '▸'; display: inline-block; width: 14px; color: var(--text-faint) }
.pre-fold[open] > summary::before { content: '▾' }
.pre-fold[open] > summary { color: var(--text); border-bottom: 1px solid var(--border) }
.pre-approach { margin: 0; padding: var(--sp-3) 0 var(--sp-3) 18px; display: flex; flex-direction: column; gap: var(--sp-3) }
.pre-approach li { font-size: var(--fs-base); line-height: var(--lh-snug) }
.pre-approach b { font-weight: 600; color: var(--text) }
.pre-approach p { margin: 3px 0 0; color: var(--text-dim) }
.pre-land {
  margin: 0 0 var(--sp-3);
  padding: var(--sp-2) var(--sp-3);
  background: var(--surface-2);
  border-radius: var(--r-sm);
  font-size: var(--fs-sm);
  color: var(--text);
}
.pre-think { padding: var(--sp-3) 0; border-bottom: 1px dashed var(--border) }
.pre-think:last-child { border-bottom: 0 }
.pre-think h4 { margin: 0 0 var(--sp-1); font-size: var(--fs-sm); font-weight: 650; color: var(--text) }
.pre-md { font-size: var(--fs-sm); line-height: var(--lh-loose); color: var(--text-dim) }
.pre-md :deep(p) { margin: 0 0 var(--sp-2) }
.pre-md :deep(code) {
  font-family: var(--mono); font-size: 12px;
  background: var(--surface-2); padding: 1px 4px; border-radius: 4px;
}
.pre-md :deep(pre) {
  background: var(--surface-2); padding: var(--sp-2) var(--sp-3);
  border-radius: var(--r-sm); overflow-x: auto;
}
.pre-md :deep(table) { border-collapse: collapse; font-size: var(--fs-xs) }
.pre-md :deep(th), .pre-md :deep(td) { border: 1px solid var(--border); padding: 3px 7px; text-align: left }

.pre-none {
  margin: 0; padding-top: var(--sp-4); border-top: 1px solid var(--border);
  font-size: var(--fs-sm); color: var(--text-faint);
}

/* ---------- 要动手的几步 ---------- */
.steps { list-style: none; margin: 0; padding: 0; display: grid; gap: 7px; max-width: 720px }
.steps li { display: grid; grid-template-columns: 18px 1fr; gap: 7px; align-items: start }
.step-n {
  font-size: 10.5px; font-weight: 650; color: var(--text-faint);
  line-height: 1.9; text-align: center;
}
.step-t { font-size: var(--fs-sm); line-height: 1.9; color: var(--text-dim) }

.node {
  display: flex; align-items: center; gap: 6px; width: 100%; min-width: 0;
  padding: 4px 9px; border-radius: var(--r-md);
  border: 1px solid var(--border); background: var(--surface);
  color: var(--text-dim); font: inherit; font-size: 12px; cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out);
}
.node:hover { background: var(--surface-2); color: var(--text); border-color: var(--border-2) }

/* ---------- 底部动作条 ---------- */
/* 读前情读到哪都看得见那颗按钮：绕回页面顶部找入口，是把「开始」变成一个要记住的位置 */
.act {
  position: sticky; bottom: 0; z-index: 3;
  margin-top: auto;
  padding: var(--sp-2) 0;
  background: var(--bg);
  border-top: 1px solid var(--border);
  box-shadow: 0 -10px 16px -12px color-mix(in oklab, #000 22%, transparent);
  flex: 0 0 auto;
}
.act-in {
  width: 100%; max-width: 1120px; margin-inline: auto;
  padding-inline: var(--sp-6);
  display: flex; align-items: center; gap: var(--sp-3);
  min-height: 40px;
}
.act-now { display: flex; align-items: baseline; gap: 8px; min-width: 0; flex: 1 1 auto }
.act-n { font-size: 12px; font-weight: 650; color: var(--text-faint) }
.act-t {
  min-width: 0; font-size: var(--fs-sm); font-weight: 560; color: var(--text-dim);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.act-hint {
  flex: 0 1 auto; min-width: 0; font-size: 11.5px; line-height: 1.5; color: var(--text-faint);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.act-redo {
  display: inline-flex; align-items: center; gap: 5px; flex: 0 0 auto;
  padding: 4px 8px; border: 0; background: none;
  color: var(--text-dim); font: inherit; font-size: 12px; cursor: pointer;
}
.act-redo:hover:not(:disabled) { color: var(--text); text-decoration: underline; text-underline-offset: 3px }
.act-redo:disabled { opacity: .45; cursor: not-allowed }
.act-go {
  display: inline-flex; align-items: center; justify-content: center; gap: 7px; flex: 0 0 auto;
  padding: 10px 18px; border-radius: var(--r-md);
  border: 1px solid transparent; background: var(--accent); color: #fff;
  font: inherit; font-size: 13.5px; font-weight: 600; cursor: pointer;
  transition: filter var(--dur-fast) var(--ease-out), transform var(--dur-fast) var(--ease-out);
}
.act-go:hover:not(:disabled) { filter: brightness(1.06); transform: translateY(-1px) }
.act-go:active:not(:disabled) { transform: translateY(0) }
.act-go:disabled {
  background: var(--surface-2); color: var(--text-faint);
  border-color: var(--border); cursor: not-allowed;
}

/* ---------- 自适应 ---------- */
@media (max-width: 1180px) {
  .act-hint { display: none }
}
@media (max-width: 1080px) {
  .board { grid-template-columns: minmax(0, 1fr); gap: var(--sp-4) }
  .intel { position: static }
}
@media (max-width: 980px) {
  .board { padding-inline: var(--sp-4) }
  .act-in { padding-inline: var(--sp-4) }
  .hud { padding-inline: var(--sp-4) }
  .pre-scene { grid-template-columns: minmax(0, 1fr) }
  .stop-t { max-width: 112px }
}
@media (max-width: 640px) {
  .act-now { display: none }
}
</style>