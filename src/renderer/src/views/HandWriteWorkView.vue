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
import { computed, nextTick, onActivated, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import CodeEditor from '../components/CodeEditor.vue'
import Icon from '../components/Icon.vue'
import { toast } from '../lib/ui'
import { ipc } from '../lib/ipc'
import { renderCoachMd, unb64Utf8 } from '../lib/coach-md'
import { diagnoseSyntax } from '@shared/code-diagnose.mjs'
import type { CoachDeltaEvent, CoachMsg, CoachRun, CoachSession, CoachState, DebugTrace } from '@shared/api'
import type { EndpointConfig } from '@shared/types'

type SyntaxDiag = NonNullable<ReturnType<typeof diagnoseSyntax>>

const route = useRoute()
const router = useRouter()
const id = computed(() => String(route.params.id ?? ''))

const loading = ref(true)
const error = ref('')
const session = ref<CoachSession | null>(null)
const code = ref('')
const driver = ref('')
const msgs = ref<CoachMsg[]>([])
const state = ref<CoachState>({ tried: [], found: [], next: '' })
const run = ref<CoachRun | null>(null)
const syntax = ref<SyntaxDiag | null>(null)
const draft = ref('')
const asking = ref(false)
const running = ref(false)
const resetArm = ref(false)
const tab = ref<'cases' | 'out' | 'debug'>('cases')
const editorMin = 360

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

/* ---------------- 调试：执行轨迹回放 ---------------- */
/**
 * 点「调试」= 把他的代码 + 场景脚本完整跑一遍，录下每一步执行到哪一行，
 * 然后在这里逐行回放（你的代码 | 场景脚本 两栏对照）。他要的是看懂执行顺序，
 * 不是断点单步——旧的断点交互 2026-11 已按这个定位整个换掉。
 */
const trace = ref<DebugTrace | null>(null)
const traceIdx = ref(0)
const traceBusy = ref(false)
const playing = ref(false)
let playTimer: ReturnType<typeof setInterval> | null = null
const PLAY_MS = 260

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
const entry = computed(() => profile.value?.entry ?? '')

/** 回放当前步：这一步停在哪份代码的第几行 */
const curStep = computed(() => trace.value?.steps[traceIdx.value] ?? null)
/** 两栏代码的行数组（回放高亮用） */
const codeLines = computed(() => String(code.value ?? '').split('\n'))
const driverLines = computed(() => String(driver.value ?? '').split('\n'))

/** 编辑器里高亮哪一行：只有当前步落在用户代码里才标 */
const activeLine = computed(() => (curStep.value?.file === 'user' ? curStep.value.line : null))

/** 已经执行过的行（0..traceIdx 之间出现过的）：淡色标记「走过」，当前行才是亮色 */
const hitUser = computed(() => {
  const s = new Set<number>()
  const t = trace.value
  if (!t) return s
  for (let i = 0; i <= Math.min(traceIdx.value, t.steps.length - 1); i++) {
    if (t.steps[i].file === 'user') s.add(t.steps[i].line)
  }
  return s
})
const hitDriver = computed(() => {
  const s = new Set<number>()
  const t = trace.value
  if (!t) return s
  for (let i = 0; i <= Math.min(traceIdx.value, t.steps.length - 1); i++) {
    if (t.steps[i].file === 'driver') s.add(t.steps[i].line)
  }
  return s
})

function stopPlay() {
  playing.value = false
  if (playTimer) { clearInterval(playTimer); playTimer = null }
}
function startPlay() {
  const t = trace.value
  if (!t?.steps.length) return
  if (traceIdx.value >= t.steps.length - 1) traceIdx.value = 0
  playing.value = true
  if (playTimer) clearInterval(playTimer)
  playTimer = setInterval(() => {
    const tr = trace.value
    if (!tr || traceIdx.value >= tr.steps.length - 1) { stopPlay(); return }
    traceIdx.value += 1
  }, PLAY_MS)
}
function stepFwd() {
  const t = trace.value
  if (!t) return
  stopPlay()
  if (traceIdx.value < t.steps.length - 1) traceIdx.value += 1
}
function stepBack() {
  stopPlay()
  if (traceIdx.value > 0) traceIdx.value -= 1
}
function seek(i: number) {
  stopPlay()
  traceIdx.value = Math.max(0, Math.min(i, (trace.value?.steps.length ?? 1) - 1))
}

/** 回放状态一句话：第几步、停在哪份代码第几行、在哪个函数里 */
const traceStatus = computed(() => {
  const t = trace.value
  const c = curStep.value
  if (!t) return ''
  if (!t.steps.length) return t.note || '没有记录到任何一行'
  const where = c!.file === 'driver' ? `场景脚本第 ${c!.line} 行` : `你的代码第 ${c!.line} 行`
  const fn = c!.fn && !['顶层代码', '场景脚本'].includes(c!.fn) ? ` · ${c!.fn}()` : ''
  return `第 ${traceIdx.value + 1}/${t.steps.length} 步 · ${where}${fn}`
})

/** 关掉回放：本地清掉，主进程窗口兜底回收（正常情况下录制完窗口已经自己关了） */
async function closeTrace() {
  stopPlay()
  trace.value = null
  try { await ipc.handwrite.debugStop(id.value) } catch { /* 会话已经没了也一样 */ }
}

async function startTrace() {
  if (traceBusy.value || !profile.value) return
  traceBusy.value = true
  try {
    const t = await ipc.handwrite.debugTrace(id.value, code.value, driver.value)
    if (!t.ok) {
      toast.err(t.note || t.error?.message || '调试没起来')
      return
    }
    trace.value = t
    traceIdx.value = 0
    tab.value = 'debug'
    if (t.steps.length) startPlay()
    if (t.truncated) toast.info(t.note)
  } catch (e: unknown) {
    toast.err(`调试没起来：${e instanceof Error ? e.message : String(e)}`)
  } finally {
    traceBusy.value = false
  }
}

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
    trace.value = null
    // 这道题上次选的模型（没选过就是 null = 跟随设置）
    selectedEndpointId.value = s.endpointId ?? ''
    // 打开时先扫一遍：上次留下的代码里要是有语法错，进来就看得见，不用等跑一次
    syntax.value = diagnoseSyntax(s.code)
    await scrollBottom()
  } catch (e: unknown) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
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
}

/* ---------------- 编辑器：实时语法 + 自动保存 ---------------- */

let syntaxTimer: ReturnType<typeof setTimeout> | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null

watch(code, (v) => {
  // 语法检查走本地扫描（不加 IPC）：要的是「打字时就红」，等一次往返就慢了
  if (syntaxTimer) clearTimeout(syntaxTimer)
  syntaxTimer = setTimeout(() => { syntax.value = diagnoseSyntax(v) }, 220)
  // 保存走防抖：每敲一个字发一次 IPC 没必要，但切走页面时必须已经存下
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => { void ipc.handwrite.coachCode(id.value, v).catch(() => {}) }, 800)
  // 代码一改，录好的轨迹就对不上了：回放必须作废，不能让高亮行指到错的地方
  if (trace.value) {
    stopPlay()
    trace.value = null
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

function jump(line: number) {
  editorRef.value?.focusLine?.(line)
}

/* ---------------- 运行 ---------------- */

async function doRun(script: string) {
  if (running.value) return
  running.value = true
  try {
    const r = await ipc.handwrite.coachRun(id.value, code.value, script)
    run.value = r
    driver.value = script
    // 有断言结果的轮次默认看「场景」，只有输出时看「输出」——别让人多点一次
    tab.value = r.cases.length ? 'cases' : 'out'
    toast.ok(r.ms ? `跑完了 · ${r.ms}ms` : '跑完了')
  } catch (e: unknown) {
    toast.err(`运行失败：${e instanceof Error ? e.message : String(e)}`)
  } finally {
    running.value = false
  }
}

/** 顶部/面板的运行按钮：重跑最近一次场景 */
function runNow() {
  if (!driver.value.trim()) {
    toast.info('还没有场景可跑：先在右边问一句「什么样才算写对了」')
    return
  }
  void doRun(driver.value)
}

/* ---------------- 对话 ---------------- */

async function scrollBottom() {
  await nextTick()
  const el = scrollEl.value
  if (!el) return
  el.scrollTop = el.scrollHeight
  // 消息里可能有刚插入的场景卡片/代码块，下一帧高度才定；只滚一次会停在半截
  requestAnimationFrame(() => { if (el) el.scrollTop = el.scrollHeight })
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
    if (r.msg.scenario) driver.value = r.msg.scenario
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
    const errText = `（这次没连上模型：${msg}）\n\n首选端点和备用端点都没回。可以：① 起一下本地模型服务；② 去「设置 → AI 端点」看哪个端点还活着；③ 对话头右上角换个模型再问。代码和对话都还在。`
    if (i >= 0) msgs.value.splice(i, 1, {
      id: -Date.now(), role: 'coach', text: errText, scenario: null, reasoning: null, reasoningZh: null, run: null, at: nowText()
    })
    else msgs.value.push({ id: -Date.now(), role: 'coach', text: errText, scenario: null, reasoning: null, reasoningZh: null, run: null, at: nowText() })
    if (/端点|endpoint/i.test(msg)) toast.err('没连上模型：去「设置」看端点，或换个模型')
  } finally {
    asking.value = false
    void scrollBottom()
  }
}

/** 聊天里那个场景卡片上的「跑这段」 */
function runMsgScenario(m: CoachMsg) {
  if (m.scenario) void doRun(m.scenario)
}

/** 第一次进来、还没聊过：一个按钮代替「我不知道该问什么」 */
function askForScenario() {
  void ask(`什么样才算${entry.value}写对了？先给我一个场景，我自己跑一遍看看。`)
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
    await closeTrace()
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
const hasRun = computed(() => !!run.value && (!!run.value.error || run.value.cases.length > 0 || run.value.logs.length > 0))

onMounted(() => {
  void load()
  void loadModelLabel()
  // 主进程的思考/正文增量推送：整个组件生命周期挂着，换题由 handwriteId 过滤
  offDelta = window.forgeEvents.onCoachDelta(onCoachDelta)
})
// KeepAlive 回来时只在「题目换了」的情况下重载（同一个题不该把对话重新拉一遍）
onActivated(() => {
  if (session.value && session.value.profile.id !== id.value) {
    void closeTrace()
    void load()
  }
  // 端点列表每次激活都要重拉：去设置里加了新端点/改了路由再切回来，下拉必须跟上。
  // （KeepAlive 复用实例，onMounted 不再跑；这里只刷模型标签，不动对话状态）
  void loadModelLabel()
})
onBeforeUnmount(() => {
  if (syntaxTimer) clearTimeout(syntaxTimer)
  if (saveTimer) clearTimeout(saveTimer)
  stopPlay()
  offDelta?.()
  offDelta = null
  // 离开页面：调试窗口必须关（它是真的在跑代码，不能留着）
  void closeTrace()
  // 离开页面立刻落一次盘，不等防抖
  if (session.value) void ipc.handwrite.coachCode(id.value, code.value).catch(() => {})
})
</script>

<template>
  <div class="work">
    <!-- 顶栏：题目 + 参考接口。这只是题目给的参考形状，不是规格——他写成 class、
         换名字都行，场景由 bot 按他当前的代码自适应生成 -->
    <header class="whead">
      <button class="icon-btn" title="返回列表" aria-label="返回手写题列表" @click="router.back()">
        <Icon name="arrowLeft" :size="16" />
      </button>
      <div class="wtitle">
        <h1>{{ profile?.title ?? '手写代码' }}</h1>
        <p class="wbrief">{{ profile?.brief }}</p>
      </div>
      <div v-if="profile" class="wsig" title="参考形状，不是规格——用你自己的写法，场景会跟着你的代码生成">
        <span class="wsig-label">参考接口</span>
        <code>{{ profile.signature }}</code>
      </div>
      <span class="grow" />
      <span v-if="state.tried.length || state.found.length" class="micro faint hidden-sm">
        场景 {{ state.tried.length }} · 指出问题 {{ state.found.length }}
      </span>
      <button class="btn ghost" :class="{ arm: resetArm }" @click="reset">
        <Icon name="refresh" :size="14" /> {{ resetArm ? '再点一次就清空' : '从头再来' }}
      </button>
    </header>

    <div v-if="loading" class="loading card">载入工作台…</div>
    <div v-else-if="error" class="loading card error">
      <b>工作台没打开</b>
      <span>{{ error }}</span>
      <button class="btn" @click="load">重试</button>
    </div>

    <div v-else class="wbody">
      <!-- ============ 左：编辑器 + 运行响应 ============ -->
      <section class="wmain">
        <div class="pane ed">
          <div class="pane-head">
            <span class="pane-t">编辑器</span>
            <span v-if="syntaxText" class="syntax-chip" :title="syntax?.fix ?? ''">
              <Icon name="alert" :size="12" /> {{ syntaxText }}
            </span>
            <span v-else class="micro faint ok-chip"><Icon name="check" :size="12" /> 语法没问题</span>
            <span class="grow" />
            <span class="micro faint">Ctrl + Enter 运行</span>
            <button v-if="!trace" class="btn sm" :disabled="traceBusy" title="完整跑一遍并录下每一步执行到哪一行，然后逐行回放" @click="startTrace">
              <Icon name="bug" :size="12" /> {{ traceBusy ? '录制中…' : '调试' }}
            </button>
          </div>

          <!-- 回放控制条：只在有轨迹时占一行，平时不存在，不挤压编辑区 -->
          <div v-if="trace" class="dbg-bar">
            <span class="dbg-dot" :class="playing ? 'run' : 'pause'" />
            <span class="dbg-status">{{ traceStatus }}</span>
            <span class="grow" />
            <button class="btn xs" :disabled="traceIdx <= 0" title="上一步" @click="stepBack">← 上一步</button>
            <button class="btn xs" :disabled="!trace.steps.length" :title="playing ? '暂停' : '自动播放'" @click="playing ? stopPlay() : startPlay()">
              {{ playing ? '⏸ 暂停' : '▶ 播放' }}
            </button>
            <button class="btn xs" :disabled="!trace || traceIdx >= trace.steps.length - 1" title="下一步" @click="stepFwd">下一步 →</button>
            <button class="btn xs ghost" title="关掉回放" @click="closeTrace">
              <Icon name="close" :size="11" /> 停止
            </button>
          </div>
          <div v-if="trace && trace.steps.length > 1" class="trace-seek">
            <input
              type="range" min="0" :max="trace.steps.length - 1" :value="traceIdx"
              @input="seek(Number(($event.target as HTMLInputElement).value))"
            >
          </div>

          <div class="ed-scroll">
            <CodeEditor
              ref="editorRef"
              v-model="code"
              :min-height="editorMin"
              :marks="marks"
              :breakpoints="[]"
              :active-line="activeLine"
              @run="runNow"
            />
          </div>
        </div>

        <div class="pane resp">
          <div class="pane-head">
            <span class="pane-t">运行响应</span>
            <div class="seg tiny-seg">
              <button type="button" :class="{ on: tab === 'cases' }" @click="tab = 'cases'">
                场景 <span v-if="run?.cases.length" class="n">{{ greenCount }}/{{ run.cases.length }}</span>
              </button>
              <button type="button" :class="{ on: tab === 'out' }" @click="tab = 'out'">
                输出 <span v-if="run?.logs.length" class="n">{{ run.logs.length }}</span>
              </button>
              <button v-if="trace" type="button" :class="{ on: tab === 'debug' }" @click="tab = 'debug'">
                调试 <span v-if="trace.steps.length" class="n">{{ trace.steps.length }}</span>
              </button>
            </div>
            <span class="grow" />
            <span v-if="run && tab !== 'debug'" class="micro faint num">{{ run.ms }}ms</span>
            <button class="btn sm" :disabled="running || !driver.trim()" @click="runNow">
              <Icon name="play" :size="12" /> {{ running ? '跑着…' : '运行' }}
            </button>
          </div>

          <div class="resp-body">
            <!-- 调试回放：你的代码 | 场景脚本 两栏对照，按执行顺序逐行高亮。
                 录制已完成（主进程跑完就关窗口），这里只是回放，不依赖「正在执行」 -->
            <template v-if="tab === 'debug' && trace">
              <div class="dbg-wrap">
                <div v-if="trace.note" class="dbg-note"><Icon name="info" :size="12" /> {{ trace.note }}</div>
                <div v-if="trace.error" class="errbox dbg-err">
                  <div class="err-t">{{ trace.error.message }}</div>
                  <p v-if="trace.error.line" class="err-at">
                    {{ trace.error.file === 'driver' ? '场景脚本' : '你的代码' }}第 {{ trace.error.line }} 行附近抛的
                  </p>
                </div>

                <div v-if="!trace.steps.length" class="cases-none">
                  没有记录到任何一行——代码可能只有函数声明（声明本身不会逐行执行），或者场景里没有真正调用它。
                </div>

                <template v-else>
                  <!-- 两栏对照：左边是他写的，右边是 bot 给的运行代码。哪边在执行，哪边亮 -->
                  <div class="trace-grid">
                    <section class="trace-code">
                      <h4>你的代码 <span v-if="curStep?.file === 'user'" class="trace-here">← 执行到这里</span></h4>
                      <pre><span
                        v-for="(ln, i) in codeLines" :key="i"
                        class="drv-line" :class="{ act: curStep?.file === 'user' && i + 1 === curStep.line, hit: hitUser.has(i + 1) && !(curStep?.file === 'user' && i + 1 === curStep.line) }"
                      >{{ i + 1 }}  {{ ln }}</span></pre>
                    </section>
                    <section class="trace-code">
                      <h4>场景脚本（运行代码） <span v-if="curStep?.file === 'driver'" class="trace-here">← 执行到这里</span></h4>
                      <pre v-if="driver"><span
                        v-for="(ln, i) in driverLines" :key="i"
                        class="drv-line" :class="{ act: curStep?.file === 'driver' && i + 1 === curStep.line, hit: hitDriver.has(i + 1) && !(curStep?.file === 'driver' && i + 1 === curStep.line) }"
                      >{{ i + 1 }}  {{ ln }}</span></pre>
                      <div v-else class="cases-none">这道题还没有场景脚本——调试只跑了你的代码顶层。</div>
                    </section>
                  </div>

                  <div class="dbg-grid">
                    <section class="dbg-sec">
                      <h4>这一步的变量 <span class="micro faint">{{ curStep?.vars.length ?? 0 }}</span></h4>
                      <div v-if="!curStep?.vars.length" class="cases-none">这一步没有局部变量</div>
                      <div v-for="v in curStep?.vars ?? []" :key="v.name" class="var-row">
                        <span class="v-name">{{ v.name }}</span>
                        <span class="v-type">{{ v.type }}</span>
                        <span class="v-val" :title="v.value">{{ v.value }}</span>
                      </div>
                    </section>
                    <section class="dbg-sec">
                      <h4>输出 <span class="micro faint">{{ trace.logs.length }}</span></h4>
                      <div v-if="!trace.logs.length" class="cases-none">整次执行没有 console 输出。</div>
                      <div v-for="(l, i) in trace.logs" :key="i" class="logline" :class="l.level">
                        <span class="lv">{{ l.level }}</span>
                        <span class="tx">{{ l.text }}</span>
                      </div>
                    </section>
                  </div>
                </template>

                <div class="dbg-hint">
                  点「调试」会完整跑一遍并录下每一步：执行到哪一行、当时变量是什么。回放可以播、可以逐步走、可以拖进度条。只记录同步执行：await / Promise 之后的代码不会出现在轨迹里。
                </div>
              </div>
            </template>

            <!-- 空态：第一次进来这里什么都没有，得告诉他「这里会有什么」 -->
            <div v-else-if="!hasRun" class="resp-empty">
              <Icon name="zap" :size="20" />
              <div>
                <b>这里跑的是「场景」，不是你的代码本身</b>
                <p>
                  场景是 bot 给的一小段调用：拿具体输入喂你写的 {{ entry }}，把结果和期望摆出来对比。
                  你没有场景时，这里就没东西可跑——去右边问一句就行。
                </p>
                <button class="btn" @click="askForScenario">让 Bot 给一个场景</button>
              </div>
            </div>

            <template v-else>
              <div v-if="run?.error" class="errbox">
                <div class="err-t">{{ run.error.diag?.title ?? run.error.message }}</div>
                <p v-if="run.error.diag?.reason" class="err-reason">{{ run.error.diag.reason }}</p>
                <p v-if="run.error.diag?.fix" class="err-fix"><b>怎么改</b> {{ run.error.diag.fix }}</p>
                <!-- 场景过时（他换了写法）：一键让 bot 按现在的代码重出一段，不用自己想措辞 -->
                <p v-if="run.error.diag?.adapt" class="err-adapt">
                  <button type="button" :disabled="asking" @click="ask('按我现在的代码重新出一段场景')">按我的代码重出场景</button>
                </p>
                <p v-if="run.error.line" class="err-at">
                  第 {{ run.error.line }} 行
                  <button type="button" @click="jump(run.error!.line!)">跳到这一行</button>
                </p>
                <details v-if="!run.error.diag">
                  <summary>V8 的原话</summary>
                  <pre>{{ run.error.message }}</pre>
                </details>
              </div>

              <!-- 场景：每条断言一行。绿的也要列出来——「这几种情况都扛住了」和「只剩这一种没过」
                   是两种完全不同的进度感受 -->
              <div v-if="tab === 'cases'" class="cases">
                <div v-if="!run?.cases.length" class="cases-none">
                  {{ run?.error ? '代码没跑起来，断言一条都没执行到。' : '这段场景里没有写断言（same / ok）——只看输出就行。' }}
                </div>
                <div v-for="(c, i) in run?.cases ?? []" :key="i" class="case" :class="{ ok: c.ok }">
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
                <div v-if="!run?.logs.length" class="cases-none">这段场景里没有 console 输出。</div>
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
        </div>
      </section>

      <!-- ============ 右：bot ============ -->
      <aside class="pane coach">
        <div class="coach-head">
          <span class="avatar">B</span>
          <div class="coach-id">
            <b>Bot</b>
            <span>{{ modelLabel }}</span>
          </div>
          <span class="grow" />
          <!-- 清空/压缩只动对话，不动代码；都是两段式确认，防手滑 -->
          <button
            v-if="msgs.length > 1" type="button"
            class="model-pick" :class="{ arm: compressArm }" :disabled="compressing"
            title="把全部历史压成一段摘要，之后对话只带摘要 + 新轮次"
            @click="compressMsgs"
          >{{ compressArm ? '再点一次确认' : (compressing ? '压缩中…' : '压缩对话') }}</button>
          <button
            v-if="msgs.length > 1" type="button"
            class="model-pick" :class="{ arm: clearArm }"
            title="只清对话（代码、状态卡、断点都保留）"
            @click="clearMsgs"
          >{{ clearArm ? '再点一次确认' : '清空对话' }}</button>
          <!-- 每道题各记各的：换了只影响这一题，不连带别的题 -->
          <n-popselect :value="selectedEndpointId" :options="modelOptions" trigger="click" size="small" @update:value="chooseModel">
            <button type="button" class="model-pick" title="这道对话用哪个模型（只影响这一题）">
              <Icon name="layers" :size="12" /> 换模型 <Icon name="chevronDown" :size="11" />
            </button>
          </n-popselect>
        </div>

        <!-- 这条是兜底端点回的：留在对话区顶部，免得用户以为主力模型变笨了 -->
        <div v-if="fallbackNote" class="fb-tip">
          <Icon name="alert" :size="12" />
          <span class="grow">{{ fallbackNote }}</span>
          <button type="button" class="btn xs" @click="fallbackNote = ''">知道了</button>
        </div>

        <div ref="scrollEl" class="msgs" @click="onMdClick">
          <div v-for="m in msgs" :key="m.id" class="msg" :class="m.role" :data-stream="m.id === STREAM_ID ? '1' : undefined">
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

            <!-- 每条消息的操作：悬停才出现。复制拿 markdown 原文；删除的不计上下文 -->
            <div v-if="m.id !== STREAM_ID" class="msg-acts">
              <button type="button" class="msg-act" title="复制这条的 markdown 原文" @click="copyMsg(m)">复制</button>
              <button type="button" class="msg-act danger" title="删除这条（之后的对话不再把它算进上下文）" @click="delMsg(m)">删除</button>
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
              <div v-if="m.run" class="sc-run">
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
            <span class="msg-at">{{ clock(m.at) }}</span>
          </div>

          <div v-if="asking" class="typing">
            <span class="dots"><i /><i /><i /></span> 正在看你的代码…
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

        <div class="composer">
          <textarea
            v-model="draft"
            rows="2"
            placeholder="卡在哪就问什么。回车发送，Shift+回车换行"
            @keydown.enter.exact.prevent="ask()"
          />
          <button class="btn" :disabled="asking || !draft.trim()" @click="ask()">发送</button>
        </div>
      </aside>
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
.wsig { display: flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: var(--r-pill); background: var(--surface-2); border: 1px solid var(--border); flex: 0 1 auto; min-width: 0 }
.wsig-label { font-size: 10.5px; color: var(--text-faint); white-space: nowrap }
.wsig code { font-family: var(--mono); font-size: 11.5px; color: var(--accent-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis }
/* 「从头再来」四个字不能被挤成竖排：按钮不许换行不许压缩，空间不够时先让题目简介收窄 */
.whead .btn { flex: 0 0 auto; white-space: nowrap }
.wtitle { min-width: 120px }
.wbrief { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 42vw }
@media (max-width: 1360px) { .wsig { display: none } }
.btn.arm { color: var(--bad); border-color: color-mix(in oklab, var(--bad) 35%, var(--border)) }

.loading { margin: var(--sp-6); display: grid; gap: var(--sp-2); justify-items: start }
.loading.error { color: var(--bad) }

/* ---------- 主体两栏 ---------- */
.wbody {
  flex: 1; min-height: 0; display: grid;
  grid-template-columns: minmax(0, 1.32fr) minmax(360px, 1fr);
  gap: var(--sp-3); padding: var(--sp-3);
}
.wmain { min-height: 0; display: grid; grid-template-rows: minmax(0, 1fr) minmax(210px, 46%); gap: var(--sp-3) }

.pane { min-height: 0; display: flex; flex-direction: column; background: var(--surface); border: 1px solid var(--border); border-radius: var(--r-lg); overflow: hidden }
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
.ed-scroll { flex: 1; min-height: 0; overflow: auto }

/* ---------- 运行响应 ---------- */
.tiny-seg { padding: 2px }
.tiny-seg button { padding: 3px 9px; font-size: 11.5px }
.resp-body { flex: 1; min-height: 0; overflow: auto; padding: 10px 12px; font-size: 12.5px }
.resp-empty { display: flex; gap: var(--sp-3); color: var(--text-dim); padding: var(--sp-2) }
.resp-empty > .ic { color: var(--text-faint) }
.resp-empty b { display: block; color: var(--text); font-size: var(--fs-base); margin-bottom: 4px }
.resp-empty p { margin: 0 0 var(--sp-3); line-height: 1.6; max-width: 62ch }

.errbox {
  border: 1px solid color-mix(in oklab, var(--bad) 26%, var(--border));
  background: color-mix(in oklab, var(--bad) 5%, var(--surface));
  border-radius: var(--r-md); padding: var(--sp-3);
  display: grid; gap: 6px; margin-bottom: var(--sp-3);
}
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

/* ---------- 教练 ---------- */
.coach-head { flex: 0 0 auto; display: flex; align-items: center; gap: var(--sp-2); padding: 8px 12px; border-bottom: 1px solid var(--border); background: var(--surface-2) }
.avatar {
  width: 28px; height: 28px; border-radius: 50%; display: grid; place-content: center;
  background: linear-gradient(140deg, var(--accent), var(--purple)); color: #fff;
  font-size: 12px; font-weight: 700;
}
.coach-id { display: grid; gap: 1px; min-width: 0 }
.coach-id b { font-size: var(--fs-base) }
.coach-id span { font-size: 10.5px; color: var(--text-faint) }
/* 「换模型」是个低频动作，做成描边小按钮，不跟「发送」抢视觉权重 */
.model-pick {
  display: inline-flex; align-items: center; gap: 4px; flex: 0 0 auto;
  border: 1px solid var(--border); background: var(--surface); color: var(--text-dim);
  font: inherit; font-size: 11px; padding: 3px 7px; border-radius: var(--r-sm); cursor: pointer;
  transition: border-color var(--dur-fast), color var(--dur-fast), background-color var(--dur-fast)
}
.model-pick:hover { border-color: var(--accent); color: var(--text); background: var(--surface-2) }
.model-pick:focus-visible { box-shadow: var(--ring-soft) }
/* 两段式确认态：第二次点才执行，颜色提示「这一次会真的动手」 */
.model-pick.arm { color: var(--bad); border-color: color-mix(in oklab, var(--bad) 35%, var(--border)) }
.model-pick:disabled { opacity: .55; cursor: default }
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

.msgs { flex: 1; min-height: 0; overflow: auto; padding: 12px; display: flex; flex-direction: column; gap: 12px }
.msg { display: flex; flex-direction: column; gap: 5px; max-width: 94% }
.msg.user { align-self: flex-end; align-items: flex-end }
.msg.coach { align-self: flex-start }
.bubble {
  padding: 8px 11px; border-radius: var(--r-md); font-size: 12.5px; line-height: 1.65;
  border: 1px solid var(--border); background: var(--surface-2); color: var(--text);
  word-break: break-word;
}
.msg.user .bubble { background: var(--accent); color: var(--on-accent); border-color: transparent }
.bubble-text { white-space: pre-wrap }
.bubble-code {
  margin: 6px 0; padding: 8px 10px; white-space: pre-wrap; word-break: break-word;
  font-family: var(--mono); font-size: 11.5px; background: var(--surface-3); color: var(--text);
  border-radius: var(--r-sm); border: 1px solid var(--border);
}
.msg-at { font-size: 10px; color: var(--text-faint) }

/* 思考过程：左侧竖线 + 灰底，等宽小字，限高滚动；收起时只占一行摘要 */
.think {
  border-left: 2px solid color-mix(in oklab, var(--accent) 35%, var(--border));
  background: color-mix(in oklab, var(--surface-2) 60%, transparent);
  border-radius: 0 var(--r-sm) var(--r-sm) 0; padding: 5px 9px; max-width: 100%;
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
.sc-bad { color: var(--bad) }
.sc-mix { color: var(--text-dim) }
.sc-mix .g { color: var(--ok) }
.sc-mix .r { color: var(--bad) }

.typing { display: flex; align-items: center; gap: 7px; font-size: 11.5px; color: var(--text-faint); padding: 2px 4px }
.dots { display: inline-flex; gap: 3px }
.dots i { width: 4px; height: 4px; border-radius: 50%; background: var(--text-faint); animation: blink 1.1s infinite }
.dots i:nth-child(2) { animation-delay: .18s }
.dots i:nth-child(3) { animation-delay: .36s }
@keyframes blink { 0%, 60%, 100% { opacity: .25 } 30% { opacity: 1 } }

.composer { flex: 0 0 auto; display: flex; gap: var(--sp-2); align-items: flex-end; padding: 8px 10px; border-top: 1px solid var(--border); background: var(--surface-2) }

/* ---------- 统计栏：像状态条一样贴在输入框上沿，没数据的项自动消失 ---------- */
.coach-stats {
  flex: 0 0 auto; display: flex; align-items: center; gap: 14px;
  padding: 4px 12px; border-top: 1px solid var(--border);
  font-size: 11px; color: var(--text-faint); background: var(--surface-2);
}
.cs-item { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap }
.cs-item.ok { color: color-mix(in oklab, var(--ok, #34a853) 70%, var(--text-dim)) }

/* ---------- 消息操作（复制/删除）：悬停出现，流式那条没有 ---------- */
.msg { position: relative }
.msg-acts {
  display: none; gap: 2px; margin-top: -2px; padding: 0 2px;
}
.msg:hover .msg-acts { display: inline-flex }
.msg-act {
  border: 0; background: none; padding: 2px 6px; border-radius: var(--r-sm, 6px);
  font-size: 10.5px; color: var(--text-faint); cursor: pointer;
}
.msg-act:hover { background: var(--surface-2); color: var(--text-dim) }
.msg-act.danger:hover { color: var(--bad) }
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
.composer textarea {
  flex: 1 1 auto; min-width: 0; resize: none; padding: 7px 9px; font-family: var(--font);
  font-size: 12.5px; line-height: 1.5; border-radius: var(--r-md); background: var(--surface);
  border: 1px solid var(--border); color: var(--text);
}
.composer textarea:focus { outline: none; border-color: var(--accent); box-shadow: var(--ring-soft) }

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
.dbg-grid { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, .85fr); gap: var(--sp-3); align-items: start }
.dbg-sec { min-width: 0 }
.dbg-sec h4 { margin: 0 0 5px; font-size: 11px; font-weight: 650; color: var(--text-faint); letter-spacing: .03em }
.var-row {
  display: flex; align-items: baseline; gap: 6px; padding: 2px 0;
  font-family: var(--mono); font-size: 11.5px;
  border-bottom: 1px dashed color-mix(in oklab, var(--border) 70%, transparent);
}
.v-name { flex: 0 0 auto; max-width: 36%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--accent-2) }
.v-type { flex: 0 0 auto; font-size: 10px; color: var(--text-faint) }
.v-val { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-dim) }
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
.trace-seek { flex: 0 0 auto; padding: 0 10px 4px; background: var(--surface-2); border-bottom: 1px solid var(--border) }
.trace-seek input[type='range'] { width: 100%; accent-color: var(--accent); height: 18px }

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
  .wmain { grid-template-rows: minmax(0, 1fr) minmax(180px, 38%) }
  .hidden-sm { display: none }
}
</style>