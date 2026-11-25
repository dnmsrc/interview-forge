/**
 * 手写工作台的「真实浏览器运行」通道。
 *
 * 为什么要有这条通道：runLevel 的内核是纯 vm，没有 DOM。手写题里 DOM 相关的题不少，
 * 用户自己写的代码（或者在运行脚本里写的断言）一碰 document / window 就得到
 * 「运行环境里没有 document——它只有纯 JS」，而这跟他的写法对错无关。
 * 与其让他手写 document 桩，不如把这段代码真的放进一个浏览器里跑。
 *
 * 边界与调试器（handwrite-debug.ts）完全一致，都是实测踩过的：
 * 1) 用户代码不进应用自己的渲染进程：独立隐藏窗口，无 preload、无 Node，contextIsolation 开着，
 *    从不 show()，不会抢焦点；
 * 2) 脚本拼装与断言行号都复用 buildScript / preamble 那一份，两边行号映射必须一致；
 * 3) 死循环由超时兜底：Promise.race 到点直接 destroy 窗口，渲染进程里的死循环一并回收。
 *
 * 与调试器的唯一区别：这里不停断点，一口气跑完，并且 check 用例会被收集。
 */
import { BrowserWindow } from 'electron'
import type { CoachRun } from '../../shared/api'
import { buildScript, preamble } from './handwrite-debug'

/** 演示/手写题的场景都很短；给到 6s 是为了容下真实 DOM 操作与一次微任务链 */
const DEFAULT_TIMEOUT_MS = 6000
const MAX_LOGS = 200

interface RawCase {
  name?: string
  ok?: boolean
  message?: string
  rawLine?: number
}

function hiddenWindow(): BrowserWindow {
  return new BrowserWindow({
    show: false,
    skipTaskbar: true,
    width: 720,
    height: 520,
    /**
     * 隐藏窗口也必须出帧。offscreen + show:false 的组合在 --hidden 起的实例里会挂死：
     * 渲染进程拿不到帧，about:blank 的 loadURL 迟迟不 resolve，运行面板稳定等到超时。
     * 这里不需要离屏抓帧（结果全走 executeJavaScript），只要它别被节流。
     * 注意它是 BrowserWindow 的选项，不是 webPreferences 的。
     */
    paintWhenInitiallyHidden: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  })
}

/**
 * 栈行号 → 用户代码行。
 *
 * buildScript 的形状是（1 基）：
 *   1  `window.__forgeRun = function(){`
 *   2  `; window.__forgeEntry = 1`
 *   3 起 用户第 1 行
 * 之后  场景第 1 行
 */
function mapLine(userLines: number, stackLine: number): { file: 'user' | 'driver'; line: number } | null {
  if (!Number.isFinite(stackLine) || stackLine < 3) return null
  const n = stackLine - 2
  if (n <= userLines) return { file: 'user', line: n }
  return { file: 'driver', line: n - userLines }
}

function lineFromStack(stack: string): number {
  const at = String(stack ?? '').indexOf('forge-run.js:')
  if (at < 0) return 0
  const rest = String(stack).slice(at + 'forge-run.js:'.length)
  const m = /^[0-9]+/.exec(rest)
  return m ? Number(m[0]) : 0
}

/**
 * 在真实 Chromium 里跑「用户代码 + 场景脚本」。
 *
 * 返回结构与 execScenario 的 CoachRun 同构（driver / cases / logs / error / ms），
 * 调用方不用为两条通道各写一份展示逻辑。
 */
export async function runInBrowser(code: string, driver: string, opts: { timeoutMs?: number } = {}): Promise<CoachRun> {
  const src = String(code ?? '')
  const drv = String(driver ?? '')
  const userLines = src.replace(/\s+$/, '') ? src.replace(/\s+$/, '').split('\n').length : 0
  const timeout = Number.isFinite(opts.timeoutMs) ? Number(opts.timeoutMs) : DEFAULT_TIMEOUT_MS
  const t0 = Date.now()

  const win = hiddenWindow()
  let timer: NodeJS.Timeout | null = null
  let timedOut = false

  const run = (async (): Promise<{ cases: RawCase[]; logs: CoachRun['logs']; crashed: string; error: CoachRun['error'] }> => {
    await win.loadURL('about:blank')
    if (win.isDestroyed()) throw new Error('浏览器运行窗口没起来')
    const wc = win.webContents
    // 1) 装工具（收集态）：check/same/ok/throws + console 收集 + onerror
    await wc.executeJavaScript(preamble({ collect: true }))
    // 2) 只定义不执行：语法错误在这一步就能拿到，且不影响行号
    //    末尾补 `;1`：表达式求值结果是函数，而 executeJavaScript 要求返回值可克隆
    await wc.executeJavaScript(`${buildScript(src, drv)}\n;1`)
    // 3) 执行
    await wc.executeJavaScript('window.__forgeRun(); 1')
    // 4) 等异步 check 结算（场景里的 await / promise 断言）
    await wc.executeJavaScript('window.__forgeSettle().then(function () { return 1 })')
    const raw = await wc.executeJavaScript('JSON.stringify({ cases: window.__forgeCases, logs: window.__forgeLogs, crashed: (window.__forgeCrashed && window.__forgeCrashed.message) || "" })')
    const parsed = JSON.parse(String(raw)) as { cases: RawCase[]; logs: CoachRun['logs']; crashed: string }
    return { cases: parsed.cases ?? [], logs: parsed.logs ?? [], crashed: parsed.crashed ?? '', error: null }
  })()

  let out: Awaited<typeof run> | null = null
  try {
    out = await Promise.race([
      run,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true
          reject(new Error(`运行超时（${timeout}ms）`))
        }, timeout)
      })
    ])
  } catch (e: any) {
    // 超时先销毁窗口：渲染进程里的死循环只能靠这一步回收
    if (timedOut && !win.isDestroyed()) {
      try { win.webContents.forcefullyCrashRenderer() } catch { /* 已崩就算了 */ }
      try { win.destroy() } catch { /* 已销毁 */ }
    }
    const stack = String(e?.stack ?? '')
    const mapped = timedOut ? null : mapLine(userLines, lineFromStack(stack))
    const error: NonNullable<CoachRun['error']> = {
      name: String(e?.name ?? 'Error'),
      message: timedOut ? `代码跑了超过 ${timeout}ms 还没结束（可能在死循环里）` : String(e?.message ?? e),
      stack,
      line: mapped?.file === 'user' ? mapped.line : undefined
    }
    if (timedOut) {
      error.diag = {
        source: 'code', kind: 'runtime',
        title: '代码跑了太久，像是停不下来',
        reason: `真实浏览器里执行超过 ${timeout}ms 还没返回，通常是循环的出口条件没写对，或者一直在等一个永远不来的事件。`,
        fix: '先缩小输入规模再跑；检查 while / for 的出口，以及 await 的那个 Promise 到底谁来 resolve。'
      }
    }
    // 窗口没了也照样把已经产生的输出带回去——用户至少能看到崩之前打印了什么
    const partial = await Promise.race([
      win.isDestroyed() ? Promise.resolve(null) : win.webContents.executeJavaScript('JSON.stringify({ cases: window.__forgeCases, logs: window.__forgeLogs })').catch(() => null),
      new Promise<null>((r) => setTimeout(() => r(null), 300))
    ]).catch(() => null)
    let cases: RawCase[] = []
    let logs: CoachRun['logs'] = []
    if (partial) {
      try {
        const p = JSON.parse(String(partial)) as { cases: RawCase[]; logs: CoachRun['logs'] }
        cases = p.cases ?? []
        logs = p.logs ?? []
      } catch { /* 拿不到就算了 */ }
    }
    return finish(src, userLines, drv, cases, logs, error, Date.now() - t0)
  } finally {
    if (timer) clearTimeout(timer)
    if (!win.isDestroyed()) {
      try { win.destroy() } catch { /* 已销毁 */ }
    }
  }

  const error: CoachRun['error'] = out.error
    ?? (out.crashed
      ? { name: 'Error', message: out.crashed, stack: '', line: undefined }
      : null)
  return finish(src, userLines, drv, out.cases, out.logs, error, Date.now() - t0)
}

/** 把页面里收集到的原始用例换算回「用户代码第几行」，并裁掉超量的日志 */
function finish(
  _src: string, userLines: number, driver: string,
  rawCases: RawCase[], logs: CoachRun['logs'],
  error: CoachRun['error'], ms: number
): CoachRun {
  const cases = rawCases.map((c) => {
    const mapped = mapLine(userLines, Number(c.rawLine ?? 0))
    return {
      name: String(c.name ?? ''),
      ok: c.ok === true,
      message: c.message ? String(c.message) : undefined,
      line: mapped?.file === 'user' ? mapped.line : undefined
    }
  })
  return {
    driver,
    cases,
    // 页面里的日志已经限过 200 条，这里再兜一层，避免异常路径下灌满面板
    logs: Array.isArray(logs) ? logs.slice(0, MAX_LOGS) : [],
    error,
    ms
  }
}