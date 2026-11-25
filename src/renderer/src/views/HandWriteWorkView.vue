<script setup lang="ts">
/**
 * 手写代码 · 工作台（bot 陪练）。
 *
 * 这一页替换掉原来的「关卡地图 → 通电台」两步。布局是刻意的：
 *
 *   左上 编辑器 —— 他写代码的地方，唯一的输入口；行号槽同时是断点槽
 *   左下 运行响应 —— 跑 bot 给的场景（红绿），或者调试时看每一步的变量
 *   右侧 bot —— 只给场景、只指出哪儿崩、只讲知识点，不给实现
 *
 * 三块的关系是「同一个循环」：写 → 跑 / 单步 → 看结果 → 追问 → 拿到新场景 → 再写。
 * 所以左边的运行按钮和右边的场景卡片跑的是同一个引擎，结果也进同一个面板：
 * 如果两处各跑各的，用户会分不清「刚才那个红是哪儿来的」。
 *
 * 没有关卡、没有「通过」：这一版故意不设检查点。bot 判断「够不够」，
 * 用户自己决定什么时候算写完。进度不再存在项目闯关里。
 */
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import CodeEditor from '../components/CodeEditor.vue'
import Icon from '../components/Icon.vue'
import DockBar from '../components/DockBar.vue'
import DockHandles from '../components/DockHandles.vue'
import { useDock } from '../composables/useDock'
import { toast } from '../lib/ui'
import { ipc } from '../lib/ipc'
import { renderCoachMd, unb64Utf8 } from '../lib/coach-md'
import { diagnoseSyntax } from '@shared/code-diagnose.mjs'
import { js_beautify } from 'js-beautify/js/lib/beautify.js'
import type { CoachDeltaEvent, CoachMsg, CoachRun, CoachSession, CoachState, DebugPos, DebugSession } from '@shared/api'
import type { EndpointConfig } from '@shared/types'

type SyntaxDiag = NonNullable<ReturnType<typeof diagnoseSyntax>>

const route = useRoute()
const router = useRouter()
const id = computed(() => String(route.params.id ?? ''))

/**
 * 题面里的词不认识时，唯一有意义的动作是去看考点，不是在这里硬猜。
 * 图谱已经支持 /graph?node=<id> 直接进关系聚焦模式（GraphView 读 route.query.node），
 * 这里只负责跳转，不复制任何讲解内容——一份知识只有一个出处。
 */
function openNode(nodeId: string) {
  if (!nodeId) return
  void router.push({ path: '/graph', query: { node: nodeId } })
}

/**
 * 节点标题很长（「Cookie、Web Storage 与 IndexedDB：容量、生命周期与并发」），
 * 标签里只留冒号前的部分，超长再截；完整标题放在 title 上。
 */
function shortNode(t: string): string {
  const head = String(t ?? '').split(/[：:]/)[0].trim()
  // 32 字以内整句显示（「Cookie、Web Storage 与 IndexedDB」是 31 个字符，
  // 截到 13 会变成「Cookie、Web S…」，比不显示还难认）；更长的才省略。
  return head.length > 32 ? `${head.slice(0, 31)}…` : head
}

const loading = ref(true)
const error = ref('')
const session = ref<CoachSession | null>(null)
const code = ref('')
const driver = ref('')
/**
 * 运行脚本编辑器。
 *
 * 脚本从来不是 bot 的专利：他完全可以自己写断言、自己造输入。
 * 编辑态单独放在一个 ref 里，因为「正在敲」和「跑的那份」必须分开——
 * 边敲边覆盖 driver 会让上一次的结果和这次的文本对不上。
 */
const scriptOpen = ref(false)
const scriptDraft = ref('')
const msgs = ref<CoachMsg[]>([])
const state = ref<CoachState>({ tried: [], found: [], next: '' })
const run = ref<CoachRun | null>(null)
const syntax = ref<SyntaxDiag | null>(null)
const draft = ref('')
/**
 * 输入框随内容长高：他经常一口气敲好几行（贴报错、描述场景），
 * 固定两行会让他靠鼠标拖内部滚动条找自己刚写的话。
 * 上限 8 行左右，超过就内部滚动——再高会把对话区挤没。
 */
const composerRef = ref<HTMLTextAreaElement | null>(null)
const COMPOSER_MAX = 196
function autoGrowComposer() {
  const el = composerRef.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, COMPOSER_MAX)}px`
}
watch(draft, () => { void nextTick(autoGrowComposer) })
const asking = ref(false)
const running = ref(false)
const resetArm = ref(false)
const tab = ref<'cases' | 'out' | 'debug'>('cases')

/* ---------------- 用时（这道题坐了多久） ---------------- */
/**
 * 一道题不再分关卡，界面量的是「我在这上面花了多久」。
 * 口径是「真正开着这一页的时间」：进页面就开始算，切走/最小化停算，每 30 秒落一次库。
 * 不做「开始/结束两个时间戳相减」——那样他关掉页面去吃饭，时间还算在里面。
 */
const elapsedBase = ref(0)   // 库里已累计（含本次已落库的部分）
const elapsedLive = ref(0)   // 界面上要显示的：已累计 + 本次还没落库的
let flushedAt = 0
let elapsedTimer: ReturnType<typeof setInterval> | null = null

function flushElapsed() {
  if (!flushedAt) return
  const now = Date.now()
  const delta = now - flushedAt
  flushedAt = now
  if (delta < 1000 || !id.value) return
  void ipc.handwrite.coachElapsed(id.value, delta)
    .then((r) => { elapsedBase.value = r.elapsedMs })
    .catch(() => { /* 计时落库失败不该打断做题，下次 flush 会补上 */ })
}

function startElapsed() {
  if (elapsedTimer) clearInterval(elapsedTimer)
  flushedAt = Date.now()
  elapsedTimer = setInterval(() => {
    if (document.visibilityState === 'hidden') return
    elapsedLive.value = elapsedBase.value + (Date.now() - flushedAt)
    // 每 30 秒落一次：页面崩溃/强杀也不至于把整段时间丢掉
    if (Date.now() - flushedAt > 30000) flushElapsed()
  }, 1000)
  elapsedLive.value = elapsedBase.value
}

function stopElapsed() {
  flushElapsed()
  flushedAt = 0
  if (elapsedTimer) { clearInterval(elapsedTimer); elapsedTimer = null }
  elapsedLive.value = elapsedBase.value
}

/** 秒表写法：不到 10 分钟显示 分:秒，再长显示 时:分 —— 一眼知道大概坐多久 */
const elapsedText = computed(() => {
  const s = Math.floor(elapsedLive.value / 1000)
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}:${String(s % 60).padStart(2, '0')}`
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
})

/* ---------------- 通过状态（写成了就记下来，外部列表也看得到） ---------------- */
const passedAt = ref<string | null>(null)
async function markPassed() {
  try {
    const r = await ipc.handwrite.coachPassed(id.value, true)
    passedAt.value = r.passedAt
  } catch { /* 记不上不影响他继续写 */ }
}

/* ---------------- 停止生成 ---------------- */
/**
 * 他经常话只说了一半就发出去，或者模型答歪了：要能当场停下来。
 * 停止后把原话放回输入框（没被新的内容占着时），他补完直接再发。
 */
const stopping = ref(false)
async function stopAsk() {
  if (!asking.value || stopping.value) return
  stopping.value = true
  try {
    await ipc.handwrite.coachStop(id.value)
  } catch { /* 这一轮可能刚好自己结束了 */ }
  // 不清 asking：等 coachAsk 那个 promise 被拒回来，catch 里统一收尾
}

/* ---------------- 流式输出 / 思考折叠 ---------------- */
/** 正在流式生成的那条占位消息（id 恒为 -1，正式消息回来后整条替换） */
const STREAM_ID = -1
/** 每条教练消息的思考区开合（用户点过就算数；流式中的那条恒开） */
const thinkOpen = reactive<Record<string, boolean>>({})
/** 思考区显示译文还是原文（有译文时默认译文） */
const thinkLang = reactive<Record<string, 'zh' | 'raw'>>({})
let offDelta: (() => void) | null = null
let scrollScheduled = false

/** 流式期间 delta 来得很密：滚底合并到每帧一次，不然滚动条一直抖 */
function scheduleScroll() {
  if (scrollScheduled) return
  scrollScheduled = true
  requestAnimationFrame(() => {
    scrollScheduled = false
    const el = scrollEl.value
    if (el) el.scrollTop = el.scrollHeight
  })
}

function onCoachDelta(e: CoachDeltaEvent) {
  if (e.handwriteId !== id.value) return
  const ph = msgs.value.find((m) => m.id === STREAM_ID)
  if (ph) {
    if (e.kind === 'reason') ph.reasoning = (ph.reasoning ?? '') + (e.delta ?? '')
    else if (e.kind === 'text' || e.kind === 'note') ph.text += e.delta ?? ''
    else if (e.kind === 'reset') { ph.text = ''; ph.reasoning = '' }
    scheduleScroll()
    return
  }
  // reason-zh 到得晚（正文都已落位）：挂在最后一条教练消息上
  if (e.kind === 'reason-zh' && e.delta) {
    for (let i = msgs.value.length - 1; i >= 0; i--) {
      if (msgs.value[i].role === 'coach') { msgs.value[i].reasoningZh = e.delta; break }
    }
  }
}

/** 思考区的开合由用户点 details 决定；流式那条强制展开（正生成的过程不该被折起来） */
function onThinkToggle(m: CoachMsg, ev: Event) {
  if (m.id === STREAM_ID) return
  thinkOpen[String(m.id)] = (ev.target as HTMLDetailsElement).open
}
/** 有译文默认看译文；点小按钮在 原文/译文 之间切 */
function thinkText(m: CoachMsg): string {
  const wantZh = m.reasoningZh && thinkLang[String(m.id)] !== 'raw'
  return String(wantZh ? m.reasoningZh : (m.reasoning ?? ''))
}
function toggleThinkLang(m: CoachMsg) {
  thinkLang[String(m.id)] = thinkLang[String(m.id)] === 'raw' ? 'zh' : 'raw'
}

/* ---------------- 复制 / 删除 / 清空 / 压缩 ---------------- */

/** 复制消息原文（markdown 源码）：对话区虽然可选中，按钮更省事 */
async function copyMsg(m: CoachMsg) {
  try {
    await navigator.clipboard.writeText(m.text)
    toast.ok('已复制 markdown 原文')
  } catch (e: unknown) {
    toast.err(`复制失败：${e instanceof Error ? e.message : String(e)}`)
  }
}

/**
 * 删除单条消息。上下文每轮从库里现读，删掉的自然不计入——
 * 界面和库里同时删，不需要刷新整页。
 */
async function delMsg(m: CoachMsg) {
  if (m.id === STREAM_ID) return
  try {
    await ipc.handwrite.coachDeleteMsg(id.value, m.id)
    msgs.value = msgs.value.filter((x) => x.id !== m.id)
    toast.ok('已删除，这轮不再计入上下文')
  } catch (e: unknown) {
    toast.err(`删除失败：${e instanceof Error ? e.message : String(e)}`)
  }
}

/** 只清对话（代码/状态/断点保留）。两段式确认，和「从头再来」同一套手感 */
const clearArm = ref(false)
async function clearMsgs() {
  if (!clearArm.value) {
    clearArm.value = true
    setTimeout(() => { clearArm.value = false }, 4000)
    return
  }
  clearArm.value = false
  try {
    await ipc.handwrite.coachClearMsgs(id.value)
    await load()
    toast.ok('对话已清空，代码还在')
  } catch (e: unknown) {
    toast.err(`清空失败：${e instanceof Error ? e.message : String(e)}`)
  }
}

/** 压缩上下文：全部历史 → 一次模型摘要。之后对话只带摘要 + 新轮次 */
const compressing = ref(false)
const compressArm = ref(false)
async function compressMsgs() {
  if (!compressArm.value) {
    compressArm.value = true
    setTimeout(() => { compressArm.value = false }, 4000)
    return
  }
  compressArm.value = false
  compressing.value = true
  try {
    const r = await ipc.handwrite.coachCompress(id.value, selectedEndpointId.value || undefined)
    await load()
    toast.ok(r.note ?? `已压缩成 ${r.summary.length} 字摘要，上下文轻了`)
  } catch (e: unknown) {
    toast.err(`压缩失败：${e instanceof Error ? e.message : String(e)}`)
  } finally {
    compressing.value = false
  }
}

/* ---------------- 统计栏（轮数 / 上下文 / 速度 / 缓存） ---------------- */

/** 最近一轮的记账（来自 usage；流式没回 usage 的项显示为空） */
const lastStats = ref<{ inTok: number; outTok: number; cached: number; ms: number; model: string } | null>(null)
/** 会喂给模型的最近对话量：口径与 gateway 一致（中文 ~3 字符/token），按最近 6 轮 + 场景脚本算 */
const ctxTokens = computed(() => {
  const win = msgs.value.filter((m) => m.id !== STREAM_ID).slice(-6)
  const chars = win.reduce((n, m) => n + m.text.length + (m.scenario?.length ?? 0), 0)
  return Math.ceil(chars / 3)
})
/** 对话轮数 = 他发过多少条消息 */
const rounds = computed(() => msgs.value.filter((m) => m.role === 'user').length)
/** 本轮输出速度：outTokens / ms。流式没回 usage 时算不出，显示为空 */
const tokPerSec = computed(() => {
  const s = lastStats.value
  if (!s?.ms || !s.outTok) return null
  return (s.outTok / (s.ms / 1000)).toFixed(1)
})
const cacheHit = computed(() => {
  const s = lastStats.value
  if (!s || s.cached <= 0 || s.inTok <= 0) return null
  return Math.min(100, Math.round((s.cached / s.inTok) * 100))
})

/* ---------------- 三块可以独立飞出去看 ---------------- */
/**
 * 需求原话：「让这三个模块可以脱离客户端展示，允许用户全屏并且上下左右改变宽高」。
 * 做法见 composables/useDock：pane 自己 fixed 飞出版面，DOM 不搬，状态不丢。
 * 这里只负责把三块的真实元素交给它量尺寸，并算出「谁出去了」——wbody/wmain 的
 * 排布要跟着塌陷，否则剩下那块会顶着一块空白格。
 */
const paneEd = ref<HTMLElement | null>(null)
const paneResp = ref<HTMLElement | null>(null)
const paneCoach = ref<HTMLElement | null>(null)
const dock = useDock({ ed: paneEd, resp: paneResp, coach: paneCoach })
const outEd = computed(() => !!dock.state.ed?.open)
const outResp = computed(() => !!dock.state.resp?.open)
const outCoach = computed(() => !!dock.state.coach?.open)
/** 三块全飞出去了：版面里没有东西可排，给一句「怎么收回来」 */
const allOut = computed(() => outEd.value && outResp.value && outCoach.value)

/* ---------------- 整体脱离窗口：一扇真正的窗口 ---------------- */
/**
 * 原话：「整体可以脱离窗口全屏，而不是只有三个单独脱离——脱离后还离不开窗口」。
 * 上面那套浮层再大，也只是应用窗口客户区里的一块：拖到第二个显示器、贴边分屏、
 * 真·全屏（盖住任务栏和别的程序）全都做不到。要「离开窗口」只能让主进程开一扇
 * BrowserWindow（main/services/detach.ts），把整个路由连同 ?detach=1 交出去。
 *
 * 主窗口这边同时退成一张占位卡片：两个窗口跑同一份草稿会各计一份时长、
 * 各存一份代码，收回时还可能互相覆盖。宁可少一个「两处都在动」的分裂状态。
 */
const standalone = computed(() => route.query.detach === '1')
const poppedOut = ref(false)
const winFull = ref(false)
let offWin: (() => void) | null = null
let offClosed: (() => void) | null = null

function popOut(): void {
  void ipc.win.openDetached(`${route.path}?detach=1`)
    .then((r) => { if (r.open) poppedOut.value = true })
    .catch((e) => toast.err(`弹窗失败：${e instanceof Error ? e.message : String(e)}`))
}
function recall(): void {
  void ipc.win.closeDetached().then(() => { poppedOut.value = false }).catch(() => {})
}
function toggleWinFull(): void {
  void ipc.win.toggleFullscreen().then((s) => { winFull.value = s.fullscreen }).catch(() => {})
}

/** 弹出去的那一刻停表，收回再继续：两处同时跑秒表，时长会翻倍记进库 */
watch(poppedOut, (v) => {
  if (v) stopElapsed()
  else if (document.visibilityState === 'visible') startElapsed()
})

/** 独立窗是系统窗口，全屏之后没有浏览器那条「Esc 自动退出」；这里自己补上 */
function onStandaloneKey(e: KeyboardEvent): void {
  if (!standalone.value) return
  const anyDock = !!(dock.state.ed?.open || dock.state.resp?.open || dock.state.coach?.open)
  const esc = e.key === 'Escape' && winFull.value && !document.fullscreenElement && !anyDock
  if (e.key !== 'F11' && !esc) return
  e.preventDefault()
  toggleWinFull()
}

/* ---------------- archify 交互图形：占位槽 → 主进程渲染 → iframe ---------------- */

/** 渲染结果按 JSON 内容缓存：同一段图（流式重渲染、翻旧消息）不再重复调引擎 */
const archifyResults = reactive<Record<string, { html?: string; error?: string; file?: string; note?: string }>>({})
const archifyPending = new Set<string>()

function archifyKey(slot: Element): string {
  return `${slot.getAttribute('data-atype')}|${slot.getAttribute('data-json')?.slice(0, 96) ?? ''}|${slot.getAttribute('data-json')?.length ?? 0}`
}

/** 扫占位槽：流式那条（data-stream）跳过——半截 JSON 渲染必然失败，还白花一次修复调用 */
function scanArchify() {
  for (const slot of Array.from(document.querySelectorAll('.archify-slot[data-done=""]'))) {
    if (slot.closest('[data-stream]')) continue
    slot.setAttribute('data-done', '1')
    const k = archifyKey(slot)
    const r = archifyResults[k]
    if (r) { fillArchify(slot, r); continue }
    if (archifyPending.has(k)) continue
    archifyPending.add(k)
    const type = (slot.getAttribute('data-atype') === 'sequence' ? 'sequence' : 'workflow') as 'workflow' | 'sequence'
    const json = unb64Utf8(slot.getAttribute('data-json') ?? '')
    void ipc.handwrite.archifyRender(id.value, type, json, selectedEndpointId.value || undefined)
      .then((res) => {
        archifyResults[k] = res.ok ? { html: res.html, file: res.file, note: res.note } : { error: res.note ?? '渲染失败' }
      })
      .catch((e: unknown) => { archifyResults[k] = { error: e instanceof Error ? e.message : String(e) } })
      .finally(() => { archifyPending.delete(k); void nextTick(scanArchify) })
  }
}

/** 把结果填进占位槽：成功换 iframe，失败回落成代码块 + 一行原因 */
function fillArchify(slot: Element, r: { html?: string; error?: string; file?: string; note?: string }) {
  const body = slot.querySelector('.archify-body')
  if (!body) return
  if (r.html) {
    const frame = document.createElement('iframe')
    frame.className = 'archify-frame'
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin')
    frame.srcdoc = r.html
    body.replaceChildren(frame)
    const head = slot.querySelector('.archify-head')
    if (head && r.file) {
      const open = document.createElement('button')
      open.type = 'button'
      open.className = 'archify-open'
      open.textContent = '新窗口打开'
      open.addEventListener('click', () => { void ipc.app.openExternal(r.file!) })
      head.appendChild(open)
    }
    return
  }
  // 失败回落：图渲染不出来就把原 JSON 原样摆回来，别让内容凭空消失
  const err = document.createElement('div')
  err.className = 'archify-err'
  err.textContent = r.note ?? r.error ?? '渲染失败'
  const pre = document.createElement('pre')
  pre.className = 'archify-fallback'
  try { pre.textContent = unb64Utf8(slot.getAttribute('data-json') ?? '') } catch { pre.textContent = '(JSON 读取失败)' }
  body.replaceChildren(err, pre)
}

/** 消息渲染完（新消息、流式推进、删除）都扫一遍；data-stream 挡住流式那条 */
watch(() => `${msgs.value.length}|${msgs.value.at(-1)?.text.length ?? 0}|${msgs.value.at(-1)?.scenario?.length ?? 0}`, () => {
  void nextTick(scanArchify)
})

/** 教练 markdown 里的外链：Electron 里导航会整窗跳走，一律交给系统浏览器 */
function onMdClick(e: MouseEvent) {
  const a = (e.target as HTMLElement).closest?.('a')
  if (!a) return
  e.preventDefault()
  const href = a.getAttribute('href') ?? ''
  if (/^https?:\/\//.test(href)) void ipc.app.openExternal(href)
}

/* ---------------- 调试：会话式单步（浏览器调试手感） ---------------- */
/**
 * 点「调试」= 停在他的代码第 1 行；之后每点一次「下一步」才真正执行一行，
 * 变量面板跟着这一帧实时变（主进程的 V8 调试会话保活）。
 * 「继续」= 放开跑到结束。「停止」= 销毁会话。
 */
const dbg = ref<DebugSession | null>(null)
const dbgBusy = ref(false)
/** 用户点了几次「下一步」：计数在界面侧，主进程只交当前帧 */
const dbgSteps = ref(0)
/** 走过的行（界面侧攒）：淡色标记「执行过」，当前行才是亮色 */
const hitUser = ref(new Set<number>())
const hitDriver = ref(new Set<number>())

const curPos = computed(() => dbg.value?.pos ?? null)

/** 编辑器里高亮哪一行：只有当前帧落在用户代码里才标 */
const activeLine = computed(() => (curPos.value?.file === 'user' ? curPos.value.line : null))

/** 两栏代码的行数组（执行高亮用） */
const codeLines = computed(() => String(code.value ?? '').split('\n'))
const driverLines = computed(() => String(driver.value ?? '').split('\n'))

/** 调试状态一句话：停在哪份代码第几行、在哪个函数里、走了几步 */
const dbgStatus = computed(() => {
  const d = dbg.value
  const p = curPos.value
  if (!d) return ''
  // 起调试失败：note 就是给用户看的诊断（语法错 / 没有可单步的代码），原样亮出来
  if (!d.ok) return d.note
  if (d.error) return d.error.file === 'driver' ? `场景脚本第 ${d.error.line} 行抛了错` : `你的代码第 ${d.error.line} 行抛了错`
  if (d.done) return p ? `停在第 ${p.line} 行 · 执行已结束 · 走了 ${dbgSteps.value} 步` : `执行已结束 · 走了 ${dbgSteps.value} 步`
  if (!p) return d.note || '没有停住的一帧'
  const where = p.file === 'driver' ? `场景脚本第 ${p.line} 行` : `你的代码第 ${p.line} 行`
  const fn = p.fn && !['顶层代码', '场景脚本'].includes(p.fn) ? ` · ${p.fn}()` : ''
  return `停在 ${where}${fn} · 走了 ${dbgSteps.value} 步`
})

const dbgCanStep = computed(() => !!dbg.value && !dbg.value.done && !!curPos.value && !dbgBusy.value)

/** 记一帧「执行过」：走过的行淡色标记 */
function markHit(p: DebugPos | null) {
  if (!p) return
  if (p.file === 'user') { const s = new Set(hitUser.value); s.add(p.line); hitUser.value = s }
  else { const s = new Set(hitDriver.value); s.add(p.line); hitDriver.value = s }
}

/** 关掉调试：界面清掉，主进程销毁窗口（窗口真的在跑代码，不能留着） */
async function stopDebug() {
  dbg.value = null
  dbgSteps.value = 0
  hitUser.value = new Set()
  hitDriver.value = new Set()
  try { await ipc.handwrite.debugStop(id.value) } catch { /* 会话已经没了也一样 */ }
}

async function startDebug() {
  if (dbgBusy.value || !profile.value) return
  dbgBusy.value = true
  try {
    const d = await ipc.handwrite.debugStart(id.value, code.value, driver.value)
    dbg.value = d
    dbgSteps.value = 0
    hitUser.value = new Set()
    hitDriver.value = new Set()
    if (!d.ok) {
      toast.err(d.note || '调试没起来')
      return
    }
    markHit(d.pos)
    tab.value = 'debug'
    if (d.note) toast.info(d.note)
  } catch (e: unknown) {
    toast.err(`调试没起来：${e instanceof Error ? e.message : String(e)}`)
  } finally {
    dbgBusy.value = false
  }
}

/** 下一步：真正执行一行（点一下走一下，代码是在动的） */
async function stepOnce() {
  if (!dbgCanStep.value) return
  dbgBusy.value = true
  try {
    const d = await ipc.handwrite.debugStep(id.value)
    dbg.value = d
    dbgSteps.value += 1
    markHit(d.pos)
    if (!d.ok) toast.err(d.note || '这一步没走成')
    else if (d.note) toast.info(d.note)
  } catch (e: unknown) {
    toast.err(`这一步没走成：${e instanceof Error ? e.message : String(e)}`)
  } finally {
    dbgBusy.value = false
  }
}

/** 继续：放开跑到结束（或抛错） */
async function skipRun() {
  if (!dbgCanStep.value) return
  dbgBusy.value = true
  try {
    const d = await ipc.handwrite.debugSkip(id.value)
    dbg.value = d
    markHit(d.pos)
    if (d.error) toast.err(d.error.message)
    else if (d.note) toast.info(d.note)
    else toast.ok('跑完了')
  } catch (e: unknown) {
    toast.err(`没跑完：${e instanceof Error ? e.message : String(e)}`)
  } finally {
    dbgBusy.value = false
  }
}

/**
 * 悬停取值：编辑器里鼠标下的表达式交给主进程，对暂停帧求值。
 * 快照里已有的名字（编辑器组件先查 hoverVars）根本不会走到这里；
 * 属性链（loop.macros）才走这一趟 IPC。失败静默——悬停是顺手的事，
 * 取不到就不浮，不能为一个提示弹错误打断人。
 */
async function inspectExpr(expr: string) {
  try {
    return await ipc.handwrite.debugInspect(id.value, expr)
  } catch {
    return { ok: false, value: '', note: '' }
  }
}
/** 可选的模型端点（只在对话头下拉里用；这条对话真正走哪个由 selectedEndpointId 决定） */
const endpoints = ref<EndpointConfig[]>([])
/** 这道题指定的端点；空串 = 跟随设置里的路由 */
const selectedEndpointId = ref('')
/** 跟随设置时，路由实际指向谁（显示成「跟随设置（本地 qwen）」） */
const routeLabel = ref('')
/** 上一次回复是降级来的 → 顶部挂一条细提示，用户才知道「现在不是主力模型在说话」 */
const fallbackNote = ref('')

const modelLabel = computed(() => {
  const ep = endpoints.value.find((e) => e.id === selectedEndpointId.value)
  if (ep) return shortLabel(ep)
  return routeLabel.value ? `跟随设置（${routeLabel.value}）` : '还没配模型'
})
const modelOptions = computed(() => [
  { label: `跟随设置${routeLabel.value ? `（${routeLabel.value}）` : ''}`, value: '' },
  ...endpoints.value.map((e) => ({ label: tagLabel(e), value: e.id }))
])

const scrollEl = ref<HTMLElement | null>(null)
const editorRef = ref<InstanceType<typeof CodeEditor> | null>(null)

const profile = computed(() => session.value?.profile ?? null)

/* ---------------- 加载 ---------------- */

async function load() {
  loading.value = true
  error.value = ''
  try {
    const s = await ipc.handwrite.coachOpen(id.value)
    if (!s) {
      error.value = '这道题还没有配工作台契约（content/handwrite 里的 coach 段）'
      return
    }
    session.value = s
    code.value = s.code
    driver.value = s.driver
    msgs.value = s.msgs
    state.value = s.state
    run.value = s.lastRun
    dbg.value = null
    elapsedBase.value = s.elapsedMs ?? 0
    elapsedLive.value = elapsedBase.value
    passedAt.value = s.passedAt ?? null
    // 这道题上次选的模型；没有就用上次全局的选择，再没有才跟随设置
    selectedEndpointId.value = s.endpointId ?? ''
    // 打开时先扫一遍：上次留下的代码里要是有语法错，进来就看得见，不用等跑一次
    syntax.value = diagnoseSyntax(s.code)
  } catch (e: unknown) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
  // 骨架撤掉之后消息才挂进 DOM，这时候的 scrollHeight 才是真的——落底必须放在这里
  void scrollBottom()
  sanitizeEndpoint()
}

/** 端点标签：去掉括号里的营销后缀（「免费离线」之类），界面只留模型名 */
function shortLabel(ep: EndpointConfig) {
  return (ep.label || ep.model || '未命名').replace(/（.*?）/g, '').trim()
}
/** 名字里已经带「本地/在线」就不再重复贴 */
function tagLabel(ep: EndpointConfig) {
  const label = shortLabel(ep)
  const kind = ep.local ? '本地' : '在线'
  return label.includes(kind) ? label : `${label} · ${kind}`
}

/** 对话头下拉：这条对话走哪个端点。空 = 跟随设置里的路由 */
async function chooseModel(v: string) {
  selectedEndpointId.value = v
  try {
    await ipc.handwrite.coachModel(id.value, v || null)
    toast.ok(v ? `这道题改用「${modelOptions.value.find((o) => o.value === v)?.label ?? v}」` : '这道题回到跟随设置')
  } catch (e: unknown) {
    toast.err(`没存上：${e instanceof Error ? e.message : String(e)}`)
  }
}

/** 聊天的副标题显示「现在是谁在回话」：读设置里的端点列表 + 路由实际指向 */
async function loadModelLabel() {
  try {
    const s = await ipc.settings.all()
    endpoints.value = (s.endpoints ?? []).filter((e) => e.enabled !== false)
    const rid = s.routing?.strongEndpointId
    const ep = endpoints.value.find((e) => e.id === rid) ?? endpoints.value.find((e) => e.role === 'strong')
    routeLabel.value = ep ? tagLabel(ep) : '还没配模型'
  } catch { routeLabel.value = '' }
  sanitizeEndpoint()
}

/**
 * 存下的端点可能已经在设置里被删掉/停用了。跨题沿用会让这种失效放大到每一道新题
 * （每道新题都带着一个死 id 去请求），所以打开时校验一次：
 * 指向不存在的端点就退回「跟随设置」，并把库里那条记录也改回去。
 */
function sanitizeEndpoint() {
  const cur = selectedEndpointId.value
  if (!cur || !endpoints.value.length) return
  if (endpoints.value.some((e) => e.id === cur)) return
  selectedEndpointId.value = ''
  void ipc.handwrite.coachModel(id.value, null).catch(() => {})
  toast.info('上次用的模型已经不在设置里了，这道题回到跟随设置')
}

/* ---------------- 编辑器：实时语法 + 自动保存 ---------------- */

/**
 * 排版配置，对齐仓库自己的代码风格：2 空格、单引号由他原样保留、
 * 不加行尾空行、空行最多连两个（他爱用空行分段，但不该一段三十行）。
 *
 * wrap_line_length 给 0：不按窗口宽度硬折行。折出来的续行在等宽编辑器里
 * 会被行号槽当成新的一行，断言报错的行号就对不上他看到的行。
 */
const BEAUTIFY_OPTS: Record<string, unknown> = {
  indent_size: 2,
  indent_char: ' ',
  preserve_newlines: true,
  max_preserve_newlines: 2,
  brace_style: 'collapse',
  end_with_newline: false,
  space_in_paren: false,
  space_before_conditional: true,
  break_chained_methods: false,
  keep_array_indentation: false,
  indent_empty_lines: false,
  wrap_line_length: 0,
  unescape_strings: false,
  comma_first: false
}

/**
 * 整理排版。
 *
 * 用 js-beautify 而不是 prettier：手写题里他常常写到一半——`parseDOM(domStr){` 这种
 * 类方法片段单独摆在顶层，prettier 会直接抛「Missing semicolon」一个字都不给；
 * beautify 是 token 级排版，语法还不完整也能把括号层级和缩进撸顺，这正是这个场景要的。
 *
 * 回写走 CodeEditor.replaceAll：保留滚动位置与光标行，并把旧的折叠状态作废
 * （折叠按行号记，文本一换就会盖到别的代码上）。
 */
function formatCode() {
  const src = code.value
  if (!src.trim()) { toast.info('先写点代码，再格式化'); return }
  let out = ''
  try {
    out = js_beautify(src.replace(/\r\n?/g, '\n'), BEAUTIFY_OPTS)
  } catch (e: unknown) {
    toast.err(`格式化失败：${e instanceof Error ? e.message : String(e)}`)
    return
  }
  // 已经排好了就不动：别让「格式化」变成一个无意义的改动点，也别无谓触发一次保存
  if (out.trimEnd() === src.trimEnd()) { toast.info('排版已经是整齐的'); return }
  editorRef.value?.replaceAll(out)
  toast.ok('已格式化')
}

let syntaxTimer: ReturnType<typeof setTimeout> | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null

watch(code, (v) => {
  // 语法检查走本地扫描（不加 IPC）：要的是「打字时就红」，等一次往返就慢了
  if (syntaxTimer) clearTimeout(syntaxTimer)
  syntaxTimer = setTimeout(() => { syntax.value = diagnoseSyntax(v) }, 220)
  // 保存走防抖：每敲一个字发一次 IPC 没必要，但切走页面时必须已经存下
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => { void ipc.handwrite.coachCode(id.value, v).catch(() => {}) }, 800)
  // 代码一改，调试会话就作废了：窗口销毁，高亮行和变量不能指到错的地方
  if (dbg.value) {
    dbg.value = null
    dbgSteps.value = 0
    hitUser.value = new Set()
    hitDriver.value = new Set()
    void ipc.handwrite.debugStop(id.value).catch(() => {})
  }
})

const marks = computed(() => {
  const out: { line: number; kind?: 'err' | 'warn' }[] = []
  if (syntax.value?.line) out.push({ line: syntax.value.line, kind: 'err' })
  const at = run.value?.error?.line
  if (at && !out.some((m) => m.line === at)) out.push({ line: at, kind: 'err' })
  return out
})

const syntaxText = computed(() => {
  const s = syntax.value
  if (!s) return ''
  return `${s.line ? `第 ${s.line} 行` : '语法'}：${s.title}`
})

/** 模板里要反复用「这次运行的异常」，单独提一个非空值，省得处处可选链 */
const runError = computed(() => run.value?.error ?? null)

/**
 * 直接标在代码行上的诊断（波浪线 + 行尾气泡）。
 *
 * 用户要求「报错提示直接在代码行提示，而不是展示在下面」：所以凡是能定位到行的错误
 * （语法错、运行时抛错的帧），都走这里；定位不到行的（场景脚本自己抛错）才留在下方面板说明。
 * 语法错优先——代码还没写通之前，上一次运行的错没意义。
 */
const diagnostics = computed(() => {
  const out: { line: number; message: string; fix?: string; kind?: 'err' | 'warn' }[] = []
  const s = syntax.value
  if (s?.line) out.push({ line: s.line, message: s.title, fix: s.fix ?? undefined })
  const e = run.value?.error
  if (e?.line && !out.some((d) => d.line === e.line)) {
    out.push({ line: e.line, message: e.diag?.title ?? e.message, fix: e.diag?.fix })
  }
  return out
})

function jump(line: number) {
  editorRef.value?.focusLine?.(line)
}

/* ---------------- 运行 ---------------- */

async function doRun(script: string) {
  if (running.value) return
  running.value = true
  try {
    /**
     * 用自适应版本：他换了写法（工厂函数改成 class、改了名字）之后，
     * 旧场景脚本会一屏 is not defined。服务端发现场景对不上就当场让 bot 按现在的代码重出一段再跑，
     * 不用他自己再问一遍「按我的代码出场景」。
     */
    const r = await ipc.handwrite.coachRunAdaptive(id.value, code.value, script)
    run.value = r
    // 自动重出过就是新场景，显示这次真正跑的那一段
    driver.value = r.driver || script
    if (scriptOpen.value) scriptDraft.value = driver.value
    if (r.adapted) toast.info(r.adaptNote || '场景跟你的代码对不上，已按你现在的写法重出一段')
    // 换过执行环境要说一声：结果不变但语义变了（真浏览器 vs 纯 JS 沙箱）
    if (r.env === 'browser') toast.info(r.envNote || '这段用到浏览器 API，已切到真实浏览器环境里跑')
    // 有断言结果的轮次默认看「场景」，只有输出时看「输出」——别让人多点一次
    tab.value = r.cases.length ? 'cases' : 'out'
    if (!r.adapted) {
      if (r.bare) toast.ok(r.ms ? `跑完了 · ${r.ms}ms，只执行了顶层` : '跑完了，只执行了顶层')
      else toast.ok(r.ms ? `跑完了 · ${r.ms}ms` : '跑完了')
    }
  } catch (e: unknown) {
    toast.err(`运行失败：${e instanceof Error ? e.message : String(e)}`)
  } finally {
    running.value = false
  }
}

/**
 * 顶部/面板的运行按钮。
 *
 * 没有运行脚本也直接跑：先执行他的代码顶层，至少能看到 console 输出或崩在哪一行。
 * 早先这里会转而「让 bot 先出一段场景」——但那一刻如果 bot 正在回话，
 * ask() 会被 asking 挡住直接 return，界面上就是彻头彻尾的「点了没反应」。
 * 想跑断言，面板里有「运行脚本」可以自己写。
 */
function runNow() {
  if (!code.value.trim()) {
    toast.info('先写点代码，再跑')
    return
  }
  /**
   * 编辑框开着的时候，顶部「运行」必须跑他正在敲的那份，而不是上一次的。
   * 否则「写完没跑、顺手点了运行」会拿旧脚本给出一个看起来对的结果——最坏的一种错。
   */
  if (scriptOpen.value) {
    runScriptDraft()
    return
  }
  void doRun(driver.value)
}

/* ---------------- 运行脚本（自己写） ---------------- */

/** 打开编辑框：用当前真正在跑的那份做底，不凭空清空 */
function openScript() {
  scriptDraft.value = driver.value
  scriptOpen.value = true
}

/**
 * 收起编辑框。
 *
 * 没跑就收起也要留住：他可能先敲两行断言，去右边问一句，再回来接着写。
 * 这里只在内容真的变了时落库，空脚本等于删掉，也照存——下一次运行就回到「只跑顶层」。
 */
function closeScript() {
  scriptOpen.value = false
  if (scriptDraft.value === driver.value) return
  driver.value = scriptDraft.value
  void ipc.handwrite.coachSaveScript(id.value, driver.value).catch(() => { /* 落库失败不挡人，运行时会再存一次 */ })
}

/** 把编辑框里的脚本跑掉：跑完自动收起，把面板让给结果 */
function runScriptDraft() {
  const s = scriptDraft.value
  driver.value = s
  scriptOpen.value = false
  void doRun(s)
}

/* ---------------- 对话 ---------------- */

/**
 * 落到对话最底部。
 *
 * 只滚一帧不够：消息里的场景卡片、代码块、图片是插入后才算出高度的，
 * 一帧之内 scrollHeight 还会长——所以补一次下一帧 + 一次 90ms 后的兜底。
 * 「进页面就停在最后一句」是聊天的基本期待，不能让他自己往下拖。
 */
async function scrollBottom() {
  await nextTick()
  const el = scrollEl.value
  if (!el) return
  el.scrollTop = el.scrollHeight
  requestAnimationFrame(() => { if (el) el.scrollTop = el.scrollHeight })
  setTimeout(() => { if (el) el.scrollTop = el.scrollHeight }, 90)
}

async function ask(text?: string) {
  const q = (text ?? draft.value).trim()
  if (!q || asking.value || !profile.value) return
  draft.value = ''
  // 先把自己的话推进去：等模型期间界面不能像没反应
  msgs.value.push({ id: -Date.now(), role: 'user', text: q, scenario: null, reasoning: null, run: null, at: nowText() })
  // 占位消息：思考/正文随 delta 一点点长出来，正式消息回来后整条替换
  const turnId = Date.now()
  msgs.value.push({ id: STREAM_ID, role: 'coach', text: '', scenario: null, reasoning: '', reasoningZh: null, run: null, at: nowText() })
  asking.value = true
  void scrollBottom()
  try {
    const r = await ipc.handwrite.coachAsk(id.value, q, code.value, driver.value, selectedEndpointId.value || undefined, turnId)
    const i = msgs.value.findIndex((m) => m.id === STREAM_ID)
    if (i >= 0) msgs.value.splice(i, 1, r.msg)
    else msgs.value.push(r.msg)
    // 用户那条占位消息换成库里的真 id：删除消息要按真 id 删，负 id 匹配不到库里的行
    const u = msgs.value.find((m) => m.role === 'user' && m.text === q && m.id < 0)
    if (u && r.userMsgId) u.id = r.userMsgId
    state.value = r.state
    // 记账：这一轮的 token / 速度 / 缓存命中，统计栏显示用
    lastStats.value = { inTok: r.inTokens ?? 0, outTok: r.outTokens ?? 0, cached: r.cachedTokens ?? 0, ms: r.ms, model: r.model }
    // 这次是兜底端点回的：得让用户知道，不然他会以为主力模型突然变笨了
    fallbackNote.value = r.fallbackNote ?? ''
    if (r.fallbackNote) toast.info(r.fallbackNote)
    if (r.msg.scenario) {
      driver.value = r.msg.scenario
      // 编辑框开着的时候也得跟上：否则他手里那份还是旧的，一跑就以为 bot 没给
      if (scriptOpen.value) scriptDraft.value = r.msg.scenario
    }
    if (r.run) {
      run.value = r.run
      tab.value = r.run.cases.length ? 'cases' : 'out'
    }
    // 思考/正文被输出预算截断：话可能说了一半，得让用户知道这不是模型「故意的」
    if (r.truncated) toast.info('这一轮被输出预算截断了，回答或思考可能不完整；再问一次或换个模型都行')
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e)
    fallbackNote.value = ''
    const i = msgs.value.findIndex((m) => m.id === STREAM_ID)
    /**
     * 用户自己按了「停止」：主进程会把这一轮整个丢掉（不落库），
     * 界面也得把两条临时消息撤掉，并把他的原话放回输入框让他补完再发。
     * 注意 Electron 的 invoke 跨进程会丢掉自定义属性（kind 传不过来），只能认文案。
     */
    if (/已停止生成/.test(msg)) {
      if (i >= 0) msgs.value.splice(i, 1)
      const u = msgs.value.findIndex((m) => m.role === 'user' && m.id < 0)
      if (u >= 0) msgs.value.splice(u, 1)
      if (!draft.value.trim()) draft.value = q
      toast.info('已停止。原话放回输入框了，改完再发')
      return
    }
    const errText = `（这次没连上模型：${msg}）\n\n首选端点和备用端点都没回。可以：① 起一下本地模型服务；② 去「设置 → AI 端点」看哪个端点还活着；③ 对话头右上角换个模型再问。代码和对话都还在。`
    if (i >= 0) msgs.value.splice(i, 1, {
      id: -Date.now(), role: 'coach', text: errText, scenario: null, reasoning: null, reasoningZh: null, run: null, at: nowText()
    })
    else msgs.value.push({ id: -Date.now(), role: 'coach', text: errText, scenario: null, reasoning: null, reasoningZh: null, run: null, at: nowText() })
    if (/端点|endpoint/i.test(msg)) toast.err('没连上模型：去「设置」看端点，或换个模型')
  } finally {
    asking.value = false
    stopping.value = false
    void scrollBottom()
  }
}

/** 聊天里那个场景卡片上的「跑这段」 */
function runMsgScenario(m: CoachMsg) {
  if (m.scenario) void doRun(m.scenario)
}

/**
 * 第一次进来、还没聊过：一个按钮代替「我不知道该问什么」。
 * 提问里不带参考接口名——他可能写成了 class 或换了名字，提一个他没写的名字
 * 反而会把场景引到那个名字上去。
 */
function askForScenario() {
  void ask('什么样才算写对了？按我现在的代码给我一个场景，我直接跑。')
}

/* ---------------- 清空 ---------------- */

async function reset() {
  if (!resetArm.value) {
    resetArm.value = true
    setTimeout(() => { resetArm.value = false }, 4000)
    return
  }
  resetArm.value = false
  try {
    await stopDebug()
    await ipc.handwrite.coachReset(id.value)
    await load()
    toast.ok('已经清空，从空壳重新开始')
  } catch (e: unknown) {
    toast.err(`清空失败：${e instanceof Error ? e.message : String(e)}`)
  }
}

/* ---------------- 小工具 ---------------- */

function nowText() {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

function clock(at: string) {
  return at.length >= 16 ? at.slice(11, 16) : ''
}

/**
 * 连续同一个人说话时只有第一条带头像。
 * 间隔用 index - 1 取「上一条是谁」，不做 role 聚组：聚组会把流式那条和它的回答拆开。
 */
function showAvatar(i: number) {
  return i === 0 || msgs.value[i - 1]?.role !== 'coach'
}

/** 正文按 ``` 切成「文字 / 代码」，代码段用等宽块显示（教练讲知识点时会贴小例子） */
function partsOf(text: string) {
  const out: { t: 'text' | 'code'; v: string }[] = []
  const re = /```[a-zA-Z0-9]*\n?([\s\S]*?)```/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    if (m.index > last) out.push({ t: 'text', v: text.slice(last, m.index) })
    out.push({ t: 'code', v: m[1] })
    last = m.index + m[0].length
  }
  if (last < text.length) out.push({ t: 'text', v: text.slice(last) })
  return out.filter((p) => p.v.trim())
}

const greenCount = computed(() => (run.value?.cases ?? []).filter((c) => c.ok).length)
const redCount = computed(() => (run.value?.cases ?? []).filter((c) => !c.ok).length)
/**
 * 跑过没有。
 *
 * 判据就是「有没有一次运行的结果」——早先要求有 error / cases / logs 三者之一，
 * 结果「顶层跑通、但既没输出也没断言」被当成没跑过：点了运行，界面还是那张空态，
 * 看起来跟没反应一模一样。bare（只跑顶层）必须也算跑过。
 */
const hasRun = computed(() => !!run.value)

/**
 * 这一段场景全过了：没有报错、有断言、每一条都绿。
 * 用它是为了两件事——给一次「成果」的反馈（他要的是看见自己写成了），
 * 以及把「这道题通过过」记到外部状态里（列表卡片上要看得到）。
 */
const allGreen = computed(() => {
  const r = run.value
  return !!r && !r.error && r.cases.length > 0 && r.cases.every((c) => c.ok)
})
/** 庆祝动效只在「刚变绿」那一下播，不是每次渲染都播 */
const celebrating = ref(false)
let celebrateTimer: ReturnType<typeof setTimeout> | null = null
watch(allGreen, (v, old) => {
  if (!v || old) return
  celebrating.value = true
  if (celebrateTimer) clearTimeout(celebrateTimer)
  celebrateTimer = setTimeout(() => { celebrating.value = false }, 2800)
  // 写成了这件事要记到外部状态里：列表卡片上要看得到「写成了 · 花多久」
  void markPassed()
})

onMounted(() => {
  void load()
  void loadModelLabel()
  // 主进程的思考/正文增量推送：整个组件生命周期挂着，换题由 handwriteId 过滤
  offDelta = window.forgeEvents.onCoachDelta(onCoachDelta)
  startElapsed()
  document.addEventListener('visibilitychange', onVisibility)
  // 独立窗口的开关/全屏状态：主窗靠它知道「已经弹出去了」，独立窗靠它刷新全屏按钮
  offWin = window.forgeEvents.onWinState((s) => {
    winFull.value = !!s.fullscreen
    if (!standalone.value) poppedOut.value = !!s.open
  })
  offClosed = window.forgeEvents.onDetachClosed(() => { poppedOut.value = false })
  window.addEventListener('keydown', onStandaloneKey)
  // 刷新/重进页面时状态来自主进程，别信本地 ref
  void ipc.win.detachState().then((s) => {
    winFull.value = s.fullscreen
    if (!standalone.value) poppedOut.value = s.open
  }).catch(() => {})
})
// KeepAlive 回来时只在「题目换了」的情况下重载（同一个题不该把对话重新拉一遍）
onActivated(() => {
  if (session.value && session.value.profile.id !== id.value) {
    void stopDebug()
    void load()
  }
  // KeepAlive 会把滚动位置一起留着：从别的页面切回来，停在上次看的地方，
  // 而不是最新那句。这里的期待和首次进入一样——落在底部
  void scrollBottom()
  // 端点列表每次激活都要重拉：去设置里加了新端点/改了路由再切回来，下拉必须跟上。
  // （KeepAlive 复用实例，onMounted 不再跑；这里只刷模型标签，不动对话状态）
  void loadModelLabel()
  // 从别的页面切回来：计时重新开始（上次离开时已经 flush 过，这里不重复累加）
  startElapsed()
})
onDeactivated(() => { stopElapsed() })
onBeforeUnmount(() => {
  if (syntaxTimer) clearTimeout(syntaxTimer)
  if (saveTimer) clearTimeout(saveTimer)
  offDelta?.()
  offDelta = null
  offWin?.()
  offWin = null
  offClosed?.()
  offClosed = null
  window.removeEventListener('keydown', onStandaloneKey)
  document.removeEventListener('visibilitychange', onVisibility)
  stopElapsed()
  // 离开页面：调试窗口必须关（它是真的在跑代码，不能留着）
  void stopDebug()
  // 离开页面立刻落一次盘，不等防抖
  if (session.value) void ipc.handwrite.coachCode(id.value, code.value).catch(() => {})
})

/** 切到别的窗口/最小化时停表：去吃饭的那半小时不算在做题时间里 */
function onVisibility() {
  if (document.visibilityState === 'hidden') stopElapsed()
  else startElapsed()
}
</script>

<template>
  <div class="work">
    <!-- 顶栏：题目。参考接口已撤——题目形状由场景脚本摆出来（运行响应里看得到），
         顶部签名只会暗示「应该长这样」，与他写成 class、换名字都行的定位冲突 -->
    <header class="whead">
      <button v-if="!standalone" class="icon-btn" title="返回列表" aria-label="返回手写题列表" @click="router.back()">
        <Icon name="arrowLeft" :size="16" />
      </button>
      <div class="wtitle">
        <h1>{{ profile?.title ?? '手写代码' }}</h1>
        <p class="wbrief">{{ profile?.brief }}</p>
        <!-- 看不懂题时去哪儿：直接进图谱那一节。不是提示、不是答案，是这题对应的考点 -->
        <div v-if="profile?.nodes?.length" class="wkn" data-qa="work-knowledge">
          <span class="wkn-h"><Icon name="graph" :size="12" /> 考点</span>
          <button
            v-for="n in profile.nodes" :key="n.id" type="button" class="wkn-c"
            :title="`在图谱里看：${n.title}`" @click="openNode(n.id)"
          >
            {{ shortNode(n.title) }}
          </button>
        </div>
      </div>
      <span class="grow" />
      <!-- 没有关卡了，顶栏就交代两件事：坐了多久、写成过没有 -->
      <span class="wtimer" title="在这道题上花的时间（切走/最小化会停表）">
        <Icon name="clock" :size="12" /> {{ elapsedText }}
      </span>
      <span v-if="passedAt" class="wpassed" title="第一次把一段场景跑全绿的时间">
        <Icon name="check" :size="12" /> 写成过
      </span>
      <span v-if="state.tried.length || state.found.length" class="micro faint hidden-sm">
        场景 {{ state.tried.length }} · 指出问题 {{ state.found.length }}
      </span>
      <button class="btn ghost" :class="{ arm: resetArm }" @click="reset">
        <Icon name="refresh" :size="14" /> {{ resetArm ? '再点一次就清空' : '从头再来' }}
      </button>
      <!-- 整体（编辑器 + 运行响应 + Bot）搬进独立窗口：真窗口，能最大化、全屏、拖到别的显示器 -->
      <button
        v-if="!standalone" class="btn ghost" data-qa="detach-open" :disabled="poppedOut"
        title="把整个工作台搬进独立窗口：可最大化、全屏（F11）、拖到任意显示器、四边改宽高"
        @click="popOut"
      >
        <Icon name="external" :size="14" /> {{ poppedOut ? '已在独立窗口' : '独立窗口' }}
      </button>
      <template v-else>
        <button class="btn ghost" data-qa="detach-full" :title="winFull ? '退出全屏（Esc / F11）' : '全屏（F11）'" @click="toggleWinFull">
          <Icon name="fullscreen" :size="14" /> {{ winFull ? '退出全屏' : '全屏' }}
        </button>
        <button class="btn ghost" data-qa="detach-recall" title="关掉这扇独立窗口，回到练习册主窗口" @click="recall">
          <Icon name="close" :size="14" /> 收回主窗口
        </button>
      </template>
    </header>

    <div v-if="loading" class="loading card">载入工作台…</div>
    <div v-else-if="error" class="loading card error">
      <b>工作台没打开</b>
      <span>{{ error }}</span>
      <button class="btn" @click="load">重试</button>
    </div>

    <!-- 已经弹到独立窗口：这边退成一张卡片。两个窗口同时跑同一份工作台，
         秒表会各记一份、代码会各存一份，恢复焦点时还容易互相覆盖 -->
    <div v-else-if="poppedOut" class="popout card">
      <span class="po-ic"><Icon name="external" :size="22" /></span>
      <b>写字台已经在独立窗口里</b>
      <p>
        那边是个真窗口：可以最大化、全屏（<kbd class="kbd">F11</kbd>）、拖到任意显示器，
        四条边也能直接拉宽高。改完关掉那扇窗，这里会自动收回原样。
      </p>
      <div class="po-acts">
        <button class="btn" data-qa="detach-switch" @click="popOut"><Icon name="external" :size="14" /> 切到那扇窗</button>
        <button class="btn ghost" data-qa="detach-back" @click="recall">收回主窗口</button>
      </div>
    </div>

    <div v-else class="wbody" :class="{ 'solo-main': outCoach && !allOut, 'all-out': allOut }">
      <!-- ============ 左：编辑器 + 运行响应 ============ -->
      <section
        class="wmain"
        :class="{ 'solo-resp': outEd && !outResp, 'solo-ed': outResp && !outEd, 'all-out': outEd && outResp }"
      >
        <!-- 飞出去时 Teleport 到 body：pane 的祖先里带着 transform（页面进入动画那层），
             而 transform 一旦在场，position:fixed 就相对它定位——实测整块偏 240/56。
             挂到 body 才是真视口坐标；Teleport 只搬 DOM 节点，组件不重挂载、状态不丢 -->
        <Teleport to="body" :disabled="!outEd">
        <div
          ref="paneEd" class="pane ed"
          :class="{ floating: outEd, maxed: outEd && dock.state.ed?.max }" :style="dock.paneStyle('ed')"
          @pointerdown="outEd && dock.raise('ed')"
        >
          <div class="pane-head" v-on="dock.headEvents('ed')">
            <span class="pane-t">编辑器</span>
            <span v-if="syntaxText" class="syntax-chip" :title="syntax?.fix ?? ''">
              <Icon name="alert" :size="12" /> {{ syntaxText }}
            </span>
            <span v-else class="micro faint ok-chip"><Icon name="check" :size="12" /> 语法没问题</span>
            <span class="grow" />
            <span class="micro faint">Ctrl + Enter 运行</span>
            <button
              class="btn sm ghost" title="把缩进和换行排整齐（Ctrl+Shift+F）"
              @click="formatCode"
            >
              <Icon name="format" :size="12" /> 格式化
            </button>
            <button v-if="!dbg" class="btn sm" :disabled="dbgBusy" title="停在你的代码第一行，之后每点一次「下一步」执行一行，变量跟着变" @click="startDebug">
              <Icon name="bug" :size="12" /> {{ dbgBusy ? '启动中…' : '调试' }}
            </button>
            <DockBar k="ed" />
          </div>

          <!-- 单步控制条：只在调试会话存在时占一行。点一步走一步，代码真的在动 -->
          <div v-if="dbg" class="dbg-bar">
            <span class="dbg-dot" :class="dbg.error ? 'pause' : (dbg.done ? 'done' : 'run')" />
            <span class="dbg-status">{{ dbgStatus }}</span>
            <span class="grow" />
            <button class="btn xs" :disabled="!dbgCanStep" title="执行到下一行（每点一次走一行）" @click="stepOnce">下一步 →</button>
            <button class="btn xs" :disabled="!dbgCanStep" title="放开跑到结束（或抛错）" @click="skipRun">继续 ▷</button>
            <button class="btn xs ghost" title="结束调试，销毁窗口" @click="stopDebug">
              <Icon name="close" :size="11" /> 停止
            </button>
          </div>

          <div class="ed-scroll">
            <CodeEditor
              ref="editorRef"
              v-model="code"
              fill
              :marks="marks"
              :diagnostics="diagnostics"
              :breakpoints="[]"
              :active-line="activeLine"
              :hover-vars="curPos?.vars ?? []"
              :hover-eval="dbg && curPos ? inspectExpr : null"
              @run="runNow"
              @format="formatCode"
            />
          </div>
          <DockHandles k="ed" />
        </div>
        </Teleport>

        <Teleport to="body" :disabled="!outResp">
        <div
          ref="paneResp" class="pane resp"
          :class="{ floating: outResp, maxed: outResp && dock.state.resp?.max }" :style="dock.paneStyle('resp')"
          @pointerdown="outResp && dock.raise('resp')"
        >
          <div class="pane-head" v-on="dock.headEvents('resp')">
            <span class="pane-t">运行响应</span>
            <div class="seg tiny-seg">
              <button type="button" :class="{ on: tab === 'cases' }" @click="tab = 'cases'">
                场景 <span v-if="run?.cases.length" class="n">{{ greenCount }}/{{ run.cases.length }}</span>
              </button>
              <button type="button" :class="{ on: tab === 'out' }" @click="tab = 'out'">
                输出 <span v-if="run?.logs.length" class="n">{{ run.logs.length }}</span>
              </button>
              <button v-if="dbg" type="button" :class="{ on: tab === 'debug' }" @click="tab = 'debug'">
                调试 <span v-if="dbgSteps" class="n">{{ dbgSteps }}</span>
              </button>
            </div>
            <span class="grow" />
            <span v-if="run && tab !== 'debug'" class="micro faint num">{{ run.ms }}ms</span>
            <!-- 脚本入口常驻：它不该只在「空态」出现一次。写的人随时能改，不写的人也不碍事 -->
            <button
              class="btn sm ghost" :class="{ on: scriptOpen }"
              :title="driver.trim() ? '看看 / 改改这次的运行脚本' : '自己写一段运行脚本'"
              @click="scriptOpen ? closeScript() : openScript()"
            >
              <Icon name="code" :size="12" /> 脚本
            </button>
            <button class="btn sm" :disabled="running || !code.trim()" @click="runNow">
              <Icon name="play" :size="12" /> {{ running ? '跑着…' : '运行' }}
            </button>
            <DockBar k="resp" />
          </div>

          <div class="resp-body">
            <!-- 运行脚本编辑器。放最上面：打开它就是为了敲字，结果让位 -->
            <div v-if="scriptOpen" class="script-ed">
              <div class="script-ed-head">
                <b>运行脚本</b>
                <span class="micro faint">跑在你的代码之后，能直接调你声明的变量和函数</span>
              </div>
              <textarea
                v-model="scriptDraft" class="script-ta" spellcheck="false" wrap="off"
                placeholder="check('深拷贝后改原对象，不影响副本', () => {&#10;  const a = { n: 1 }&#10;  const b = deepClone(a)&#10;  a.n = 2&#10;  same(b.n, 1)&#10;})"
                @keydown.ctrl.enter.prevent="runScriptDraft"
              />
              <div class="script-actions">
                <button class="btn sm" :disabled="running" @click="runScriptDraft">
                  <Icon name="play" :size="11" /> 跑这段
                </button>
                <button class="btn sm ghost" @click="closeScript">收起</button>
                <span class="grow" />
                <span class="micro faint">Ctrl + Enter 直接跑</span>
                <button class="btn sm ghost" :disabled="asking" @click="ask('按我现在的代码出一段场景')">让 Bot 写</button>
              </div>
            </div>
            <!-- 全绿横幅：这一段场景他真的扛住了。放在结果最上面，因为它比任何一条断言都重要 -->
            <div v-if="allGreen" class="win" :class="{ burst: celebrating }">
              <span class="win-ic"><Icon name="check" :size="15" /></span>
              <div class="win-body">
                <b>这一段全过了</b>
                <span>{{ run?.cases.length }} 条断言都扛住了——你写的东西按这个场景是通的。</span>
              </div>
              <button class="btn xs ghost" :disabled="asking" @click="ask('我已经过了这一段，再给我一条更刁钻的场景')">
                来条更难的
              </button>
            </div>
            <!-- 庆祝粒子：只在刚变绿那一下播，纯装饰，不接鼠标 -->
            <div v-if="celebrating" class="confetti" aria-hidden="true">
              <i v-for="n in 14" :key="n" :style="{ '--i': n }" />
            </div>
            <!-- 单步调试：你的代码 | 场景脚本 两栏对照，当前帧停在哪一行哪边亮。
                 这是「正在执行」的一帧（主进程的 V8 会话保活），不是录像 -->
            <template v-if="tab === 'debug' && dbg">
              <div class="dbg-wrap">
                <div v-if="dbg.note && !dbg.ok" class="dbg-note"><Icon name="info" :size="12" /> {{ dbg.note }}</div>
                <div v-if="dbg.error" class="errbox dbg-err">
                  <div class="err-t">{{ dbg.error.message }}</div>
                  <p v-if="dbg.error.line" class="err-at">
                    {{ dbg.error.file === 'driver' ? '场景脚本' : '你的代码' }}第 {{ dbg.error.line }} 行附近抛的
                  </p>
                </div>

                <div v-if="!curPos && !dbg.error" class="cases-none">
                  没有停在可检查的一帧——代码可能只有函数声明（声明本身不会逐行执行），或者场景里没有真正调用它。
                </div>

                <template v-else>
                  <!-- 两栏对照：左边是他写的，右边是 bot 给的运行代码。哪边在执行，哪边亮 -->
                  <div class="trace-grid">
                    <section class="trace-code">
                      <h4>你的代码 <span v-if="curPos?.file === 'user'" class="trace-here">← 执行到这里</span></h4>
                      <pre><span
                        v-for="(ln, i) in codeLines" :key="i"
                        class="drv-line" :class="{ act: curPos?.file === 'user' && i + 1 === curPos.line, hit: hitUser.has(i + 1) && !(curPos?.file === 'user' && i + 1 === curPos.line) }"
                      >{{ i + 1 }}  {{ ln }}</span></pre>
                    </section>
                    <section class="trace-code">
                      <h4>场景脚本（运行代码） <span v-if="curPos?.file === 'driver'" class="trace-here">← 执行到这里</span></h4>
                      <pre v-if="driver"><span
                        v-for="(ln, i) in driverLines" :key="i"
                        class="drv-line" :class="{ act: curPos?.file === 'driver' && i + 1 === curPos.line, hit: hitDriver.has(i + 1) && !(curPos?.file === 'driver' && i + 1 === curPos.line) }"
                      >{{ i + 1 }}  {{ ln }}</span></pre>
                      <div v-else class="cases-none">这道题还没有场景脚本——调试只跑你的代码顶层。</div>
                    </section>
                  </div>

                  <div class="dbg-grid">
                    <section class="dbg-sec">
                      <h4>输出 <span class="micro faint">{{ dbg.logs.length }}</span></h4>
                      <div v-if="!dbg.logs.length" class="cases-none">到目前为止没有 console 输出。</div>
                      <div v-for="(l, i) in dbg.logs" :key="i" class="logline" :class="l.level">
                        <span class="lv">{{ l.level }}</span>
                        <span class="tx">{{ l.text }}</span>
                      </div>
                    </section>
                  </div>
                </template>

                <div class="dbg-hint">
                  点「调试」停在你的代码第一行；「下一步」每点一次才真正执行一行；「继续」放开跑到结束。看值像浏览器调试器一样：鼠标悬停在变量上，浮层直接显示它这一帧的值（支持属性链，如 loop.macros）。只支持同步代码：await / Promise 之后的代码不会按行停。
                </div>
              </div>
            </template>

            <!-- 空态：第一次进来这里什么都没有，得告诉他「这里会有什么」，
                 以及最重要的——这里不是只能等 bot -->
            <div v-else-if="!hasRun" class="resp-empty">
              <Icon name="zap" :size="20" />
              <div>
                <b>这里跑的是你的代码 + 一段运行脚本</b>
                <p>
                  点运行会先执行左边代码的顶层，再跑运行脚本：脚本替你造输入、调用你写的入口，把结果和期望摆出来对比。
                  脚本 Bot 能写，你自己也能写——右上角「脚本」随时打开。
                </p>
                <div class="empty-actions">
                  <button class="btn" @click="openScript"><Icon name="code" :size="12" /> 我自己写一段</button>
                  <button class="btn ghost" :disabled="asking" @click="askForScenario">让 Bot 写一段</button>
                  <button class="btn ghost" @click="runNow">只跑代码顶层</button>
                </div>
              </div>
            </div>

            <template v-else>
              <!-- 只跑了顶层（没有运行脚本）：说清楚「这不是失败」，并给一步就能补上 -->
              <div v-if="run?.bare" class="bare-note">
                <Icon name="info" :size="12" />
                <span>这次只执行了你代码的顶层，没有运行脚本，所以没有断言对错。</span>
                <button type="button" :disabled="asking" @click="openScript">写一段运行脚本</button>
                <button type="button" :disabled="asking" @click="askForScenario">让 Bot 写</button>
              </div>

              <!-- 错误位置已经直接标在他的代码行上（波浪线 + 行尾气泡）。这里只说
                   「怎么改」和下一步动作——同一句话在行里和行外各说一遍反而更乱 -->
              <div v-if="runError && runError.line" class="err-actions">
                <p v-if="runError.diag?.fix"><b>怎么改</b> {{ runError.diag.fix }}</p>
                <p v-else-if="runError.diag?.reason" class="err-reason">{{ runError.diag.reason }}</p>
                <!-- 场景过时（他换了写法）：一键让 bot 按现在的代码重出一段 -->
                <p v-if="runError.diag?.adapt" class="err-adapt">
                  <button type="button" :disabled="asking" @click="ask('按我现在的代码重新出一段场景')">按我的代码重出场景</button>
                </p>
                <details v-if="!runError.diag">
                  <summary>V8 的原话</summary>
                  <pre>{{ runError.message }}</pre>
                </details>
              </div>

              <!-- 定位不到行的错误（比如场景脚本自己抛错）：只能在这儿说明 -->
              <div v-else-if="runError" class="errbox">
                <div class="err-t">{{ runError.diag?.title ?? runError.message }}</div>
                <p v-if="runError.diag?.reason" class="err-reason">{{ runError.diag.reason }}</p>
                <p v-if="runError.diag?.fix" class="err-fix"><b>怎么改</b> {{ runError.diag.fix }}</p>
                <p v-if="runError.diag?.adapt" class="err-adapt">
                  <button type="button" :disabled="asking" @click="ask('按我现在的代码重新出一段场景')">按我的代码重出场景</button>
                </p>
                <details v-if="!runError.diag">
                  <summary>V8 的原话</summary>
                  <pre>{{ runError.message }}</pre>
                </details>
              </div>

              <!-- 场景：每条断言一行。绿的也要列出来——「这几种情况都扛住了」和「只剩这一种没过」
                   是两种完全不同的进度感受 -->
              <div v-if="tab === 'cases'" class="cases">
                <div v-if="!run?.cases.length" class="cases-none">
                  {{ run?.bare
                    ? '这次没有运行脚本，所以一条断言也没跑。想验证对错，就自己写一段断言，或者让 Bot 出一段场景。'
                    : run?.error ? '代码没跑起来，断言一条都没执行到。' : '这段场景里没有写断言（same / ok）——只看输出就行。' }}
                </div>
                <div
                  v-for="(c, i) in run?.cases ?? []" :key="i"
                  class="case" :class="{ ok: c.ok, pop: celebrating && c.ok }"
                  :style="celebrating ? { '--d': i } : undefined"
                >
                  <span class="case-ic"><Icon :name="c.ok ? 'check' : 'close'" :size="12" /></span>
                  <div class="case-body">
                    <span class="case-name">{{ c.name }}</span>
                    <span v-if="c.message" class="case-msg">{{ c.message }}</span>
                  </div>
                  <button v-if="c.line" type="button" class="case-line" @click="jump(c.line!)">第 {{ c.line }} 行</button>
                </div>
              </div>

              <!-- 输出：就是 console 的样子。打印的东西原样给，不加工 -->
              <div v-else class="out">
                <div v-if="!run?.logs.length" class="cases-none">
                  {{ run?.bare ? '代码跑完了，顶层没有 console 输出——它可能只声明了函数。' : '这段场景里没有 console 输出。' }}
                </div>
                <div v-for="(l, i) in run?.logs ?? []" :key="i" class="logline" :class="l.level">
                  <span class="lv">{{ l.level }}</span>
                  <span class="tx">{{ l.text }}</span>
                </div>
              </div>

              <!-- 跑的是哪段脚本：材料面板里要能看见，不然「这个结果是哪来的」说不清 -->
              <details v-if="driver" class="drv">
                <summary>这次跑的场景脚本</summary>
                <pre>{{ driver }}</pre>
              </details>
            </template>
          </div>
          <DockHandles k="resp" />
        </div>
        </Teleport>
      </section>

      <!-- ============ 右：bot ============ -->
      <Teleport to="body" :disabled="!outCoach">
      <aside
        ref="paneCoach" class="pane coach"
        :class="{ floating: outCoach, maxed: outCoach && dock.state.coach?.max }" :style="dock.paneStyle('coach')"
        @pointerdown="outCoach && dock.raise('coach')"
      >
        <div class="coach-head" v-on="dock.headEvents('coach')">
          <span class="avatar">B<span class="pulse" /></span>
          <div class="coach-id">
            <b>Bot</b>
            <span>{{ modelLabel }}</span>
          </div>
          <span class="grow" />
          <!-- 清空/压缩只动对话，不动代码；都是两段式确认，防手滑。
               低频动作一律收成图标按钮，只在悬停/确认时铺开——头部留白比一排字更安静 -->
          <button
            v-if="msgs.length > 1" type="button"
            class="ico-btn" :class="{ arm: compressArm, spin: compressing }" :disabled="compressing || clearArm"
            :title="compressArm ? '再点一次，真的把历史压成摘要' : '把全部历史压成一段摘要，之后对话只带摘要 + 新轮次'"
            @click="compressMsgs"
          >
            <Icon :name="compressing ? 'refresh' : 'layers'" :size="14" />
            <span v-if="compressArm || compressing">{{ compressing ? '压缩中' : '确认' }}</span>
          </button>
          <button
            v-if="msgs.length > 1" type="button"
            class="ico-btn" :class="{ arm: clearArm }" :disabled="compressing"
            :title="clearArm ? '再点一次，真的清空对话' : '只清对话（代码、状态卡、断点都保留）'"
            @click="clearMsgs"
          >
            <Icon name="trash" :size="14" />
            <span v-if="clearArm">确认</span>
          </button>
          <!-- 每道题各记各的：换了只影响这一题，不连带别的题 -->
          <n-popselect :value="selectedEndpointId" :options="modelOptions" trigger="click" size="small" @update:value="chooseModel">
            <button type="button" class="ico-btn" title="这道对话用哪个模型（只影响这一题）">
              <Icon name="sparkles" :size="14" /><Icon name="chevronDown" :size="10" />
            </button>
          </n-popselect>
          <DockBar k="coach" />
        </div>

        <!-- 这条是兜底端点回的：留在对话区顶部，免得用户以为主力模型变笨了 -->
        <div v-if="fallbackNote" class="fb-tip">
          <Icon name="alert" :size="12" />
          <span class="grow">{{ fallbackNote }}</span>
          <button type="button" class="btn xs" @click="fallbackNote = ''">知道了</button>
        </div>

        <div ref="scrollEl" class="msgs" @click="onMdClick">
          <!-- 空对话：只有开场白之前的那一刻。给个能点的方向，比一片空白好 -->
          <div v-if="!msgs.length" class="msgs-empty">
            <span class="me-ic"><Icon name="chat" :size="20" /></span>
            <b>卡在哪就问什么</b>
            <span>它只讲思路、指出哪儿崩，不替你写实现。左边写完按 Ctrl+Enter 就能跑。</span>
          </div>

          <div
            v-for="(m, idx) in msgs" :key="m.id"
            class="msg" :class="m.role"
            :data-stream="m.id === STREAM_ID ? '1' : undefined"
          >
            <!-- 头像只在「换人说话」时出现：连着几条都是它说的，重复放头像只显得吵 -->
            <span v-if="m.role === 'coach' && showAvatar(idx)" class="m-av" aria-hidden="true">B</span>
            <div class="m-body">
              <div class="bubble">
                <!-- 教练的话是 markdown：加粗/列表/表格/代码块/示意图/交互图形都在这里渲染 -->
                <div v-if="m.role === 'coach'" class="md-body" v-html="renderCoachMd(m.text)" />
                <template v-else>
                  <template v-for="(p, i) in partsOf(m.text)" :key="i">
                    <pre v-if="p.t === 'code'" class="bubble-code">{{ p.v }}</pre>
                    <span v-else class="bubble-text">{{ p.v }}</span>
                  </template>
                </template>
                <!-- 流式生成中的光标：有字跟着字闪，没字单独闪（说明在思考） -->
                <span v-if="m.id === STREAM_ID" class="caret" aria-hidden="true" />
              </div>

              <!-- 思考过程：流式生成时强制展开（就是要看着它想），平时默认折叠、点开才占地方。
                   模型思考常是英文，翻译到账后默认显示译文，可以切回原文 -->
              <details
                v-if="m.reasoning || m.reasoningZh"
                class="think"
                :open="m.id === STREAM_ID ? true : (thinkOpen[String(m.id)] ?? false)"
                @toggle="onThinkToggle(m, $event)"
              >
                <summary>
                  <span>思考过程</span>
                  <button
                    v-if="m.reasoningZh && m.reasoning"
                    type="button" class="think-lang"
                    @click.prevent.stop="toggleThinkLang(m)"
                  >{{ (thinkLang[String(m.id)] ?? 'zh') === 'zh' ? '看原文' : '看译文' }}</button>
                  <span class="faint">· {{ thinkText(m).length }} 字{{ m.reasoningZh && (thinkLang[String(m.id)] ?? 'zh') === 'zh' ? ' · 译' : '' }}</span>
                </summary>
                <pre class="think-body">{{ thinkText(m) }}</pre>
              </details>

              <!-- 场景卡片：聊天里也要给全（用户要求「你得在聊天中把这部分代码输出给我」），
                   并且能直接跑——不然他还得复制粘贴到别处 -->
              <div v-if="m.scenario" class="scenario">
                <div class="sc-head">
                  <span><Icon name="zap" :size="12" /> 场景脚本</span>
                  <span class="grow" />
                  <button type="button" class="btn xs" :disabled="running" @click="runMsgScenario(m)">
                    <Icon name="play" :size="11" /> 跑这段
                  </button>
                </div>
                <pre class="sc-code">{{ m.scenario }}</pre>
                <div v-if="m.run" class="sc-run" :class="{ 'all-ok': !m.run.error && m.run.cases.length > 0 && m.run.cases.every((c) => c.ok) }">
                  <template v-if="m.run.error">
                    <span class="sc-bad">{{ m.run.error.diag?.title ?? m.run.error.message }}</span>
                  </template>
                  <template v-else>
                    <span v-if="m.run.cases.length" class="sc-mix">
                      <b class="g">{{ m.run.cases.filter((c) => c.ok).length }}</b> 条扛住 ·
                      <b v-if="m.run.cases.some((c) => !c.ok)" class="r">{{ m.run.cases.filter((c) => !c.ok).length }}</b>
                      <span v-if="!m.run.cases.some((c) => !c.ok)">全绿</span><span v-else> 条没过</span>
                    </span>
                    <span v-else class="micro faint">没有断言，只有输出</span>
                  </template>
                </div>
              </div>

              <!-- 时间戳 + 操作：这一行的高度永远在，悬停只改透明度。
                   之前是 display:none → 出现时把下面的内容顶一下，鼠标扫过去整屏都在抖 -->
              <div class="m-meta">
                <span class="msg-at">{{ clock(m.at) }}</span>
                <div v-if="m.id !== STREAM_ID" class="msg-acts">
                  <button type="button" class="msg-act" title="复制这条的 markdown 原文" @click="copyMsg(m)">
                    <Icon name="copy" :size="12" />
                  </button>
                  <button type="button" class="msg-act danger" title="删除这条（之后的对话不再把它算进上下文）" @click="delMsg(m)">
                    <Icon name="trash" :size="12" />
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div v-if="asking" class="typing">
            <span class="m-av small" aria-hidden="true">B</span>
            <span class="ty-text"><span class="dots"><i /><i /><i /></span> 正在看你的代码…</span>
          </div>
        </div>

        <!-- 统计栏：轮数 / 上下文量级 / 本轮 token / 速度 / 缓存命中。没数据的项目自动不出现 -->
        <div class="coach-stats">
          <span class="cs-item" title="你发过多少条消息">{{ rounds }} 轮</span>
          <span class="cs-item" title="会喂给模型的最近对话（含状态卡口径估算）">上下文 ~{{ ctxTokens }} tok</span>
          <template v-if="lastStats">
            <span class="cs-item" title="最近一轮：模型名 · 耗时">{{ lastStats.model }} · {{ lastStats.ms }}ms</span>
            <span v-if="lastStats.outTok" class="cs-item" title="最近一轮输出 token（思考 + 正文）">↑{{ lastStats.outTok }} tok</span>
            <span v-if="tokPerSec" class="cs-item" title="最近一轮输出速度">{{ tokPerSec }} tok/s</span>
            <span v-if="cacheHit !== null" class="cs-item ok" title="提示词缓存命中的输入 token 占比">缓存命中 {{ cacheHit }}%</span>
          </template>
        </div>

        <!-- 输入区做成一张会「亮起来」的卡：平时安静，聚焦时才描强调色 -->
        <div class="composer">
          <div class="composer-box">
            <textarea
              ref="composerRef"
              v-model="draft"
              rows="1"
              placeholder="卡在哪就问什么"
              @input="autoGrowComposer"
              @keydown.enter.exact.prevent="ask()"
            />
            <div class="composer-bar">
              <span class="hint">{{ asking ? '生成中…停止后原话会回到输入框' : '回车发送 · Shift+回车换行' }}</span>
              <!-- 生成中不显示「发送」而显示「停止」：他话说了一半、或模型答歪了，
                   要能当场掐掉再补。停止后原话会回到输入框 -->
              <button
                v-if="asking" class="send-btn stop" :disabled="stopping"
                title="停止这一轮生成，原话会回到输入框" @click="stopAsk"
              >
                <Icon name="stop" :size="13" />
              </button>
              <button
                v-else class="send-btn" :disabled="!draft.trim()"
                title="发送（回车）" @click="ask()"
              >
                <Icon name="send" :size="14" />
              </button>
            </div>
          </div>
        </div>
        <DockHandles k="coach" />
      </aside>
      </Teleport>

      <!-- 三块都飞出去了：版面空着，但不是死了——告诉他还怎么收回来 -->
      <div v-if="allOut" class="all-docked">
        <span class="ad-ic"><Icon name="external" :size="18" /></span>
        <b>三块都独立展开了</b>
        <span>拖标题栏移动，拖任意一边/角改宽高，双击标题栏铺满。要放回去，点浮窗右上角的 ×。</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.work { flex: 1; min-height: 0; display: flex; flex-direction: column }

/* ---------- 顶栏 ---------- */
.whead {
  flex: 0 0 auto; display: flex; align-items: center; gap: var(--sp-3);
  padding: var(--sp-2) var(--sp-4); border-bottom: 1px solid var(--border);
  background: var(--surface);
}
.wtitle { min-width: 0 }
.wtitle h1 { margin: 0; font-size: var(--fs-md); font-weight: 650; letter-spacing: -.01em }
.wbrief { margin: 2px 0 0; font-size: var(--fs-xs); color: var(--text-dim); line-height: 1.4 }
/* 考点标签：题目描述下面一行，点一下进图谱那一节（GraphView 的 ?node= 深链）。
   会换行，但不跟「从头再来」抢横向空间 */
.wkn { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; margin-top: 4px; max-width: 42vw }
.wkn-h { display: inline-flex; align-items: center; gap: 3px; font-size: var(--fs-xs); color: var(--text-dim); flex: 0 0 auto }
.wkn-c {
  font-size: var(--fs-xs); color: var(--accent);
  background: color-mix(in oklab, var(--accent) 9%, transparent);
  border: 1px solid color-mix(in oklab, var(--accent) 26%, var(--border));
  border-radius: var(--r-pill); padding: 1px 8px; cursor: pointer; white-space: nowrap;
  max-width: 100%; overflow: hidden; text-overflow: ellipsis;
}
.wkn-c:hover { background: color-mix(in oklab, var(--accent) 17%, transparent) }
/* 「从头再来」四个字不能被挤成竖排：按钮不许换行不许压缩，空间不够时先让题目简介收窄 */
.whead .btn { flex: 0 0 auto; white-space: nowrap }
.wtitle { min-width: 120px }
.wbrief { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 42vw }
.btn.arm { color: var(--bad); border-color: color-mix(in oklab, var(--bad) 35%, var(--border)) }
/* 顶栏的秒表与「写成过」：数字用等宽，跳动时不抖 */
.wtimer {
  display: inline-flex; align-items: center; gap: 4px; flex: 0 0 auto;
  font-size: var(--fs-xs); color: var(--text-dim); font-variant-numeric: tabular-nums;
  padding: 2px 8px; border-radius: var(--r-pill); background: var(--surface-2); border: 1px solid var(--border);
}
.wpassed {
  display: inline-flex; align-items: center; gap: 4px; flex: 0 0 auto;
  font-size: var(--fs-xs); font-weight: 550; color: color-mix(in oklab, var(--ok) 78%, var(--text-dim));
}
/* 停止按钮：红但不刺眼——它是「打断」动作，不该和发送一样显眼 */
.btn.stop { color: var(--bad); border-color: color-mix(in oklab, var(--bad) 38%, var(--border)); background: color-mix(in oklab, var(--bad) 7%, var(--surface)) }
.btn.stop:hover:not(:disabled) { background: color-mix(in oklab, var(--bad) 13%, var(--surface)) }

.loading { margin: var(--sp-6); display: grid; gap: var(--sp-2); justify-items: start }
.loading.error { color: var(--bad) }

/* 已弹到独立窗口时的占位卡片：不装忙，只交代两件事——去哪了、怎么弄回来 */
.popout {
  margin: auto; max-width: 460px; width: min(460px, calc(100% - var(--sp-6) * 2));
  display: grid; justify-items: center; gap: var(--sp-3); text-align: center;
  padding: var(--sp-6) var(--sp-5);
}
.popout .po-ic {
  width: 44px; height: 44px; display: grid; place-content: center;
  border-radius: var(--r-lg); color: var(--accent);
  background: color-mix(in oklab, var(--accent) 12%, var(--surface-2));
  border: 1px solid color-mix(in oklab, var(--accent) 26%, var(--border));
}
.popout b { font-size: var(--fs-md) }
.popout p { margin: 0; color: var(--text-dim); font-size: var(--fs-sm); line-height: 1.65 }
.popout .po-acts { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; justify-content: center }

/* ---------- 主体两栏 ---------- */
.wbody {
  flex: 1; min-height: 0; display: grid;
  grid-template-columns: minmax(0, 1.32fr) minmax(360px, 1fr);
  gap: var(--sp-3); padding: var(--sp-3);
}
.wmain { min-height: 0; display: grid; grid-template-rows: minmax(0, 1fr) minmax(210px, 46%); gap: var(--sp-3) }

.pane { min-height: 0; display: flex; flex-direction: column; background: var(--surface); border: 1px solid var(--border); border-radius: var(--r-lg); overflow: hidden }

/* ---------- 独立展示：脱离版面，变成可拖、可缩、可全屏的窗口 ----------
   用 fixed 而不是新开 BrowserWindow：DOM 一个节点都不搬，
   所以 CodeEditor 的光标/滚动、对话草稿、运行结果全都不用重建 */
.pane.floating {
  position: fixed; margin: 0; border-radius: 12px;
  border-color: color-mix(in oklab, var(--accent) 26%, var(--border));
  box-shadow: var(--sh-4), 0 0 0 1px color-mix(in oklab, var(--accent) 13%, transparent);
}
.pane.floating > .pane-head { cursor: grab; user-select: none }
.pane.floating.dragging > .pane-head { cursor: grabbing }
/* 拖动/缩放时光标扫过的别处不该顺手选中文字 */
:global(html.dock-busy) { user-select: none }
:global(html.dock-busy) .pane.floating > .pane-head { cursor: grabbing !important }

/* 全屏：内联几何要让位。UA 自带的 :fullscreen 规则压不过内联样式，所以这里 !important */
.pane.floating:fullscreen {
  left: 0 !important; top: 0 !important;
  width: 100% !important; height: 100% !important;
  border: 0 !important; border-radius: 0 !important; box-shadow: none !important;
}

/* 有一块飞出去，剩下的自己吃满：否则会空出一格，看着像坏了 */
.wmain.solo-resp, .wmain.solo-ed { grid-template-rows: minmax(0, 1fr) }
.wmain.all-out { display: none }
.wbody.solo-main { grid-template-columns: minmax(0, 1fr) }
.wbody.all-out { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); place-items: center }
.all-docked {
  display: grid; justify-items: center; gap: 8px;
  max-width: 400px; text-align: center; color: var(--text-dim);
}
.all-docked > .ad-ic {
  width: 40px; height: 40px; display: grid; place-content: center;
  border-radius: 12px; background: var(--surface-2); border: 1px solid var(--border); color: var(--text-faint);
}
.all-docked > b { color: var(--text); font-size: var(--fs-base) }
.all-docked > span:last-child { font-size: var(--fs-xs); line-height: 1.7 }
.pane-head {
  flex: 0 0 auto; display: flex; align-items: center; gap: var(--sp-2);
  padding: 6px 10px; border-bottom: 1px solid var(--border); background: var(--surface-2);
}
.pane-t { font-size: var(--fs-xs); font-weight: 650; color: var(--text-dim); letter-spacing: .02em }
.syntax-chip {
  display: inline-flex; align-items: center; gap: 4px; max-width: 52%;
  padding: 2px 8px; border-radius: var(--r-pill); font-size: 11px;
  background: color-mix(in oklab, var(--bad) 10%, transparent);
  color: var(--bad); border: 1px solid color-mix(in oklab, var(--bad) 24%, transparent);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.ok-chip { display: inline-flex; align-items: center; gap: 4px; color: var(--ok) }
.ed-scroll {
  flex: 1;
  min-height: 0;
  /* 编辑器自己吃满这块高度、由它的 textarea 负责上下滚动。
     这里再开 auto 就会出现两条并排的垂直滚动条（实测：pane 一拉矮就两条） */
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

/* ---------- 运行响应 ---------- */
.tiny-seg { padding: 2px }
.tiny-seg button { padding: 3px 9px; font-size: 11.5px }
.resp-body { position: relative; flex: 1; min-height: 0; overflow: auto; padding: 10px 12px; font-size: 12.5px }
.resp-empty { display: flex; gap: var(--sp-3); color: var(--text-dim); padding: var(--sp-2) }
.resp-empty > .ic { color: var(--text-faint) }
.resp-empty b { display: block; color: var(--text); font-size: var(--fs-base); margin-bottom: 4px }
.resp-empty p { margin: 0 0 var(--sp-3); line-height: 1.6; max-width: 62ch }
.empty-actions { display: flex; gap: 6px; flex-wrap: wrap }

/* 「脚本」按钮打开时点亮：它是个切换，不是一次性动作 */
.pane-head .btn.ghost.on { color: var(--accent); background: color-mix(in oklab, var(--accent) 12%, transparent) }

/* 运行脚本编辑器：自己写脚本的入口 */
.script-ed {
  border: 1px solid color-mix(in oklab, var(--accent) 28%, var(--border));
  background: color-mix(in oklab, var(--accent) 6%, var(--surface));
  border-radius: var(--r-md); padding: var(--sp-2) var(--sp-3);
  margin-bottom: var(--sp-3); display: grid; gap: 6px;
}
.script-ed-head { display: flex; align-items: baseline; gap: var(--sp-2); flex-wrap: wrap }
.script-ed-head b { font-size: var(--fs-xs); color: var(--accent) }
.script-ta {
  width: 100%; min-height: 108px; resize: vertical;
  border: 1px solid var(--border); border-radius: 6px;
  background: var(--bg); color: var(--text);
  font-family: var(--mono); font-size: 12px; line-height: 1.6;
  padding: 8px 10px; tab-size: 2;
}
.script-ta:focus { outline: none; border-color: var(--accent) }
.script-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap }

/* 只跑了顶层：中性提示，不能做成红色报错——他没做错什么 */
.bare-note {
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  border: 1px dashed color-mix(in oklab, var(--accent) 34%, var(--border));
  background: color-mix(in oklab, var(--accent) 5%, var(--surface));
  border-radius: var(--r-md); padding: 7px 10px; margin-bottom: var(--sp-3);
  color: var(--text-dim); font-size: var(--fs-xs);
}
.bare-note > .ic { color: var(--accent) }
.bare-note button {
  border: 1px solid var(--accent); background: color-mix(in oklab, var(--accent) 12%, transparent);
  color: var(--accent); cursor: pointer; border-radius: 6px;
  padding: 2px 9px; font-size: var(--fs-xs);
}
.bare-note button:hover:not(:disabled) { background: color-mix(in oklab, var(--accent) 20%, transparent) }
.bare-note button:disabled { opacity: .55; cursor: default }

.errbox {
  border: 1px solid color-mix(in oklab, var(--bad) 26%, var(--border));
  background: color-mix(in oklab, var(--bad) 5%, var(--surface));
  border-radius: var(--r-md); padding: var(--sp-3);
  display: grid; gap: 6px; margin-bottom: var(--sp-3);
}
/* 行内已经指出了位置，这里就不能再画一个红框跟代码抢注意力：只留一条左缘细线 */
.err-actions {
  display: grid; gap: 7px; margin-bottom: var(--sp-3);
  padding: 1px 0 1px 10px;
  border-left: 2px solid color-mix(in oklab, var(--bad) 42%, transparent);
  font-size: var(--fs-xs);
}
.err-actions p { margin: 0; line-height: 1.6 }
.err-actions b { color: var(--accent-2); margin-right: 4px }
.err-actions summary { color: var(--text-faint); cursor: pointer }
.err-actions pre { margin: 6px 0 0; white-space: pre-wrap; font-family: var(--mono); font-size: 11.5px; color: var(--text-dim) }
.err-t { font-weight: 650; color: var(--bad); font-size: var(--fs-base) }
.err-reason { margin: 0; color: var(--text-dim); line-height: 1.6 }
.err-fix { margin: 0; line-height: 1.6 }
.err-fix b { color: var(--accent-2); margin-right: 4px }
.err-adapt { margin: 6px 0 0 }
.err-adapt button {
  border: 1px solid var(--accent); background: color-mix(in oklab, var(--accent) 12%, transparent);
  color: var(--accent); cursor: pointer; border-radius: 6px; padding: 3px 10px; font-size: var(--fs-xs);
}
.err-adapt button:hover:not(:disabled) { background: color-mix(in oklab, var(--accent) 22%, transparent) }
.err-adapt button:disabled { opacity: .55; cursor: default }
.err-at { margin: 0; font-size: var(--fs-xs); color: var(--text-faint) }
.err-at button { margin-left: 6px; border: 0; background: none; color: var(--accent); cursor: pointer; font-size: var(--fs-xs); padding: 0; text-decoration: underline }
.errbox pre { margin: 6px 0 0; white-space: pre-wrap; font-family: var(--mono); font-size: 11.5px; color: var(--text-dim) }
.errbox summary { font-size: var(--fs-xs); color: var(--text-faint); cursor: pointer }

.cases { display: grid; gap: 4px }

/* ---------- 全绿：成果反馈 ----------
   用户要的是「看见自己写成了」。所以全绿不是安静地变绿：
   一条横幅 + 每条断言错峰弹一下 + 一把粒子。全部纯 CSS，2.8 秒后自己收干净 */
.win {
  position: relative; display: flex; align-items: flex-start; gap: 9px;
  padding: 9px 11px; margin-bottom: var(--sp-3);
  border-radius: var(--r-md);
  border: 1px solid color-mix(in oklab, var(--ok) 34%, var(--border));
  background: color-mix(in oklab, var(--ok) 9%, var(--surface));
}
.win-ic {
  flex: 0 0 auto; width: 20px; height: 20px; display: grid; place-content: center;
  border-radius: 50%; background: color-mix(in oklab, var(--ok) 85%, transparent); color: #fff;
}
.win-body { min-width: 0; flex: 1 1 auto; display: grid; gap: 2px }
.win-body b { font-size: var(--fs-base); color: color-mix(in oklab, var(--ok) 72%, var(--text)) }
.win-body span { font-size: var(--fs-xs); color: var(--text-dim); line-height: 1.5 }
.win.burst .win-ic { animation: win-pop .5s cubic-bezier(.2, 1.6, .4, 1) }
@keyframes win-pop { 0% { transform: scale(.4); opacity: 0 } 60% { transform: scale(1.15) } 100% { transform: scale(1); opacity: 1 } }

/* 断言逐条弹入：错峰 60ms，让「一条条扛住」这个感觉出来 */
.case.pop { animation: case-in .42s cubic-bezier(.2, 1.4, .4, 1) backwards; animation-delay: calc(var(--d, 0) * 60ms) }
@keyframes case-in { from { transform: translateY(6px) scale(.985); opacity: 0 } to { transform: none; opacity: 1 } }

/* 粒子：从横幅右侧散开落下。transform/opacity 参与合成，不动布局 */
.confetti { position: absolute; right: 10px; top: 4px; width: 1px; height: 1px; pointer-events: none; z-index: 2 }
.confetti i {
  position: absolute; width: 5px; height: 8px; border-radius: 1px;
  background: color-mix(in oklab, var(--ok) 80%, var(--accent));
  animation: confetti-fall 1.5s ease-out forwards;
  animation-delay: calc(var(--i) * 26ms);
  opacity: 0;
}
.confetti i:nth-child(3n) { background: color-mix(in oklab, var(--accent) 80%, var(--ok)) }
.confetti i:nth-child(3n + 1) { background: color-mix(in oklab, var(--warn) 70%, var(--ok)) }
@keyframes confetti-fall {
  0% { opacity: 0; transform: translate(0, 0) rotate(0) }
  12% { opacity: 1 }
  100% { opacity: 0; transform: translate(calc(40px - var(--i) * 12px), 54px) rotate(220deg) }
}
.cases-none { color: var(--text-faint); font-size: var(--fs-xs); padding: 6px 2px }
.case {
  display: flex; align-items: flex-start; gap: 7px; padding: 6px 8px;
  border-radius: var(--r-sm); border: 1px solid color-mix(in oklab, var(--bad) 22%, var(--border));
  background: color-mix(in oklab, var(--bad) 4%, var(--surface));
}
.case.ok { border-color: color-mix(in oklab, var(--ok) 22%, var(--border)); background: color-mix(in oklab, var(--ok) 4%, var(--surface)) }
.case-ic { flex: 0 0 auto; width: 16px; height: 16px; display: grid; place-content: center; border-radius: 50%; margin-top: 1px }
.case .case-ic { color: var(--bad) }
.case.ok .case-ic { color: var(--ok) }
.case-body { min-width: 0; display: grid; gap: 2px; flex: 1 1 auto }
.case-name { font-size: 12.5px; line-height: 1.45 }
.case-msg { font-family: var(--mono); font-size: 11px; color: var(--text-dim); white-space: pre-wrap; word-break: break-word }
.case-line { flex: 0 0 auto; border: 0; background: none; color: var(--accent); font-size: 10.5px; cursor: pointer; padding: 0; text-decoration: underline }

.out { display: grid; gap: 2px; font-family: var(--mono); font-size: 11.5px }
.logline { display: flex; gap: 8px; padding: 2px 0; align-items: flex-start }
.logline .lv { flex: 0 0 34px; color: var(--text-faint); font-size: 10px; text-transform: uppercase; letter-spacing: .04em; padding-top: 1px }
.logline .tx { white-space: pre-wrap; word-break: break-word; color: var(--text-dim) }
.logline.warn .tx { color: var(--warn) }
.logline.error .tx { color: var(--bad) }

.drv { margin-top: var(--sp-3); border-top: 1px dashed var(--border); padding-top: 6px }
.drv summary { font-size: var(--fs-xs); color: var(--text-faint); cursor: pointer }
.drv pre { margin: 6px 0 0; white-space: pre-wrap; font-family: var(--mono); font-size: 11.5px; color: var(--text-dim); background: var(--surface-2); padding: 8px; border-radius: var(--r-sm) }

/* ---------- 教练：头部 ---------- */
/* 头部压得很轻：一条渐隐的浅带 + 一行字 + 几个只在悬停亮起来的图标。
   原来三个描边小按钮并排，读起来像工具栏，把这半屏的主角（对话）抢掉了 */
.coach-head {
  flex: 0 0 auto; display: flex; align-items: center; gap: 8px;
  padding: 8px 8px 8px 12px;
  background: linear-gradient(180deg, color-mix(in oklab, var(--surface-2) 88%, var(--surface)), var(--surface));
  border-bottom: 1px solid var(--border);
}
.avatar {
  position: relative; flex: 0 0 auto;
  width: 28px; height: 28px; border-radius: 9px; display: grid; place-content: center;
  background: linear-gradient(140deg, var(--accent), color-mix(in oklab, var(--purple) 62%, var(--accent)));
  color: #fff; font-size: 12px; font-weight: 700; letter-spacing: -.02em;
  box-shadow: 0 2px 8px -2px color-mix(in oklab, var(--accent) 55%, transparent);
}
/* 在线点：头像右下角一颗绿点，只用来表示「它活着」，不写「在线」两个字 */
.avatar .pulse {
  position: absolute; right: -1px; bottom: -1px; width: 8px; height: 8px; border-radius: 50%;
  background: var(--ok); box-shadow: 0 0 0 1.5px var(--surface);
}
.coach-id { display: grid; gap: 1px; min-width: 0 }
.coach-id b { font-size: var(--fs-base); letter-spacing: -.01em }
.coach-id span { font-size: 10.5px; color: var(--text-faint); white-space: nowrap; overflow: hidden; text-overflow: ellipsis }
/* 低频动作收成图标按钮：平时只有一枚淡图标，悬停才浮出底色 */
.ico-btn {
  display: inline-flex; align-items: center; gap: 3px; flex: 0 0 auto;
  border: 0; background: none; color: var(--text-faint);
  font: inherit; font-size: 10.5px; padding: 4px; border-radius: var(--r-sm); cursor: pointer;
  transition: color var(--dur-fast) var(--ease-out), background-color var(--dur-fast) var(--ease-out);
}
.ico-btn:hover { color: var(--text); background: color-mix(in oklab, var(--text-faint) 14%, transparent) }
.ico-btn:focus-visible { box-shadow: var(--ring-soft) }
.ico-btn:disabled { opacity: .45; cursor: default; background: none }
/* 两段式确认：变红并铺开「确认」两个字，明确「这一次会真的动手」 */
.ico-btn.arm { color: var(--bad); background: color-mix(in oklab, var(--bad) 10%, transparent); padding: 4px 7px }
.ico-btn.spin .ic { animation: spin 1s linear infinite }
@keyframes spin { to { transform: rotate(360deg) } }
/* 降级提示条：用警示色但压得很淡，它不是错误，只是「换人了」 */
.fb-tip {
  flex: 0 0 auto; display: flex; align-items: center; gap: 6px;
  padding: 5px 12px; font-size: 11.5px;
  color: var(--text-dim); background: color-mix(in oklab, var(--warn, #d9a02b) 9%, var(--surface-2));
  border-bottom: 1px solid color-mix(in oklab, var(--warn, #d9a02b) 26%, var(--border))
}
.fb-tip > svg { color: var(--warn, #d9a02b); flex: 0 0 auto }
/* 提示条里的按钮要贴着行高走，不能被全局 .btn 的 min-height 撑成一个方块 */
.fb-tip .btn.xs { flex: 0 0 auto; min-height: 0; height: auto; padding: 2px 8px; font-size: 11px; line-height: 1.5; white-space: nowrap }

/* ---------- 对话流 ---------- */
.msgs {
  position: relative; flex: 1; min-height: 0; overflow: auto;
  padding: 14px 14px 10px; display: flex; flex-direction: column; gap: 13px;
  background:
    radial-gradient(760px 200px at 100% 0%, color-mix(in oklab, var(--accent) 5%, transparent), transparent 70%),
    var(--surface);
}
/* 空对话（开场白还没到的那一刻）：给一句话和一条路，别留白板 */
.msgs-empty {
  margin: auto; display: grid; justify-items: center; gap: 4px; text-align: center;
  padding: 24px 12px; max-width: 300px; color: var(--text-faint); font-size: 11.5px;
}
.msgs-empty .me-ic {
  display: grid; place-content: center; width: 38px; height: 38px; margin-bottom: 4px;
  border-radius: 12px; background: var(--surface-2); color: var(--accent);
}
.msgs-empty b { font-size: var(--fs-base); color: var(--text-dim) }
.msgs-empty span { line-height: 1.65 }

/* 一条消息 = 头像（可选）+ 内容列。bot 的正文不套灰框：
   长回答套框会变成一大坨，直接贴纸面更像在读 */
.msg { display: flex; align-items: flex-start; gap: 9px; min-width: 0 }
.msg.user { flex-direction: row-reverse }
.m-av {
  flex: 0 0 24px; width: 24px; height: 24px; margin-top: 2px;
  border-radius: 8px; display: grid; place-content: center;
  font-size: 10.5px; font-weight: 700; color: #fff; user-select: none;
  background: linear-gradient(140deg, var(--accent), color-mix(in oklab, var(--purple) 62%, var(--accent)));
  box-shadow: 0 1px 4px -1px color-mix(in oklab, var(--accent) 50%, transparent);
}
.m-av.small { transform: scale(.85) }
/* 连着几条都是它说的：头像位留着但透明（visibility 而非 display），正文不会左右跳一格 */
.m-av.hide { visibility: hidden }
.m-body { min-width: 0; flex: 1 1 auto; display: flex; flex-direction: column; gap: 5px }
/* 窗口拉宽时正文不能跟着拉成一行 150 字：读起来会断行混乱。封顶后靠右留白 */
.msg.coach .m-body { max-width: min(92%, 780px) }
.msg.user .m-body { flex: 0 1 auto; max-width: 84%; align-items: flex-end }

.bubble { font-size: 12.5px; line-height: 1.72; color: var(--text); word-break: break-word; max-width: 100% }
/* 尾角朝说话的人：一眼看出这段是谁的 */
.msg.coach .bubble {
  padding: 8px 12px; border-radius: 4px 10px 10px 10px;
  background: color-mix(in oklab, var(--surface-2) 72%, transparent);
}
.msg.user .bubble {
  /* 他自己的话不用实心强调色：实心块上选中文字几乎看不出来（复制时找不到选区） */
  padding: 8px 12px; border-radius: 12px 4px 12px 12px;
  background: color-mix(in oklab, var(--accent) 11%, var(--surface));
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--accent) 22%, transparent);
}
/* 浅底上的选中必须比全局更重，否则还是看不出来 */
.msg.user .bubble::selection,
.msg.user .bubble ::selection { background: color-mix(in oklab, var(--accent) 42%, transparent) }
.bubble-text { white-space: pre-wrap }
.bubble-code {
  margin: 6px 0; padding: 8px 10px; white-space: pre-wrap; word-break: break-word;
  font-family: var(--mono); font-size: 11.5px; background: var(--surface-3); color: var(--text);
  border-radius: var(--r-sm); border: 1px solid var(--border);
}

/* 时间戳 + 复制/删除：这一行的高度常驻（min-height），悬停只改透明度。
   之前是 display:none → 鼠标扫过时按钮把下面的内容顶一下，整屏跟着抖 */
.m-meta { display: flex; align-items: center; gap: 6px; min-height: 18px; padding: 0 2px }
.msg.user .m-meta { flex-direction: row-reverse }
.msg-at { font-size: 10px; color: var(--text-faint); font-variant-numeric: tabular-nums }
.msg-acts {
  display: inline-flex; align-items: center; gap: 1px;
  opacity: 0; visibility: hidden;
  transition: opacity var(--dur-fast) var(--ease-out);
}
.msg:hover .msg-acts, .msg:focus-within .msg-acts { opacity: 1; visibility: visible }
.msg-act {
  display: inline-grid; place-content: center;
  width: 21px; height: 18px; padding: 0; border: 0; border-radius: 5px;
  background: none; color: var(--text-faint); cursor: pointer;
  transition: color var(--dur-fast) var(--ease-out), background-color var(--dur-fast) var(--ease-out);
}
.msg-act:hover { background: color-mix(in oklab, var(--text-faint) 16%, transparent); color: var(--text) }
.msg-act.danger:hover { color: var(--bad); background: color-mix(in oklab, var(--bad) 12%, transparent) }

/* 思考过程：一枚可展开的浅色小卡，等宽小字，限高滚动 */
.think {
  align-self: stretch; max-width: 100%;
  border: 1px solid color-mix(in oklab, var(--border) 72%, transparent);
  background: color-mix(in oklab, var(--surface-2) 42%, transparent);
  border-radius: 8px; padding: 4px 9px;
}
.think summary { cursor: pointer; font-size: 11px; color: var(--text-faint); list-style: none; user-select: none }
.think summary::-webkit-details-marker { display: none }
.think summary:hover { color: var(--text-dim) }
.think-body {
  margin: 5px 0 0; white-space: pre-wrap; overflow-wrap: anywhere;
  font-family: var(--mono); font-size: 11px; line-height: 1.55;
  color: var(--text-dim); max-height: 220px; overflow: auto;
}
.think-lang {
  border: 0; background: none; color: var(--accent); cursor: pointer;
  font-size: 10.5px; padding: 0 2px; text-decoration: underline dotted;
}

/* ---------- 教练 markdown 排版 ----------
   v-html 注入的内容不带 scoped 的 data-v 属性，所以子元素选择器必须用 :deep()，
   否则全部不生效（实测：表格边框/底纹全丢了）。 */
.md-body { min-width: 0 }
.md-body :deep(p) { margin: 0 0 6px }
.md-body :deep(p:last-child) { margin-bottom: 0 }
.md-body :deep(ul), .md-body :deep(ol) { margin: 4px 0; padding-left: 18px }
.md-body :deep(li) { margin: 2px 0 }
.md-body :deep(code) {
  font-family: var(--mono); font-size: 11.5px; padding: 1px 5px;
  border-radius: var(--r-sm); background: var(--surface-3); border: 1px solid var(--border);
}
.md-body :deep(pre.coach-code) {
  margin: 6px 0; padding: 8px 10px; overflow: auto;
  background: var(--surface-3); border: 1px solid var(--border); border-radius: var(--r-sm);
}
.md-body :deep(pre.coach-code code) { background: none; border: 0; padding: 0; font-size: 11.5px; white-space: pre }
.md-body :deep(a) { color: var(--accent); text-decoration: underline }
.md-body :deep(strong) { color: var(--text); font-weight: 650 }
.md-body :deep(blockquote) { margin: 6px 0; padding: 2px 10px; border-left: 2px solid var(--border); color: var(--text-dim) }
.md-body :deep(img) { max-width: 100%; border-radius: var(--r-sm) }
/* 小标题：对话里的结构分节，比正文重一点但不喧宾夺主 */
.md-body :deep(h1), .md-body :deep(h2), .md-body :deep(h3), .md-body :deep(h4) {
  margin: 10px 0 4px; font-size: 13px; font-weight: 650; color: var(--text); letter-spacing: -.01em;
}
.md-body :deep(h1:first-child), .md-body :deep(h2:first-child), .md-body :deep(h3:first-child), .md-body :deep(h4:first-child) { margin-top: 0 }
/* 表格：对比/清单用。细边框 + 斑马纹，深浅主题都靠 color-mix 适配 */
.md-body :deep(table) { margin: 8px 0; border-collapse: collapse; font-size: 12px; max-width: 100%; display: block; overflow-x: auto }
.md-body :deep(th), .md-body :deep(td) {
  padding: 4px 10px; border: 1px solid var(--border); text-align: left; white-space: nowrap;
}
.md-body :deep(th) { background: var(--surface-2); font-weight: 650; color: var(--text-dim) }
.md-body :deep(tbody tr:nth-child(2n)) { background: color-mix(in oklab, var(--surface-2) 45%, transparent) }
.md-body :deep(hr) { margin: 8px 0; border: 0; border-top: 1px solid var(--border) }
/* bot 画的示意图：占据气泡全部宽度但封顶。底色固定深色——提示词让模型按深底配色
   （浅蓝线 + 浅灰字），浅色主题下若跟 surface 变量走，浅字会看不见 */
.md-body :deep(img.coach-svg) { display: block; margin: 6px auto; width: 100%; max-width: 520px; height: auto; background: #20242e; border: 1px solid var(--border) }

/* 流式光标：跟着最后一块内容闪 */
.caret {
  display: inline-block; width: 7px; height: 13px; margin-left: 2px;
  background: var(--accent); vertical-align: text-bottom;
  animation: caret-blink 1s steps(2) infinite;
}
@keyframes caret-blink { 50% { opacity: 0 } }

.scenario { border: 1px solid color-mix(in oklab, var(--accent) 24%, var(--border)); border-radius: var(--r-md); background: var(--surface); overflow: hidden }
.sc-head { display: flex; align-items: center; gap: 5px; padding: 5px 9px; background: color-mix(in oklab, var(--accent) 7%, var(--surface-2)); font-size: 11px; color: var(--accent-2); font-weight: 600 }
.sc-code { margin: 0; padding: 8px 10px; white-space: pre-wrap; word-break: break-word; font-family: var(--mono); font-size: 11.5px; line-height: 1.5; color: var(--text); background: var(--surface) }
.sc-run { padding: 6px 9px; border-top: 1px solid var(--border); font-size: 11px; background: var(--surface-2) }
/* 聊天里那张场景卡也全绿：描绿边，让「刚才这一下过了」在对话流里也看得见 */
.scenario:has(.sc-run.all-ok) { border-color: color-mix(in oklab, var(--ok) 34%, var(--border)) }
.sc-run.all-ok { background: color-mix(in oklab, var(--ok) 8%, var(--surface-2)) }
.sc-bad { color: var(--bad) }
.sc-mix { color: var(--text-dim) }
.sc-mix .g { color: var(--ok) }
.sc-mix .r { color: var(--bad) }

.typing { display: flex; align-items: flex-start; gap: 9px; font-size: 11.5px; color: var(--text-faint) }
.typing .ty-text { padding-top: 4px }
.dots { display: inline-flex; gap: 3px; margin-right: 2px }
.dots i { width: 4px; height: 4px; border-radius: 50%; background: var(--text-faint); animation: blink 1.1s infinite }
.dots i:nth-child(2) { animation-delay: .18s }
.dots i:nth-child(3) { animation-delay: .36s }
@keyframes blink { 0%, 60%, 100% { opacity: .25 } 30% { opacity: 1 } }

/* ---------- 输入区：一张平时安静、聚焦才亮的卡 ---------- */
.composer { flex: 0 0 auto; padding: 8px 10px 10px; background: var(--surface) }
.composer-box {
  display: grid; gap: 2px;
  padding: 6px 6px 4px 10px; border-radius: 14px;
  border: 1px solid var(--border); background: var(--surface); box-shadow: var(--sh-1);
  transition: border-color var(--dur-fast) var(--ease-out), box-shadow var(--dur-fast) var(--ease-out);
}
.composer-box:focus-within {
  border-color: color-mix(in oklab, var(--accent) 52%, var(--border));
  box-shadow: var(--ring-soft);
}
/* 输入框跟着内容长高（autoGrowComposer 写 height），这里锁住增长行为：
   不要拖拽手柄、不要高于上限、超过就在内部滚，别把上面的对话区顶没了 */
.composer textarea {
  width: 100%; resize: none; border: 0; outline: none; background: none; padding: 2px 0;
  font-family: var(--font); font-size: 12.5px; line-height: 1.55; color: var(--text);
  min-height: 26px; max-height: 196px; overflow-y: auto;
}
.composer textarea:focus { outline: none; box-shadow: none }
.composer textarea::placeholder { color: var(--text-faint) }
/* 底部一条：左边一句提示，右边一枚圆形动作键。按钮不随内容长高而挪位 */
.composer-bar { display: flex; align-items: center; gap: 6px }
.composer-bar .hint { flex: 1 1 auto; font-size: 10px; color: var(--text-faint); user-select: none; padding-left: 1px }
.send-btn {
  flex: 0 0 auto; display: grid; place-content: center;
  width: 26px; height: 26px; padding: 0; border: 0; border-radius: 50%;
  background: var(--accent); color: #fff; cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-out), transform var(--dur-fast) var(--ease-out);
}
.send-btn:hover:not(:disabled) { background: var(--accent-hi); transform: translateY(-1px) }
.send-btn:active:not(:disabled) { transform: none }
.send-btn:disabled {
  background: color-mix(in oklab, var(--text-faint) 15%, transparent);
  color: var(--text-faint); cursor: default;
}
/* 停止：红但圆润，和「发送」同一个位置，视线不用找 */
.send-btn.stop { background: color-mix(in oklab, var(--bad) 86%, var(--surface)) }
.send-btn.stop:hover:not(:disabled) { background: var(--bad) }

/* ---------- 统计栏：一条极淡的状态线，压在输入卡上方 ---------- */
.coach-stats {
  flex: 0 0 auto; display: flex; align-items: center; gap: 12px; overflow: hidden;
  padding: 5px 12px 3px; border-top: 1px solid var(--border);
  font-size: 10.5px; color: var(--text-faint); background: var(--surface);
}
.cs-item { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap }
.cs-item.ok { color: color-mix(in oklab, var(--ok, #34a853) 70%, var(--text-dim)) }

/* 正文可选：思考区、时间戳这些不需要选的保持默认 */
.msg .bubble, .msg .msg-acts { user-select: text }

/* ---------- archify 交互图形 ---------- */
.archify-slot { margin: 8px 0; border: 1px solid var(--border); border-radius: var(--r-sm, 8px); overflow: hidden; background: var(--surface-2) }
.archify-head {
  display: flex; align-items: center; gap: 8px; padding: 4px 10px;
  font-size: 11px; color: var(--text-dim); border-bottom: 1px solid var(--border);
}
.archify-open {
  margin-left: auto; border: 1px solid var(--border); background: var(--surface);
  border-radius: var(--r-sm, 6px); padding: 1px 8px; font-size: 10.5px; color: var(--text-dim); cursor: pointer;
}
.archify-open:hover { color: var(--text); border-color: var(--text-faint) }
.archify-body { padding: 6px }
.archify-frame { display: block; width: 100%; height: 420px; border: 0; background: transparent; border-radius: 6px }
.archify-err { padding: 6px 4px; font-size: 11.5px; color: var(--bad) }
.archify-fallback { margin: 0; padding: 8px; font-size: 11px; white-space: pre-wrap; max-height: 260px; overflow: auto }

/* ---------- 调试 ---------- */
.dbg-bar {
  flex: 0 0 auto; display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
  padding: 4px 10px; border-bottom: 1px solid var(--border);
  background: color-mix(in oklab, var(--warn) 7%, var(--surface-2));
  font-size: 11.5px;
}
.dbg-bar.done { background: var(--surface-2) }
.dbg-dot { width: 7px; height: 7px; border-radius: 50%; flex: 0 0 auto }
.dbg-dot.pause { background: var(--warn) }
.dbg-dot.run { background: var(--accent); animation: blink 1.1s infinite }
.dbg-dot.done { background: var(--ok) }
.dbg-status { color: var(--text); white-space: nowrap }

.dbg-wrap { display: grid; gap: 10px }
.dbg-note {
  display: flex; gap: 6px; align-items: flex-start; padding: 6px 9px;
  border-radius: var(--r-sm); line-height: 1.5; color: var(--text-dim);
  background: color-mix(in oklab, var(--warn) 8%, var(--surface-2));
  border: 1px solid color-mix(in oklab, var(--warn) 22%, var(--border));
}
.dbg-grid { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--sp-3); align-items: start }
.dbg-sec { min-width: 0 }
.dbg-sec h4 { margin: 0 0 5px; font-size: 11px; font-weight: 650; color: var(--text-faint); letter-spacing: .03em }
.frame-row {
  display: flex; gap: 8px; justify-content: space-between; padding: 2px 6px;
  border-radius: var(--r-sm); font-family: var(--mono); font-size: 11.5px; color: var(--text-dim);
}
.frame-row.top { background: color-mix(in oklab, var(--warn) 10%, transparent); color: var(--text) }
.f-at { color: var(--text-faint); font-size: 10.5px; white-space: nowrap }
.dbg-logs summary { font-size: 11px; color: var(--text-faint); cursor: pointer }
.dbg-logs[open] summary { margin-bottom: 4px }
.dbg-hint { font-size: 10.5px; color: var(--text-faint); line-height: 1.5 }

/* 回放进度条：贴在控制条下面，拖动直接跳步 */

/* 场景脚本预览：只在暂停到场景那几行时出现 */
.dbg-driver { border: 1px solid color-mix(in oklab, var(--accent) 20%, var(--border)); border-radius: var(--r-sm); overflow: hidden }
.dbg-driver-head {
  padding: 3px 9px; font-size: 10.5px; color: var(--accent-2);
  background: color-mix(in oklab, var(--accent) 7%, var(--surface-2));
}
.dbg-driver pre { margin: 0; padding: 6px 8px; font-family: var(--mono); font-size: 11px; line-height: 1.55; white-space: pre-wrap; word-break: break-word; color: var(--text-dim) }
.drv-line { display: block; padding-left: 26px; text-indent: -26px }
.drv-line.act {
  color: var(--text); background: color-mix(in oklab, var(--warn) 15%, transparent);
  box-shadow: inset 2px 0 0 var(--warn);
}
/* 走过但不是当前步的行：淡淡的「来过」标记，和亮色的当前行区分开 */
.drv-line.hit { color: var(--text-dim); background: color-mix(in oklab, var(--accent) 5%, transparent) }

/* 两栏对照：你的代码 | 场景脚本。窄屏叠成上下 */
.trace-grid { display: grid; grid-template-columns: 1fr 1fr; gap: var(--sp-3); align-items: start }
@media (max-width: 1120px) { .trace-grid { grid-template-columns: 1fr } }
.trace-code {
  min-width: 0; border: 1px solid var(--border); border-radius: var(--r-sm);
  background: var(--surface-2); overflow: hidden;
}
.trace-code h4 {
  margin: 0; padding: 4px 9px; font-size: 11px; font-weight: 650; color: var(--text-faint);
  letter-spacing: .03em; border-bottom: 1px solid var(--border);
  background: color-mix(in oklab, var(--surface-3) 60%, transparent);
}
.trace-here { color: var(--warn); font-weight: 600; letter-spacing: 0 }
.trace-code pre {
  margin: 0; padding: 6px 8px; max-height: 300px; overflow: auto;
  font-family: var(--mono); font-size: 11px; line-height: 1.55;
  white-space: pre-wrap; word-break: break-word; color: var(--text-dim);
}
.trace-code .drv-line.act {
  color: var(--text); background: color-mix(in oklab, var(--warn) 18%, transparent);
  box-shadow: inset 2px 0 0 var(--warn);
}

@media (max-width: 1120px) {
  .wbody { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1.4fr) minmax(0, 1fr); overflow: auto }
  /* 窄屏是单列两行，Bot 飞出去后编辑器要吃掉整列 */
  .wbody.solo-main { grid-template-rows: minmax(0, 1fr) }
  .wmain { grid-template-rows: minmax(0, 1fr) minmax(180px, 38%) }
  .hidden-sm { display: none }
}

/* 矮窗口（独立窗被拉成横条，或者拿了台 13 寸的笔记本）：
   固定的百分比行会把编辑器压成几行——这里改成「先给编辑器一个能看的行数」，
   放不下的部分整体滚动，而不是把正在写的那半屏切掉。 */
@media (max-height: 700px) {
  .wmain { grid-template-rows: minmax(200px, 1fr) minmax(150px, 40%) }
}
@media (max-width: 1120px) and (max-height: 700px) {
  /* 两段都各给足：Bot 面板低于 ~360 时，头部、消息区和输入框会挤在一起互相盖住 */
  .wbody { grid-template-rows: minmax(360px, 1.4fr) minmax(360px, 1fr); overflow: auto }
  .wmain { grid-template-rows: minmax(200px, 1fr) minmax(150px, 38%) }
}
</style>