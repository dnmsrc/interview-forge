/**
 * 手写工作台的调试器：断点 + 单步 + 每一步的局部变量。
 *
 * 为什么不是「在执行内核里加点日志」：shared/project-core.mjs 的 runLevel 是
 * 同步跑完给红绿结果的，它没有「停在半路」的能力，也不可能让人看见循环第 3 圈时
 * k 是什么。真正的「每一步都发生了什么」需要一个能被暂停的 V8——于是这里借
 * Electron 自带的 CDP：开一个**隐藏窗口**，把用户代码当页面脚本跑，
 * 用 webContents.debugger 挂断点、单步、读栈上变量。零第三方依赖。
 *
 * 三条边界：
 * 1) 用户代码不进应用自己的渲染进程。这个隐藏窗口没有 preload、没有 Node、
 *    contextIsolation 开着，和界面那个渲染进程是两个世界；窗口从不 show()，
 *    不会抢焦点。同一时刻只留一个会话，旧的直接销毁。
 * 2) 代码拼成一个「函数体」再跑（不是直接 eval 顶层）：function 作用域里
 *    const 声明才看得见场景脚本，行号映射也稳定成「0 基行号 = 用户 1 基行号」。
 * 3) 执行包在 setTimeout 里：这样抛错是「真·未捕获」，才能停在出错那一行。
 *    直接在 Runtime.evaluate 里抛，会被 evaluate 自己的 try/catch 吃掉。
 *
 * 限制（写在这里，也写在界面提示里）：只有同步执行能停。await / Promise 之后的
 * 代码不会按行暂停——那需要 async 栈帧支持，这一版不做。
 */
import { BrowserWindow } from 'electron'
import type { DebugFrame, DebugState, DebugVar } from '../../shared/api'

/** 脚本的 sourceURL：断点按它找脚本，行号也按它算 */
const RUN_URL = 'forge-run.js'
/** 「继续」之后等这么久还没停，就认为可能死循环了，强行按住 */
const WATCH_MS = 3000
/** 判断「是不是已经跑完了」的探测超时：超时说明渲染进程还在忙 */
const PROBE_MS = 700
const MAX_VARS = 40
const MAX_FRAMES = 20
const MAX_LOGS = 200

type PauseParams = any

interface Sess {
  qid: string
  win: BrowserWindow
  dbg: any
  scriptId: string
  /** 用户代码行数：暂停行号超过它就是落在场景脚本里 */
  userLines: number
  /** 用户设的断点（1 基用户行号），命中不了会被 V8 挪到下一句，这里存实际落点 */
  breakpoints: number[]
  bpIds: string[]
  paused: boolean
  done: boolean
  steps: number
  logs: { level: string; text: string }[]
  error: DebugState['error']
  /** 事件队列 + 等待者：CDP 的暂停是事件，不是返回值，必须先攒再生效 */
  queue: PauseParams[]
  waiter: ((p: PauseParams | null) => void) | null
  parsed: string[]
  parsedWaiter: ((id: string | null) => void) | null
  /** 这次等到的暂停该标成什么原因（start/breakpoint/step） */
  pendingReason: DebugState['reason']
  errorAsked: boolean
}

let session: Sess | null = null

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function requireSession(id: string): Sess {
  if (!session || session.qid !== id) throw new Error('调试会话已经结束，重新点一次「调试」')
  return session
}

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
      // 隐藏窗口默认会被 Chromium 降频；调试器要求时间片正常，否则断点响应会飘
      backgroundThrottling: false,
      spellcheck: false
    }
  })
  return win
}

function onEvent(s: Sess, method: string, params: any) {
  if (method === 'Debugger.paused') {
    s.paused = true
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

/** 等下一个暂停事件；超时返回 null（说明没停，可能在死循环，也可能跑完了） */
function waitPause(s: Sess, ms: number): Promise<PauseParams | null> {
  if (s.queue.length) {
    s.paused = true
    return Promise.resolve(s.queue.shift()!)
  }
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
 * 暂停行号 → 用户代码行号。
 *
 * 脚本形状固定为：第 1 行是 `window.__forgeRun = function(){`，之后才是用户代码。
 * CDP 行号是 0 基，所以用户第 L 行（1 基）落在 0 基第 L 行，正好一对一；
 * 超过用户行数的部分是教练给的场景脚本。
 */
function mapLine(s: Sess, line0: number): { file: 'user' | 'driver'; line: number } {
  if (line0 >= 1 && line0 <= s.userLines) return { file: 'user', line: line0 }
  if (line0 > s.userLines) return { file: 'driver', line: Math.max(1, line0 - s.userLines) }
  return { file: 'user', line: 1 }
}

function buildScript(code: string, driver: string): string {
  const body = String(code ?? '').replace(/\s+$/, '')
  const drv = String(driver ?? '').replace(/\s+$/, '')
  const inner = drv ? `${body}\n${drv}` : body
  return `window.__forgeRun = function(){\n${inner}\n}\n//# sourceURL=${RUN_URL}`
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
function preamble(): string {
  return `(function(){
  if (window.__forgeInstalled) return 'ok'
  window.__forgeInstalled = true
  window.__forgeDone = false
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
    n[level](parts.join(' '))
  } }
  console.log = wrap('log'); console.info = wrap('info'); console.warn = wrap('warn')
  console.error = wrap('error'); console.debug = wrap('debug')
  console.table = wrap('log'); console.dir = wrap('log')
  window.check = function (name, fn) { window.__forgeCheck = name; return fn() }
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

/** 栈顶帧的局部变量。作用域链从内往外走，同名的内层优先（js 的作用域规则） */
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

function exceptionOf(p: PauseParams): NonNullable<DebugState['error']> {
  const d = p?.data
  const raw = String(d?.description ?? d?.value ?? '')
  const message = (raw.split('\n')[0] || '代码抛了一个错').trim()
  const at = p?.callFrames?.[0]?.location
  return {
    message,
    file: null,
    line: Number.isFinite(at?.lineNumber) ? Number(at.lineNumber) : null
  }
}

/** 把一次暂停翻成界面要的状态 */
async function stateFromPause(s: Sess, p: PauseParams): Promise<DebugState> {
  const callFrames: any[] = p?.callFrames ?? []
  const top = callFrames[0]
  const line0 = Number(top?.location?.lineNumber ?? 0)
  // 0 基第 0 行是脚本包装行（window.__forgeRun = function(){），不是用户代码。
  // step 走到函数结束时会回绕到这一行——语义就是「跑完了」，不能映射成
  // 「停在第 1 行」，否则界面看起来像单步坏了（实测就是这样骗过所有人的）。
  if (line0 === 0 && p?.reason !== 'exception') {
    s.done = true
    return doneState(s, '代码执行结束——再点单步没有下一行了；要看变量就回到前面某一步')
  }
  const at = top ? mapLine(s, line0) : null
  // 页面里预装的 check/same/ok 是「场景脚本的脚手架」，不是他写的代码，不进调用栈
  const visible = callFrames.filter((f: any) => !/^window\.(check|same|ok|notSame|throws)\b/.test(String(f.functionName || '')))
  const frames: DebugFrame[] = visible.slice(0, MAX_FRAMES).map((f: any) => {
    const m = mapLine(s, Number(f.location?.lineNumber ?? 0))
    // 脚本整体被包在 window.__forgeRun 里跑：这一帧在用户代码区里是「顶层」，
    // 在场景脚本区里就是「场景脚本自己的顶层」，不能都叫 顶层代码
    const raw = String(f.functionName || '')
    const fn = /__forgeRun/.test(raw)
      ? (m.file === 'driver' ? '场景脚本' : '顶层代码')
      : raw || (m.file === 'driver' ? '(匿名)' : '(全局)')
    return { fn, file: m.file, line: m.line }
  })
  const vars = top ? await collectVars(s, top) : []
  const reason: DebugState['reason'] =
    p?.reason === 'exception' ? 'exception' : s.pendingReason
  if (p?.reason === 'exception') {
    const err = exceptionOf(p)
    if (err.line !== null) {
      const m = mapLine(s, err.line)
      err.file = m.file
      err.line = m.line
    }
    s.error = err
  }
  return {
    active: true,
    paused: true,
    done: false,
    reason,
    file: at?.file ?? null,
    line: at?.line ?? null,
    fn: frames[0]?.fn ?? null,
    frames,
    vars,
    logs: [...s.logs],
    error: s.error,
    breakpoints: [...s.breakpoints],
    steps: s.steps,
    note: ''
  }
}

function doneState(s: Sess, note = ''): DebugState {
  return {
    active: true,
    paused: false,
    done: true,
    reason: 'finish',
    file: null,
    line: null,
    fn: null,
    frames: [],
    vars: [],
    logs: [...s.logs],
    error: s.error,
    breakpoints: [...s.breakpoints],
    steps: s.steps,
    note
  }
}

function errorState(message: string, line: number | null, extra = ''): DebugState {
  return {
    active: false,
    paused: false,
    done: true,
    reason: 'error',
    file: line === null ? null : 'user',
    line,
    fn: null,
    frames: [],
    vars: [],
    logs: [],
    error: { message, file: line === null ? null : 'user', line },
    breakpoints: [],
    steps: 0,
    note: extra
  }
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

/**
 * 开始调试。
 * breakpoints 为空 = 「从头单步」：先设一个临时断点停在第 1 行，命中后立刻摘掉，
 * 免得后面的「继续」又弹回第一行。
 */
export async function debugStart(id: string, code: string, driver: string, breakpoints: number[]): Promise<DebugState> {
  await debugStop(id)
  if (!String(code ?? '').trim()) {
    return errorState('编辑器里还没有代码', null, '先写个函数壳再调试——空代码调试只会停在第一行，什么也看不到。')
  }
  const win = hiddenWindow()
  const s: Sess = {
    qid: id, win, dbg: null, scriptId: '', userLines: userLineCount(code),
    breakpoints: [], bpIds: [], paused: false, done: false, steps: 0,
    logs: [], error: null, queue: [], waiter: null, parsed: [], parsedWaiter: null,
    pendingReason: 'start', errorAsked: false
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
      expression: buildScript(code, driver),
      returnByValue: true
    })
    const ex = define?.exceptionDetails
    if (ex) {
      const line0 = Number(ex.lineNumber)
      // 语法错误：行号是 0 基，映射规则同上（用户第 L 行 ↔ 0 基第 L 行）
      const m = mapLine(s, line0)
      const msg = String(ex.exception?.description ?? ex.text ?? '代码解析失败').split('\n')[0]
      await debugStop(id)
      return errorState(msg || '代码解析失败', m.line, m.file === 'driver' ? '场景脚本这一行有问题——让 bot 重新给一段场景。' : '')
    }

    const sid = await waitScript(s, 2000)
    if (!sid) throw new Error('脚本没有解析成功')
    s.scriptId = sid

    // 2) 挂断点：断点行号是 1 基用户行号，而脚本 0 基第 L 行正好是用户第 L 行
    const wanted = [...new Set((breakpoints ?? []).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= s.userLines))]
    const set: number[] = []
    for (const line of wanted) {
      const r = await dbg.sendCommand('Debugger.setBreakpoint', {
        location: { scriptId: s.scriptId, lineNumber: line, columnNumber: 0 }
      }).catch(() => null)
      if (!r?.breakpointId) continue
      s.bpIds.push(String(r.breakpointId))
      const actual = Number(r.actualLocation?.lineNumber ?? line)
      set.push(actual)
    }
    // 没设断点：停在第一行（临时断点，命中就摘）
    let startBp = ''
    if (!set.length) {
      const r = await dbg.sendCommand('Debugger.setBreakpoint', {
        location: { scriptId: s.scriptId, lineNumber: 1, columnNumber: 0 }
      }).catch(() => null)
      if (r?.breakpointId) {
        startBp = String(r.breakpointId)
        set.push(Number(r.actualLocation?.lineNumber ?? 1))
      }
    }
    s.breakpoints = set
    s.pendingReason = startBp ? 'start' : 'breakpoint'

    // 3) 真正开跑：setTimeout 里抛的错才是「未捕获」，才能停在出错那一行
    void dbg.sendCommand('Runtime.evaluate', {
      expression: 'setTimeout(window.__forgeRun, 0); setTimeout(function(){ window.__forgeDone = true }, 0)',
      awaitPromise: false
    }).catch(() => null)

    const p = await waitPause(s, 5000)
    if (startBp) await dbg.sendCommand('Debugger.removeBreakpoint', { breakpointId: startBp }).catch(() => null)
    if (p) return await stateFromPause(s, p)

    // 没停：可能一行就写完了，也可能一开始就抛了（异常暂停已经被消费？不该）
    if (await isDone(s)) return doneState(s)
    await dbg.sendCommand('Debugger.pause').catch(() => null)
    const p2 = await waitPause(s, 1500)
    if (p2) {
      s.pendingReason = 'watchdog'
      const st = await stateFromPause(s, p2)
      st.reason = 'watchdog'
      st.note = '点「调试」之后 3 秒没有停到任何一行——可能一开始就在死循环里。已经帮你按住了，可以单步看看卡在哪。'
      return st
    }
    return doneState(s, '没等到暂停就结束了')
  } catch (e: any) {
    await debugStop(id)
    return errorState(`调试环境没起来：${String(e?.message ?? e)}`, null)
  }
}

/** 单步 / 继续 */
export async function debugStep(id: string, action: 'resume' | 'over' | 'into' | 'out'): Promise<DebugState> {
  const s = requireSession(id)
  if (!s.dbg) throw new Error('调试会话没有初始化')
  if (s.done) return doneState(s)
  s.pendingReason = action === 'resume' ? 'breakpoint' : 'step'
  if (action !== 'resume') s.steps += 1

  const cmd = action === 'resume' ? 'Debugger.resume'
    : action === 'over' ? 'Debugger.stepOver'
      : action === 'into' ? 'Debugger.stepInto'
        : 'Debugger.stepOut'
  const sent = await s.dbg.sendCommand(cmd).catch((e: any) => String(e?.message ?? e))
  if (typeof sent === 'string') {
    // 最常见的两种：代码已经结束（渲染进程回到空闲）、或暂停状态过期
    if (await isDone(s)) return doneState(s)
    return {
      ...doneState(s),
      active: true,
      done: false,
      reason: 'error',
      note: `这一步没走成：${sent}`,
      error: s.error
    }
  }
  s.paused = false
  const waitMs = action === 'resume' ? WATCH_MS : 2500
  const p = await waitPause(s, waitMs)
  if (p) return await stateFromPause(s, p)

  if (await isDone(s)) {
    s.done = true
    return doneState(s)
  }
  // 还在跑：按住它，不然界面会一直以为「在跑」
  await s.dbg.sendCommand('Debugger.pause').catch(() => null)
  const p2 = await waitPause(s, 1500)
  if (p2) {
    const st = await stateFromPause(s, p2)
    st.reason = 'watchdog'
    st.note = `继续之后 ${WATCH_MS / 1000} 秒还没停到下一个断点，可能死循环了（也可能这一步确实很长）。已经按住，你可以单步看清它是从哪句开始出不来。`
    return st
  }
  return doneState(s, '代码执行结束了')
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