/**
 * 手写工作台的调试器：会话式单步——和浏览器调试器一个手感。
 *
 * 2026-12 按用户定位重做。上一版是「完整跑一遍录轨迹、界面上回放」，
 * 实测做成了视频播放：点「下一步」只是挪回放指针，代码并没有在执行。
 * 所以改成会话保活：停在第 1 行，每点一次「下一步」才真正执行一行，
 * 变量面板跟着这一帧实时变。
 *
 * 单步的实现是「全行断点」：脚本解析完，给他代码 + 场景脚本的每一行挂断点，
 * 「下一步」= resume，V8 停在下一个断点行。好处是只在自己的代码里停——
 * 进函数体、check 回调、循环重入都能逐行停（stepInto 一进 check/same 的
 * 实现帧就被放行、箭头函数体停不住，实测踩过）；「继续」= 摘掉全部断点
 * 再 resume，一口气跑到结束。
 *
 * 为什么要哨兵行：入口行是 class 声明时不可停，V8 会把行断点滑进从未被
 * 调用的 constructor，顶层代码没人拦、一口气跑完（实测踩过）。哨兵是
 * 表达式语句，必定可停，断点设在它上面必中。
 *
 * 为什么还是隐藏窗口 + CDP：shared/project-core.mjs 的 runLevel 是同步跑完给
 * 红绿结果的，没有「停在半路」的能力；要逐行就得有一个能被暂停的 V8。
 * Electron 自带的 webContents.debugger 正好，零第三方依赖。
 *
 * 三条边界（沿袭旧版，都是实测踩过的）：
 * 1) 用户代码不进应用自己的渲染进程。这个隐藏窗口没有 preload、没有 Node、
 *    contextIsolation 开着；窗口从不 show()，不会抢焦点。
 * 2) 代码拼成一个「函数体」再跑：const 声明才看得见场景脚本，行号映射稳定。
 * 3) 执行包在 setTimeout 里：抛错才是「真·未捕获」，才能停在出错那一行。
 *
 * 限制：只有同步执行能逐行停。await / Promise 之后的代码不会按行停。
 */
import { BrowserWindow } from 'electron'
import type { DebugSession, DebugPos, DebugVar, DebugInspect } from '../../shared/api'

/** 脚本的 sourceURL：断点按它找脚本，行号也按它算 */
const RUN_URL = 'forge-run.js'
/** 单步 / 放行之间的等待：超时多半是已经跑完（或死循环，由看门狗兜住） */
const STEP_WAIT_MS = 2500
/** 第一步（哨兵断点）的等待 */
const FIRST_WAIT_MS = 5000
/** 「继续」之后等多久认定代码还在跑：一秒内绝大多数场景都跑完了 */
const SKIP_WAIT_MS = 8000
/** 「是不是已经跑完了」的探测超时：超时说明渲染进程还在忙 */
const PROBE_MS = 700
/** 看门狗 pause 后给恢复响应的等待 */
const PROBE_PAUSE_MS = 1500
/** 最多给多少行挂断点：超长代码只保障前 400 行逐行 */
const MAX_BP_LINES = 400
const MAX_VARS = 12
const MAX_LOGS = 200

type PauseParams = any

interface Sess {
  qid: string
  win: BrowserWindow
  dbg: any
  scriptId: string
  /** 用户代码行数：行号超过它就是落在场景脚本里 */
  userLines: number
  /** 脚本最后一行（0 基，函数尾 `}`）：停在这 = 执行结束 */
  lastLine0: number
  /** 已挂的全行断点 id：debugStep 靠它们停，debugSkip 前要摘掉 */
  bps: string[]
  /** true = 现在正停在暂停态（有可检查的一帧） */
  paused: boolean
  /** 暂停帧的 callFrameId：悬停取值（evaluateOnCallFrame）必须有它；resume 后清空 */
  frameId: string | null
  /** true = 执行已经结束（跑完 / 抛错），没有下一步了 */
  done: boolean
  logs: { level: string; text: string }[]
  error: DebugSession['error']
  /** 事件队列 + 等待者：CDP 的暂停是事件，不是返回值，必须先攒再生效 */
  queue: PauseParams[]
  waiter: ((p: PauseParams | null) => void) | null
  parsed: string[]
  parsedWaiter: ((id: string | null) => void) | null
}

let session: Sess | null = null

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function hiddenWindow(): BrowserWindow {
  const win = new BrowserWindow({
    show: false,
    skipTaskbar: true,
    width: 720,
    height: 520,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // 隐藏窗口默认会被 Chromium 降频；单步要求时间片正常，否则步进节奏会飘
      backgroundThrottling: false,
      spellcheck: false
    }
  })
  return win
}

function onEvent(s: Sess, method: string, params: any) {
  if (method === 'Debugger.paused') {
    if (s.waiter) {
      const w = s.waiter
      s.waiter = null
      w(params)
    } else {
      s.queue.push(params)
    }
    return
  }
  if (method === 'Debugger.scriptParsed') {
    const url = String(params?.url ?? '')
    if (url === RUN_URL) {
      s.scriptId = String(params.scriptId)
      if (s.parsedWaiter) {
        const w = s.parsedWaiter
        s.parsedWaiter = null
        w(s.scriptId)
      } else {
        s.parsed.push(s.scriptId)
      }
    }
    return
  }
  if (method === 'Runtime.consoleAPICalled') {
    const text = (params.args ?? [])
      .map((a: any) => {
        if (a?.value !== undefined) return typeof a.value === 'string' ? a.value : String(a.value)
        return String(a?.description ?? a?.unserializableValue ?? '')
      })
      .join(' ')
    if (s.logs.length < MAX_LOGS) s.logs.push({ level: String(params.type ?? 'log'), text })
  }
}

/** 等下一个暂停事件；超时返回 null（说明没停，可能跑完了，也可能在死循环） */
function waitPause(s: Sess, ms: number): Promise<PauseParams | null> {
  if (s.queue.length) return Promise.resolve(s.queue.shift()!)
  return new Promise((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      s.waiter = null
      resolve(null)
    }, ms)
    s.waiter = (p) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(p)
    }
  })
}

function waitScript(s: Sess, ms: number): Promise<string | null> {
  if (s.scriptId) return Promise.resolve(s.scriptId)
  if (s.parsed.length) return Promise.resolve(s.parsed.shift()!)
  return new Promise((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      s.parsedWaiter = null
      resolve(null)
    }, ms)
    s.parsedWaiter = (id) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(id)
    }
  })
}

/**
 * 暂停行号 → 哪份代码的第几行。
 *
 * 脚本形状固定为（0 基）：
 *   第 0 行  `window.__forgeRun = function(){`   —— 包装行，回绕到这 = 跑完
 *   第 1 行  `; window.__forgeEntry = 1`          —— 哨兵行（概念上的「用户第 1 行」）
 *   第 2 行起 用户代码第 1 行起（0 基 L = 用户 L-1 行）
 *   之后     场景脚本第 1 行起（0 基 L = 场景 L-userLines-1 行）
 */
function mapLine(s: Sess, line0: number): { file: 'user' | 'driver'; line: number } {
  if (line0 >= 1 && line0 <= s.userLines + 1) return { file: 'user', line: line0 === 1 ? 1 : line0 - 1 }
  if (line0 > s.userLines + 1) return { file: 'driver', line: line0 - s.userLines - 1 }
  return { file: 'user', line: 1 }
}

/**
 * 把「用户代码 + 场景脚本」拼成一条 sourceURL 脚本。
 *
 * 导出是为了让「真实浏览器运行」（handwrite-run-browser.ts）和单步调试共用同一份
 * 拼装规则——两边的行号映射必须一模一样，否则同一个错误在两个入口会标到不同行。
 */
export function buildScript(code: string, driver: string): string {
  const body = String(code ?? '').replace(/\s+$/, '')
  const drv = String(driver ?? '').replace(/\s+$/, '')
  const inner = [`; window.__forgeEntry = 1`, body].filter((x) => x).join('\n')
  const tail = drv ? `\n${drv}` : ''
  return `window.__forgeRun = function(){\n${inner}${tail}\n}\n//# sourceURL=${RUN_URL}`
}

function userLineCount(code: string): number {
  const body = String(code ?? '').replace(/\s+$/, '')
  return body ? body.split('\n').length : 0
}

/**
 * 页面里预装的小工具。
 *
 * 1) console 覆写成「先格式化成一句人话再交给原生 console」——这样 CDP 事件里
 *    拿到的是字符串，不用为了打印一个对象再反向序列化一次；
 * 2) 场景脚本会用 check/same/ok，调试时也照常定义，否则一进来就是
 *    "check is not defined"，人会以为是自己的代码坏了。
 */
export function preamble(opts: { collect?: boolean } = {}): string {
  const collect = opts.collect === true
  return `(function(){
  if (window.__forgeInstalled) return 'ok'
  window.__forgeInstalled = true
  window.__forgeDone = false
  window.__forgeCases = []
  window.__forgeWaits = []
  /** 收集态才有用：真实浏览器运行靠它把 console 输出带回去，单步调试读 CDP 事件 */
  window.__forgeLogs = []
  function errText(e) {
    try { return String((e && e.message) || e) } catch (err) { return '抛了一个错' }
  }
  function lineOf(e) {
    var st = String((e && e.stack) || '')
    var at = st.indexOf('${RUN_URL}:') // 行号前缀，避免正则转义层数出错
    if (at < 0) return 0
    var rest = st.slice(at + '${RUN_URL}:'.length)
    var m = /^[0-9]+/.exec(rest)
    return m ? Number(m[0]) : 0
  }
  window.__forgeSettle = function () { return Promise.allSettled(window.__forgeWaits) }
  window.onerror = function (msg) {
    window.__forgeCrashed = { message: String(msg) }
    return false
  }
  var n = {
    log: console.log.bind(console), info: console.info.bind(console),
    warn: console.warn.bind(console), error: console.error.bind(console),
    debug: console.debug.bind(console)
  }
  function fmt(v) {
    try {
      if (typeof v === 'string') return v
      if (typeof v === 'function') return '[函数 ' + (v.name || '') + ']'
      if (v === undefined) return 'undefined'
      if (v === null) return 'null'
      if (typeof v === 'symbol') return String(v)
      if (typeof v === 'object') {
        var s = JSON.stringify(v)
        if (s === undefined) return String(v)
        return s.length > 300 ? s.slice(0, 300) + '…' : s
      }
      return String(v)
    } catch (e) { return '[无法显示]' }
  }
  function wrap(level) { return function () {
    var parts = []
    for (var i = 0; i < arguments.length; i++) parts.push(fmt(arguments[i]))
    var text = parts.join(' ')
    if (window.__forgeLogs.length < 200) window.__forgeLogs.push({ level: level, text: text })
    n[level](text)
  } }
  console.log = wrap('log'); console.info = wrap('info'); console.warn = wrap('warn')
  console.error = wrap('error'); console.debug = wrap('debug')
  console.table = wrap('log'); console.dir = wrap('log')
  if (${collect ? 'true' : 'false'}) {
    /**
     * 收集态：和 project-core 的 check 语义一致——抛错即该用例失败，后续用例继续。
     * 与内核不同的是这里的断言就在用户真实浏览器里跑，所以 document / window 直接可用。
     */
    window.check = function (name, fn) {
      var c = { name: String(name), ok: false, message: '', rawLine: 0 }
      window.__forgeCases.push(c)
      try {
        var ret = fn()
        if (ret && typeof ret.then === 'function') {
          window.__forgeWaits.push(ret.then(
            function () { c.ok = true },
            function (e) { c.ok = false; c.message = errText(e); c.rawLine = lineOf(e) }
          ))
        } else {
          c.ok = true
        }
      } catch (e) {
        c.ok = false
        c.message = errText(e)
        c.rawLine = lineOf(e)
      }
    }
  } else {
    window.check = function (name, fn) { return fn() }
  }
  window.ok = function (c, msg) { if (!c) throw new Error(msg || '期望为真') }
  window.same = function (a, b, msg) {
    if (JSON.stringify(a) !== JSON.stringify(b)) {
      throw new Error((msg ? msg + '｜' : '') + '期望 ' + JSON.stringify(b) + '，实际 ' + JSON.stringify(a))
    }
  }
  window.notSame = function (a, b, msg) {
    if (JSON.stringify(a) === JSON.stringify(b)) throw new Error(msg || '不应等于 ' + JSON.stringify(a))
  }
  window.throws = function (fn) {
    try { fn() } catch (e) { return e }
    throw new Error('期望抛出错误')
  }
  return 'ok'
})()`
}

/** 把一个变量的值变成人能读的一行；对象走 JSON 预览，函数只给名字 */
async function previewValue(s: Sess, v: any): Promise<string> {
  if (!v) return 'undefined'
  if (!v.objectId) {
    if (typeof v.value === 'string') return JSON.stringify(v.value)
    if (v.unserializableValue) return String(v.unserializableValue)
    return String(v.value)
  }
  const r = await s.dbg.sendCommand('Runtime.callFunctionOn', {
    objectId: v.objectId,
    returnByValue: true,
    functionDeclaration: `function(){
      try {
        if (typeof this === 'function') return '[函数 ' + (this.name || '') + ']'
        var s = JSON.stringify(this)
        if (s === undefined) return String(this)
        return s.length > 160 ? s.slice(0, 160) + '…' : s
      } catch (e) { return '[无法显示]' }
    }`
  }).catch(() => null)
  const out = r?.result?.value
  if (typeof out === 'string') return out
  return String(v.description ?? v.type ?? '?')
}

/** 暂停帧的局部变量。作用域链从内往外走，同名的内层优先（js 的作用域规则） */
async function collectVars(s: Sess, frame: any): Promise<DebugVar[]> {
  const out: DebugVar[] = []
  const seen = new Set<string>()
  const scopes = (frame?.scopeChain ?? []).filter((sc: any) => ['local', 'block', 'closure'].includes(sc.type))
  for (const sc of scopes) {
    const props = await s.dbg.sendCommand('Runtime.getProperties', {
      objectId: sc.object.objectId,
      ownProperties: true
    }).catch(() => null)
    for (const p of (props?.result ?? []) as any[]) {
      if (!p?.value) continue
      const name = String(p.name)
      if (name === 'this' || name === 'arguments' || name.startsWith('__forge')) continue
      if (seen.has(name)) continue
      seen.add(name)
      out.push({ name, type: String(p.value.type ?? '?'), value: await previewValue(s, p.value) })
      if (out.length >= MAX_VARS) return out
    }
  }
  return out
}

/** 探测这次执行是不是已经结束了：渲染进程空闲才能秒答，忙（死循环）就会超时 */
async function isDone(s: Sess): Promise<boolean> {
  const r = await Promise.race([
    s.dbg.sendCommand('Runtime.evaluate', { expression: 'window.__forgeDone === true', returnByValue: true })
      .then((x: any) => x?.result?.value === true)
      .catch(() => null),
    sleep(PROBE_MS).then(() => null)
  ])
  return r === true
}

/** 结束调试：销毁隐藏窗口。被死循环卡住的代码也一起回收，不会拖住应用 */
export async function debugStop(_id?: string): Promise<{ ok: boolean }> {
  const s = session
  if (!s) return { ok: true }
  session = null
  try { s.dbg?.detach() } catch { /* 已经断开就算了 */ }
  try {
    if (!s.win.isDestroyed()) s.win.destroy()
  } catch {
    try { s.win.webContents.forcefullyCrashRenderer() } catch { /* 最后兜底 */ }
  }
  return { ok: true }
}

function fail(note: string, error: DebugSession['error'] = null): DebugSession {
  return { ok: false, pos: null, done: true, logs: [], error, note }
}

/** 未捕获异常的快照：从栈里找最深一层我们自己的帧，行号才有意义 */
async function errorOf(s: Sess, p: PauseParams, sid: string): Promise<DebugSession['error']> {
  const frames: any[] = p?.callFrames ?? []
  const own = frames.find((f) => String(f?.location?.scriptId ?? '') === sid) ?? frames[0]
  const line0 = Number(own?.location?.lineNumber ?? -1)
  const m = Number.isFinite(line0) && line0 >= 0 ? mapLine(s, line0) : null
  const raw = String(p?.data?.description ?? p?.data?.value ?? '')
  return {
    message: (raw.split('\n')[0] || '代码抛了一个错').trim(),
    file: m?.file ?? null,
    line: m?.line ?? null
  }
}

function snapshot(s: Sess, pos: DebugPos | null, note = ''): DebugSession {
  return { ok: true, pos, done: s.done, logs: [...s.logs], error: s.error, note }
}

/** 执行结束（或会话收场）的统一出口：done=true，会话保持到 debugStop */
function finish(s: Sess, pos: DebugPos | null, note: string, error: DebugSession['error'] = null): DebugSession {
  if (error) s.error = error
  s.done = true
  s.paused = false
  s.frameId = null
  return snapshot(s, pos, note)
}

/**
 * 从一个暂停事件提炼「停在哪」；回绕到包装行 / 函数尾帧 = 执行结束（end）。
 * 顶层帧不在我们的脚本里 → pos=null（调用方决定放行还是收场）。
 */
async function posOf(s: Sess, p: PauseParams, sid: string): Promise<{ pos: DebugPos | null; end: boolean }> {
  const frames: any[] = p?.callFrames ?? []
  const top = frames[0]
  if (!top || String(top.location?.scriptId ?? '') !== sid) return { pos: null, end: false }
  const line0 = Number(top.location?.lineNumber ?? 0)
  // 0 基 0 是包装行（函数结束回绕），lastLine0 是函数尾 `}`——语义都是「跑完了」
  if (line0 === 0 || line0 >= s.lastLine0) return { pos: null, end: true }
  const m = mapLine(s, line0)
  const raw = String(top.functionName || '')
  // 记下暂停帧：悬停取值（debugInspect）对这一帧求值，拿到的才是「这一步」的值
  s.frameId = String(top.callFrameId ?? '') || null
  const fn = /__forgeRun/.test(raw)
    ? (m.file === 'driver' ? '场景脚本' : '顶层代码')
    : raw || (m.file === 'driver' ? '(匿名)' : '(全局)')
  return { pos: { file: m.file, line: m.line, fn, vars: await collectVars(s, top) }, end: false }
}

/** 给我们脚本的每一行挂断点（去重、跳过包装/哨兵/函数尾行），返回挂上的 id */
async function installLineBreakpoints(s: Sess, sid: string): Promise<string[]> {
  const dbg = s.dbg
  const ids: string[] = []
  const seen = new Set<number>()
  const last = Math.min(s.lastLine0, MAX_BP_LINES)
  for (let row = 2; row < last; row++) {
    if (seen.has(row)) continue
    const r = await dbg.sendCommand('Debugger.setBreakpoint', {
      location: { scriptId: sid, lineNumber: row, columnNumber: 0 }
    }).catch(() => null)
    const at = Number(r?.actualLocation?.lineNumber ?? row)
    if (!r?.breakpointId) continue
    if (seen.has(at)) {
      // 解析位置和已挂的重合：撤掉这个冗余的，不然同一行停两次
      await dbg.sendCommand('Debugger.removeBreakpoint', { breakpointId: r.breakpointId }).catch(() => null)
      continue
    }
    seen.add(at)
    ids.push(r.breakpointId)
  }
  return ids
}

/**
 * 往前走一步：resume，等下一个断点（或异常 / 结束）。
 *
 * step 保留断点（停在下一行）；skip 先摘掉全部断点再 resume——没断点就不会
 * 有 pause 事件，所以 skip 用短等待轮询 done，跑完立即收场，不傻等超时。
 * 悬着的瞬间（超时没停）：先探测是不是跑完了，不是就 pause 按住它看一眼。
 */
async function advance(s: Sess, cmd: 'step' | 'skip'): Promise<DebugSession> {
  const dbg = s.dbg
  const sid = s.scriptId
  const t0 = Date.now()
  if (cmd === 'skip') {
    for (const id of s.bps) await dbg.sendCommand('Debugger.removeBreakpoint', { breakpointId: id }).catch(() => null)
    s.bps = []
  }
  await dbg.sendCommand('Debugger.resume').catch(() => null)
  s.paused = false
  s.frameId = null

  let p = await waitPause(s, cmd === 'skip' ? 400 : STEP_WAIT_MS)
  while (!p) {
    if (cmd === 'skip') {
      // 没断点，pause 只可能来自异常：短等待 + 轮询 done，跑完立刻收
      if (await isDone(s)) return finish(s, null, '')
      if (Date.now() - t0 > SKIP_WAIT_MS) return finish(s, null, '代码还在跑，停不下来（可能死循环）。点「停止」回收窗口。')
      p = await waitPause(s, 400)
      continue
    }
    if (await isDone(s)) return finish(s, null, '')
    await dbg.sendCommand('Debugger.pause').catch(() => null)
    p = await waitPause(s, PROBE_PAUSE_MS)
    if (!p) return finish(s, null, '没等到执行停止——代码可能跑得太久。再点一次试试，或直接「停止」。')
  }

  while (p) {
    if (String(p?.reason ?? '') === 'exception') {
      return finish(s, null, '', await errorOf(s, p, sid))
    }
    const { pos, end } = await posOf(s, p, sid)
    if (end) return finish(s, null, '')
    if (pos) {
      s.paused = true
      return snapshot(s, pos)
    }
    // 停在别人的脚本里（看门狗 pause 落进探测脚本）：放行等下一次暂停
    await dbg.sendCommand('Debugger.resume').catch(() => null)
    s.paused = false
    s.frameId = null
    p = await waitPause(s, cmd === 'skip' ? 400 : STEP_WAIT_MS)
    if (!p) {
      if (await isDone(s)) return finish(s, null, '')
      return finish(s, null, '代码还在跑，停不下来（可能死循环）。点「停止」回收窗口。')
    }
  }
  return finish(s, null, '')
}

/**
 * 开始调试：挂好执行环境，停在哨兵行（概念上的「用户第 1 行」）。会话保活。
 */
export async function debugStart(id: string, code: string, driver: string): Promise<DebugSession> {
  await debugStop(id)
  const src = String(code ?? '')
  if (!src.trim()) {
    return fail('编辑器里还没有代码。先写个函数壳再调试——空代码没有可执行的行。')
  }
  const win = hiddenWindow()
  const srcTrim = buildScript(src, driver)
  const s: Sess = {
    qid: id, win, dbg: null, scriptId: '', userLines: userLineCount(src),
    // 0 基最后一行是 `//# sourceURL=...` 注释；函数尾 `}` 在它前一行
    lastLine0: srcTrim.split('\n').length - 2,
    bps: [], paused: false, frameId: null, done: false, logs: [], error: null,
    queue: [], waiter: null, parsed: [], parsedWaiter: null
  }
  session = s

  try {
    await win.loadURL('about:blank')
    if (win.isDestroyed()) throw new Error('调试窗口没起来')
    const dbg = win.webContents.debugger
    dbg.attach('1.3')
    s.dbg = dbg
    dbg.on('message', (_e: unknown, method: string, params: any) => onEvent(s, method, params))
    await dbg.sendCommand('Runtime.enable')
    await dbg.sendCommand('Debugger.enable')
    await dbg.sendCommand('Debugger.setPauseOnExceptions', { state: 'uncaught' })
    await dbg.sendCommand('Runtime.evaluate', { expression: preamble(), returnByValue: true })

    // 1) 只定义不执行：这样脚本已经解析完、断点能落到真实行上，而且不影响行号映射
    const define = await dbg.sendCommand('Runtime.evaluate', {
      expression: srcTrim,
      returnByValue: true
    })
    const ex = define?.exceptionDetails
    if (ex) {
      const line0 = Number(ex.lineNumber)
      // 语法错误：行号是 0 基，映射规则同上
      const m = mapLine(s, line0)
      const msg = String(ex.exception?.description ?? ex.text ?? '代码解析失败').split('\n')[0]
      await debugStop(id)
      return fail(
        m.file === 'driver' ? '场景脚本这一行有问题——让 bot 重新给一段场景。' : '先改掉这个语法错误再调试。',
        { message: msg || '代码解析失败', file: m.file, line: m.line }
      )
    }

    const sid = await waitScript(s, 2000)
    if (!sid) throw new Error('脚本没有解析成功')
    s.scriptId = sid

    // 2) 哨兵行断点（0 基 1）：表达式语句必定可停，V8 不滑动，必中。
    const bp = await dbg.sendCommand('Debugger.setBreakpoint', {
      location: { scriptId: sid, lineNumber: 1, columnNumber: 0 }
    }).catch(() => null)
    if (!bp?.breakpointId) throw new Error('哨兵行断点设不上')
    void dbg.sendCommand('Runtime.evaluate', {
      expression: 'setTimeout(window.__forgeRun, 0); setTimeout(function(){ window.__forgeDone = true }, 0)',
      awaitPromise: false
    }).catch(() => null)

    const p = await waitPause(s, FIRST_WAIT_MS)
    if (bp.breakpointId) await dbg.sendCommand('Debugger.removeBreakpoint', { breakpointId: bp.breakpointId }).catch(() => null)
    if (!p) {
      if (await isDone(s)) {
        await debugStop(id)
        return fail('代码没有可逐行执行的部分（可能只有函数声明，或场景没有真正调用它）。')
      }
      await dbg.sendCommand('Debugger.pause').catch(() => null)
      const p2 = await waitPause(s, PROBE_PAUSE_MS)
      if (!p2) {
        await debugStop(id)
        return fail('没等到第一步就超时了，再点一次「调试」试试。')
      }
    }

    // 3) 第一帧：哨兵命中（正常停），或异常（第一行就抛错），或一口气跑完
    if (String(p?.reason ?? '') === 'exception') {
      s.error = await errorOf(s, p, s.scriptId)
      s.done = true
      s.paused = false
      return snapshot(s, null, '第一行就抛错了——没有可单步的代码。')
    }
    // 挂全行断点（之后每点一次「下一步」= resume 到下一个断点行）
    s.bps = await installLineBreakpoints(s, s.scriptId)

    const { pos, end } = await posOf(s, p, s.scriptId)
    if (end || (await isDone(s))) {
      await debugStop(id)
      return fail('代码没有可逐行执行的部分（可能只有函数声明，或场景没有真正调用它）。')
    }
    if (!pos) return fail('停在了没有意义的位置，再点一次「调试」试试。')
    s.paused = true
    return snapshot(s, pos)
  } catch (e: any) {
    await debugStop(id)
    return fail(`调试环境没起来：${String(e?.message ?? e)}`)
  }
}

/** 下一步：真正执行到下一个断点行 */
export async function debugStep(id: string): Promise<DebugSession> {
  const s = session
  if (!s || s.qid !== id) return fail('调试会话已经结束了。再点一次「调试」重新开始。')
  if (s.done) return snapshot(s, null, '执行已经结束，没有下一步了。')
  if (!s.paused) return fail('没有停住的一帧。再点一次「调试」重新开始。')
  return advance(s, 'step')
}

/** 继续：摘掉全部断点，放开跑到结束（或抛错） */
export async function debugSkip(id: string): Promise<DebugSession> {
  const s = session
  if (!s || s.qid !== id) return fail('调试会话已经结束了。再点一次「调试」重新开始。')
  if (s.done) return snapshot(s, null, '执行已经结束。')
  if (!s.paused) return fail('没有停住的一帧。再点一次「调试」重新开始。')
  return advance(s, 'skip')
}

/**
 * 悬停取值：调试停在一帧上时，对鼠标下的表达式求值。
 *
 * 和浏览器调试器一样——悬停在任何变量（`n`、`loop`）或属性链（`loop.macros`）上，
 * 浮层直接给值。求值发生在暂停帧上（evaluateOnCallFrame），所以拿到的是
 * 「这一步」的作用域里的值，不是全局的。
 *
 * 安全边界：throwOnSideEffect 挡掉赋值 / 函数调用这类会改变执行状态的写法，
 * 悬停只是「看」，不能把程序改了；再配 1.5s 超时，防止表达式本身卡死。
 */
export async function debugInspect(id: string, expression: string): Promise<DebugInspect> {
  const s = session
  const expr = String(expression ?? '').trim()
  if (!s || s.qid !== id) return { ok: false, value: '', note: '会话已结束' }
  if (!expr || expr.length > 200) return { ok: false, value: '', note: '' }
  if (s.done || !s.paused || !s.frameId) return { ok: false, value: '', note: '只有停在断点上才能看值' }
  const r: any = await Promise.race([
    s.dbg.sendCommand('Debugger.evaluateOnCallFrame', {
      callFrameId: s.frameId,
      expression: expr,
      returnByValue: false,
      throwOnSideEffect: true
    }).catch((e: any) => ({ __err: String(e?.message ?? e) })),
    sleep(1500).then(() => ({ __err: '取值超时' }))
  ])
  if (r?.__err) return { ok: false, value: '', note: r.__err }
  if (r?.exceptionDetails) return { ok: false, value: '', note: '这个表达式取不到值' }
  if (!r?.result) return { ok: false, value: '', note: '' }
  return { ok: true, value: await previewValue(s, r.result), note: '' }
}
