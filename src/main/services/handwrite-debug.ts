/**
 * 手写工作台的调试器：跑一遍、录下每一步，界面上逐行回放。
 *
 * 2026-11 按用户定位重做。旧的「断点 + 手动单步」两轮实测都不是他要的：
 * 他要的是「点一下开始调试，同时看到运行代码和我写的代码，按顺序展示执行到哪一行」
 * ——看懂执行顺序和运行原理。所以这里不再等人点单步，而是自动从头步进到尾，
 * 把每一步（哪份代码第几行、当时栈顶变量）录成一条轨迹交回去，回放交给界面。
 *
 * 为什么还是隐藏窗口 + CDP：shared/project-core.mjs 的 runLevel 是同步跑完给
 * 红绿结果的，没有「停在半路」的能力；要逐行就得有一个能被暂停的 V8。
 * Electron 自带的 webContents.debugger 正好，零第三方依赖。
 *
 * 三条边界（沿袭旧版，都是实测踩过的）：
 * 1) 用户代码不进应用自己的渲染进程。这个隐藏窗口没有 preload、没有 Node、
 *    contextIsolation 开着；窗口从不 show()，不会抢焦点。录完立刻销毁。
 * 2) 代码拼成一个「函数体」再跑：const 声明才看得见场景脚本，行号映射稳定成
 *    「0 基行号 = 用户 1 基行号」。
 * 3) 执行包在 setTimeout 里：抛错才是「真·未捕获」，才能停在出错那一行。
 *
 * 限制：只有同步执行能逐行记录。await / Promise 之后的代码不会出现在轨迹里。
 */
import { BrowserWindow } from 'electron'
import type { DebugTrace, DebugTraceStep, DebugVar } from '../../shared/api'

/** 脚本的 sourceURL：断点按它找脚本，行号也按它算 */
const RUN_URL = 'forge-run.js'
/** 单步之间的等待：超时多半是已经跑完（或死循环，由总时长上限兜住） */
const STEP_WAIT_MS = 2000
/** 第一步（挂临时断点）的等待 */
const FIRST_WAIT_MS = 5000
/** 轨迹步数上限：循环跑几百圈就该停了，死循环不能把窗口拖死 */
const MAX_STEPS = 3000
/** 录制总时长上限：到了就按「截断」收工 */
const TRACE_TIMEOUT_MS = 45000
/** 「是不是已经跑完了」的探测超时：超时说明渲染进程还在忙 */
const PROBE_MS = 700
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
  logs: { level: string; text: string }[]
  error: DebugTrace['error']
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
      // 隐藏窗口默认会被 Chromium 降频；录制要求时间片正常，否则步进节奏会飘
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
 * 脚本形状固定为：第 1 行是 `window.__forgeRun = function(){`，之后才是用户代码。
 * CDP 行号是 0 基，所以用户第 L 行（1 基）落在 0 基第 L 行，正好一对一；
 * 超过用户行数的部分是场景脚本。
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
  window.check = function (name, fn) { return fn() }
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

/** 结束录制：销毁隐藏窗口。被死循环卡住的代码也一起回收，不会拖住应用 */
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

function fail(note: string, error: DebugTrace['error'] = null): DebugTrace {
  return { ok: false, steps: [], logs: [], error, truncated: false, ms: 0, note }
}

/**
 * 开始调试：完整跑一遍（他的代码 + 场景脚本），录下每一步。
 *
 * 录制循环只有一个判断：暂停的栈顶帧在不在我们的脚本里——
 * 在，就记一行、再 stepInto；不在（preamble 的 check/same、或别的脚手架），
 * 就 stepOut 退回我们的脚本。这样 check/same 的内部行永远不会混进轨迹。
 */
export async function debugTrace(id: string, code: string, driver: string): Promise<DebugTrace> {
  await debugStop(id)
  const src = String(code ?? '')
  if (!src.trim()) {
    return fail('编辑器里还没有代码。先写个函数壳再调试——空代码没有可执行的行。')
  }
  const t0 = Date.now()
  const win = hiddenWindow()
  const s: Sess = {
    qid: id, win, dbg: null, scriptId: '', userLines: userLineCount(src),
    logs: [], error: null, queue: [], waiter: null, parsed: [], parsedWaiter: null
  }
  session = s
  const steps: DebugTraceStep[] = []
  let truncated = false
  let note = ''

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
      expression: buildScript(src, driver),
      returnByValue: true
    })
    const ex = define?.exceptionDetails
    if (ex) {
      const line0 = Number(ex.lineNumber)
      // 语法错误：行号是 0 基，映射规则同上（用户第 L 行 ↔ 0 基第 L 行）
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

    // 2) 临时断点停在用户第 1 行（0 基第 1 行），命中后摘掉，从那儿开始步进
    const bp = await dbg.sendCommand('Debugger.setBreakpoint', {
      location: { scriptId: sid, lineNumber: 1, columnNumber: 0 }
    }).catch(() => null)
    if (!bp?.breakpointId) throw new Error('第一行停不上——代码可能只有空行')
    void dbg.sendCommand('Runtime.evaluate', {
      expression: 'setTimeout(window.__forgeRun, 0); setTimeout(function(){ window.__forgeDone = true }, 0)',
      awaitPromise: false
    }).catch(() => null)

    let p = await waitPause(s, FIRST_WAIT_MS)
    if (bp.breakpointId) await dbg.sendCommand('Debugger.removeBreakpoint', { breakpointId: bp.breakpointId }).catch(() => null)
    if (!p) {
      if (await isDone(s)) {
        await debugStop(id)
        return { ok: true, steps: [], logs: [...s.logs], error: null, truncated: false, ms: Date.now() - t0, note: '代码没有可逐行执行的部分（可能只有函数声明）。' }
      }
      await dbg.sendCommand('Debugger.pause').catch(() => null)
      p = await waitPause(s, 1500)
      if (!p) {
        await debugStop(id)
        return fail('没等到第一步就超时了，再点一次「调试」试试。')
      }
    }

    // 3) 主循环：记一行 → stepInto；不在我们的脚本里 → resume 放行
    while (p) {
      // 总时限只在这一个地方管：不记步的循环（脚手架/探测脚本之间打转）也要能出去
      if (Date.now() - t0 > TRACE_TIMEOUT_MS) {
        truncated = true
        note = '录制时间到了上限，轨迹只录到这里——代码可能跑得太久或停不下来。'
        break
      }
      const reason = String(p?.reason ?? '')
      const frames: any[] = p?.callFrames ?? []
      const top = frames[0]

      if (reason === 'exception') {
        // 未捕获异常：从栈里找最深一层我们自己的帧，行号才有意义
        const own = frames.find((f) => String(f?.location?.scriptId ?? '') === sid) ?? top
        const line0 = Number(own?.location?.lineNumber ?? -1)
        const m = Number.isFinite(line0) && line0 >= 0 ? mapLine(s, line0) : null
        const raw = String(p?.data?.description ?? p?.data?.value ?? '')
        s.error = {
          message: (raw.split('\n')[0] || '代码抛了一个错').trim(),
          file: m?.file ?? null,
          line: m?.line ?? null
        }
        break
      }

      if (top && String(top.location?.scriptId ?? '') === sid) {
        const line0 = Number(top.location?.lineNumber ?? 0)
        // 0 基第 0 行是脚本包装行（window.__forgeRun = function(){）：step 走到函数
        // 结束时会回绕到这一行——语义就是「跑完了」，不能记成「第 1 行」
        if (line0 === 0) break
        const m = mapLine(s, line0)
        const raw = String(top.functionName || '')
        const fn = /__forgeRun/.test(raw)
          ? (m.file === 'driver' ? '场景脚本' : '顶层代码')
          : raw || (m.file === 'driver' ? '(匿名)' : '(全局)')
        const vars = await collectVars(s, top)
        steps.push({ file: m.file, line: m.line, fn, vars })
        if (steps.length >= MAX_STEPS) {
          truncated = true
          note = `步数到了上限（${MAX_STEPS}），轨迹只录到这里——多半是循环圈数太多或死循环。`
          break
        }
        await dbg.sendCommand('Debugger.stepInto').catch(() => null)
      } else {
        /**
         * 停在别人的脚本里：直接 resume 放行，不 stepOut。
         * 会停进来的有三种：脚手架（check/same 的实现）、收尾的 done 标记
         * （setTimeout 那句，独立脚本）、以及看门狗 pause 落进的 isDone 探测脚本。
         * stepOut 在前两种能退回我们的代码，但在探测脚本里会跟看门狗互相打转
         * （实测：壳代码没有可执行行时，断点滑到函数末尾，之后每次 pause 都落在
         * 新的探测脚本里，scriptId 一直递增，stepOut 永远退不到头）。resume 的
         * 语义正好：我们的脚本没有断点，resume 一直跑到下一次 pause 或结束。
         */
        await dbg.sendCommand('Debugger.resume').catch(() => null)
      }

      p = await waitPause(s, STEP_WAIT_MS)
      if (!p) {
        if (await isDone(s)) break
        // 还在跑：按住它，录下这个悬着的瞬间再继续
        await dbg.sendCommand('Debugger.pause').catch(() => null)
        p = await waitPause(s, 1500)
        if (!p) break
      }
    }

    await debugStop(id)
    return {
      ok: true,
      steps,
      logs: [...s.logs],
      error: s.error,
      truncated,
      ms: Date.now() - t0,
      note
    }
  } catch (e: any) {
    await debugStop(id)
    return fail(`调试环境没起来：${String(e?.message ?? e)}`)
  }
}
