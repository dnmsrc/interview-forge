/**
 * 手写工作台的服务端：一道题一份会话（代码 / 场景脚本 / 对话 / 状态卡）。
 *
 * 和项目闯关（project.ts）刻意分开，因为衡量方式变了：
 * 闯关判「这一步的测试过没过」，这里不判过没过——只有「你刚写的这段代码，
 * 在教练给的场景里跑出来是什么样」。所以这里没有任何 done / xp / 解锁。
 *
 * 三件只有服务端能做的事：
 * 1) 执行场景：用户代码 + AI 生成的场景脚本在同一个 vm context 里跑（shared/project-core.mjs），
 *    用户代码永远不进渲染进程——和项目闯关同一条纪律；
 * 2) 守住教练的嘴：模型给的回复要先过一遍「有没有贴实现」的检查（ai/coach.ts）；
 * 3) 上下文不膨胀：早期对话压成状态卡（tried / found），只带最近几轮原文。
 */
import { all, get, run as exec, settingGet, settingSet } from '../db'
import { handwriteCoachProfile } from './handwrite'
import { coachAnswer, entryNames, reasoningNeedsZh, translateReasoning } from '../ai/coach'
import { chat } from '../ai/gateway'
import { runLevel } from '../../shared/project-core.mjs'
import { runInBrowser } from './handwrite-run-browser'
import type {
  ArchifyResult, CoachAskResult, CoachDeltaEvent, CoachMsg, CoachProfile, CoachRun, CoachRunAdaptive, CoachSession, CoachState
} from '../../shared/api'
import { archifyRender as archifyRenderSvc, REPAIR_SYSTEM } from './archify'

/** 主进程 → 渲染层的推送口（ipc.ts 用 event.sender 适配，服务本身不碰 Electron） */
export interface CoachNotify {
  send: (e: CoachDeltaEvent) => void
}

/** 喂给模型的最近对话条数。再多就是浪费——早期内容已经在状态卡里了 */
const HISTORY_WINDOW = 6
/** 落库保留的对话条数上限，超出从最旧的删起 */
const KEEP_MSGS = 120
/** 单次场景执行的超时：和项目闯关一致，超出就是死循环 */
const SCENARIO_TIMEOUT_MS = 3000
/** 用户问题长度上限：本地模型上下文有限，也别让用户把整篇文档贴进来 */
const MAX_QUESTION = 2000
/** 自动重出的冷却窗口：同一个 handwriteId 60 秒内只自动重出一次，防「重出→还不适配→再重出」烧钱 */
const ADAPT_COOLDOWN_MS = 60000
/** 自动重出时固定的提问。不让模型自由发挥，只让它做「按当前代码重写场景」这一件事 */
const ADAPT_QUESTION = '按我现在的代码重新出一段场景'

/**
 * 正在生成中的请求，按 handwriteId 记。
 * 「停止」就是 abort 对应 controller；新的一轮开始时先把旧的停掉——
 * 否则同一道题两条回复会先后落库，状态卡互相覆盖。
 */
const aborts = new Map<string, AbortController>()

/** 最近一次自动重出的时间戳（ms），用于冷却判断 */
const lastAdaptAt = new Map<string, number>()

const now = () => new Date().toISOString().slice(0, 19).replace('T', ' ')
const emptyState = (): CoachState => ({ tried: [], found: [], next: '' })

interface SessionRow {
  handwrite_id: string
  code: string | null
  driver: string | null
  state: string | null
  updated_at: string | null
  /** 这道题指定的模型端点；空 = 跟随设置里的路由 */
  endpoint_id: string | null
  /** 累计用时（毫秒） */
  elapsed_ms: number | null
  /** 第一次跑出全绿的时间；空 = 还没通过过 */
  passed_at: string | null
}

interface MsgRow {
  id: number
  role: string
  text: string
  scenario: string | null
  run: string | null
  reasoning: string | null
  reasoning_zh: string | null
  created_at: string
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback
  try { return JSON.parse(raw) as T } catch { return fallback }
}

function readState(id: string): CoachState {
  const row = get<SessionRow>('SELECT state FROM handwrite_session WHERE handwrite_id=?', [id])
  const s = parseJson<Partial<CoachState>>(row?.state, {})
  return {
    tried: Array.isArray(s.tried) ? s.tried.map(String).filter(Boolean) : [],
    found: Array.isArray(s.found) ? s.found.map(String).filter(Boolean) : [],
    next: String(s.next ?? '')
  }
}

function writeState(id: string, s: CoachState) {
  exec('UPDATE handwrite_session SET state=?, updated_at=? WHERE handwrite_id=?', [JSON.stringify(s), now(), id])
}

function toMsg(r: MsgRow): CoachMsg {
  return {
    id: r.id,
    role: r.role === 'user' ? 'user' : 'coach',
    text: r.text,
    scenario: r.scenario ?? null,
    reasoning: r.reasoning ?? null,
    reasoningZh: r.reasoning_zh ?? null,
    run: parseJson<CoachRun | null>(r.run, null),
    at: String(r.created_at ?? '')
  }
}

function msgsOf(id: string, limit: number): CoachMsg[] {
  const rows = all<MsgRow>(
    'SELECT id, role, text, scenario, run, reasoning, reasoning_zh, created_at FROM handwrite_msg WHERE handwrite_id=? ORDER BY id DESC LIMIT ?',
    [id, limit]
  )
  return rows.reverse().map(toMsg)
}

function insertMsg(
  id: string, role: 'user' | 'coach', text: string,
  scenario: string | null, run: CoachRun | null, reasoning: string | null
): CoachMsg {
  const at = now()
  const r = exec(
    'INSERT INTO handwrite_msg(handwrite_id, role, text, scenario, run, reasoning, created_at) VALUES(?,?,?,?,?,?,?)',
    [id, role, text, scenario, run ? JSON.stringify(run) : null, reasoning || null, at]
  )
  // 只留最近 KEEP_MSGS 条：聊天记录是学习过程，不是档案，不该无限增长拖慢打开速度
  exec(`DELETE FROM handwrite_msg WHERE handwrite_id=? AND id <= (
           SELECT id FROM handwrite_msg WHERE handwrite_id=? ORDER BY id DESC LIMIT 1 OFFSET ?
         )`, [id, id, KEEP_MSGS])
  return { id: Number(r.lastInsertRowid ?? 0), role, text, scenario, reasoning: reasoning || null, run, at }
}

/**
 * 开场白。不花模型调用，纯文案——第一次打开右侧要是空的，用户第一个问题
 * 一定是「答案是什么」，那这一版的规矩从第一句就被破掉了。
 * 所以第一句就把「卡在哪」问出去，顺便说清这里有哪几种问法。
 * 不写自我介绍、不喊口号：那些句子会让整段对话先套上一层腔调。
 */
function opening(profile: CoachProfile): string {
  return `代码写在这儿，写完按 Ctrl+Enter 跑场景验证。

想让我按你现在的代码出一场景，就说「跑个场景」；卡在哪、哪儿报错，直接问。`
}

/**
 * 上次选过的模型（全局，跨题沿用）。
 *
 * 存 settings 而不是只留在这道题的 session 行上：用户挑好一个模型，是想一直用它，
 * 不该每开一道新题就退回「跟随设置」再挑一遍。
 *
 * 三态必须分清，否则语义会串：
 *   - null（无记录）= 从没选过 → 新题用跟随设置
 *   - 非空 id       = 上次用的是它 → 新题沿用
 *   - 空串 ''       = 明确选过「跟随设置」→ 新题也别再拿旧 id 盖回去
 * 因此 session.endpoint_id 里空串是一个有效值（"明确跟随"），只有 null 才是"没选过"。
 */
const LAST_EP_KEY = 'handwrite.lastEndpointId'

function lastEndpoint(): string | null {
  const v = settingGet<string | null>(LAST_EP_KEY, null)
  return v == null ? null : String(v)
}

/** 建会话行（幂等）。返回 code / driver / 这道题指定的模型 */
function ensureSession(profile: CoachProfile): { code: string; driver: string; endpointId: string | null } {
  const row = get<SessionRow>('SELECT * FROM handwrite_session WHERE handwrite_id=?', [profile.id])
  if (row) {
    // 历史遗留：早期版本会把题库的 start 骨架塞进编辑器。凡和 start 一模一样的存档
    // 都算「没动过笔」，一次性清成空白；用户真正写出来的代码永远不碰。
    if (row.code != null && row.code !== '' && row.code === profile.start) {
      exec('UPDATE handwrite_session SET code=?, updated_at=? WHERE handwrite_id=?', ['', now(), profile.id])
      row.code = ''
    }
    // code 为 null 是「从没保存过」，空串是用户自己清空的——两种都给空白
    return { code: row.code ?? '', driver: row.driver ?? '', endpointId: row.endpoint_id ?? null }
  }
  exec(`INSERT INTO handwrite_session(handwrite_id, code, driver, state, updated_at) VALUES(?,?,?,?,?)`,
    [profile.id, '', '', JSON.stringify(emptyState()), now()])
  insertMsg(profile.id, 'coach', opening(profile), null, null, null)
  return { code: '', driver: '', endpointId: null }
}

export function coachOpen(id: string): CoachSession | null {
  const profile = handwriteCoachProfile(id)
  if (!profile) return null
  const { code, driver, endpointId } = ensureSession(profile)
  const msgs = msgsOf(profile.id, KEEP_MSGS)
  // 上次运行快照：从最后一条带 run 的教练消息里取，重进页面时响应面板不空
  let lastRun: CoachRun | null = null
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i].run) { lastRun = msgs[i].run; break }
  }
  // 用时与「全绿过没有」跟 session 行一起取：这两列就是这道题的进度本身
  const extra = get<Pick<SessionRow, 'elapsed_ms' | 'passed_at'>>(
    'SELECT elapsed_ms, passed_at FROM handwrite_session WHERE handwrite_id=?', [profile.id])
  return {
    profile, code, driver, msgs, state: readState(profile.id), lastRun,
    // 这道题自己选过就用它；从没选过就沿上次全局的选择（新题不用再挑一遍）
    endpointId: endpointId ?? lastEndpoint(),
    elapsedMs: Math.max(0, Number(extra?.elapsed_ms ?? 0) || 0),
    passedAt: extra?.passed_at ?? null
  }
}

/**
 * 这道题改用哪个模型。传 null / 空串 = 跟随设置里的路由。
 * 存 session 而不是全局：换「这一道题」的模型不该顺手把别的题一起改了。
 */
export function coachModel(id: string, endpointId: string | null) {
  const profile = handwriteCoachProfile(id)
  if (!profile) throw new Error('这道题还不能进工作台')
  ensureSession(profile)
  const ep = String(endpointId ?? '').trim()
  // 空串落库 = 「明确选了跟随设置」，和「没选过」的 null 分开存
  exec('UPDATE handwrite_session SET endpoint_id=?, updated_at=? WHERE handwrite_id=?', [ep, now(), profile.id])
  settingSet(LAST_EP_KEY, ep || null)
  return { ok: true, endpointId: ep || null }
}

export function coachSaveCode(id: string, code: string) {
  const profile = handwriteCoachProfile(id)
  if (!profile) throw new Error('这道题还不能进工作台')
  ensureSession(profile)
  exec('UPDATE handwrite_session SET code=?, updated_at=? WHERE handwrite_id=?', [String(code ?? ''), now(), profile.id])
  return { ok: true }
}

/**
 * 把执行内核的异常翻成「跟这道题有关」的话。
 *
 * 最常见的一种是 `deepClone is not defined`：场景脚本要调用他写的函数，
 * 而他还没写。内核只能给出这句 V8 原话，对新手等于天书——这里补一句
 * 「先写上函数壳」，顺便把函数名换成他自己的。
 */
/**
 * 错误帧落在场景脚本里，且这句话是「断言没过」而不是「代码崩了」。
 *
 * 断言失败和运行时异常在 V8 里都是一个 throw，但教学上完全是两回事：
 * 前者是「这个输入下结果不对」，后者是「代码根本跑不完」。场景脚本没有用
 * check() 包住的时候，第一条断言就会把整个脚本打断，内核只能把它当整体异常报。
 * 这里把它翻译回「有一条断言没过」，至少别让人以为代码炸了。
 */
const ASSERT_FAILED = /期望 .+实际|断言失败|不应等于/

/**
 * 浏览器才有的全局名。
 *
 * 沙箱是纯 JS 的 vm，没有 DOM；但手写题里 DOM 相关题目不少，代码里出现 DOMParser / document
 * 很正常。这种 ReferenceError 要说明「环境里没有它」，不能套「你没定义变量」——
 * 后者会让他去写 `const document = ...`，那才是真的错。
 */
const HOST_GLOBALS = new Set([
  'DOMParser', 'XMLSerializer', 'document', 'window', 'navigator', 'localStorage', 'sessionStorage',
  'HTMLElement', 'Element', 'Node', 'NodeList', 'Event', 'CustomEvent', 'MutationObserver',
  'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame',
  'Image', 'FileReader', 'Blob', 'URL', 'AbortController', 'fetch'
])

function missingHostGlobal(r: any): string | null {
  const pick = (msg: unknown): string | null => {
    const m = /^(.+?) is not defined$/.exec(String(msg ?? ''))
    if (!m) return null
    const ref = m[1].trim()
    return HOST_GLOBALS.has(ref) ? ref : null
  }
  // 形态一：顶层就崩了，错误直接落在 r.error 上
  const fromError = pick(r?.error?.message)
  if (fromError) return fromError
  // 形态二：崩溃发生在 check() 里，被内核收成了一条失败用例
  for (const c of Array.isArray(r?.cases) ? r.cases : []) {
    if (c?.ok) continue
    const ref = pick(c?.message)
    if (ref) return ref
  }
  return null
}

function normalizeError(raw: any, profile: CoachProfile, codeLines: number, env: 'vm' | 'browser' = 'vm') {
  const name = String(raw?.name ?? '')
  const message = String(raw?.message ?? raw)
  const line = Number.isFinite(raw?.line) ? Number(raw.line) : undefined
  // 行号落在用户代码范围内才算他的行；超出的是场景脚本自己的行（AI 那段，不该标他）
  const userLine = line && line >= 1 && line <= Math.max(codeLines, 1) ? line : undefined
  const err: {
    name?: string; message: string; stack: string; line?: number
    diag?: { source: 'code' | 'tests'; kind: 'syntax' | 'runtime'; title: string; reason?: string; fix?: string; line?: number; adapt?: boolean }
  } = { name, message, stack: String(raw?.stack ?? ''), line: userLine, diag: raw?.diag ?? null }

  const missing = /^(.+?) is not defined$/.exec(message)
  if (missing && name === 'ReferenceError') {
    const ref = missing[1].trim()
    const isEntry = entryNames(profile).includes(ref)
    if (isEntry && !err.diag) {
      // 他换了写法（比如把工厂函数写成了 class），场景还在调旧名字——这不是他写错，
      // 是场景过时了。教学上要把这两个方向分开：让他改代码去凑旧场景，等于又回到
      // 「预设写法」的老路；正确动作是让 bot 按他现在的代码重新出一段场景。
      err.diag = {
        source: 'code', kind: 'runtime', adapt: true,
        title: `场景还在调 ${ref}，你的代码里已经不用这个名字了`,
        reason: `这段场景是按你之前的代码生成的。你换了写法它没跟上——不是你写错了，用什么形式实现（函数、class、const）都行。`,
        fix: `让 bot 按你现在的代码重新出一段场景，接着跑。`
      }
    } else if (HOST_GLOBALS.has(ref)) {
      /**
       * 声明了纯 JS 的题：这不是「环境缺」，是答案不合题意。
       * 还要分清「他的代码里用了」和「场景脚本自己用了」——后者应该重出场景，
       * 如果让他去改代码迁就越界的场景，等于又把他推回「照着场景写」的老路。
       */
      const pure = (raw as { pureJs?: { ref?: string; inUser?: boolean } })?.pureJs
      if (profile.runtime === 'node' && pure) {
        err.diag = pure.inUser
          ? {
              source: 'code', kind: 'runtime',
              title: `这道题只收纯 JS：${ref} 不能用`,
              reason: `题目要你把「HTML 变节点树」这一段自己写出来——按字符前进的扫描，遇到 < 才读标签。浏览器替你解析就不算数，所以跑它的环境里没有 ${ref}。`,
              fix: '从字符串游标开始：遇 < 读标签名，读到 > 收口；先只做「单层元素 + 文本」，跑通再加嵌套、自闭合和空白文本。'
            }
          : {
              source: 'code', kind: 'runtime', adapt: true,
              title: `场景脚本用了 ${ref}，这道题不认`,
              reason: '这道题声明只跑纯 JS，场景脚本里也不该出现 DOM 操作。场景该按你的代码重出一段。',
              fix: '让 bot 重出一段只用你代码的输出（对象、数组）做断言的场景，别在场景里造 DOM。'
            }
      } else err.diag = env === 'browser'
        ? {
            source: 'code', kind: 'runtime',
            title: `真实浏览器里也没有 ${ref} 这个东西`,
            reason: `这段已经放进 Chromium 里跑了，${ref} 仍然不存在——通常是名字拼错了，或者它属于某个库/第三方脚本而不是浏览器内置。`,
            fix: `对照 MDN 核一下 ${ref} 的拼写；如果它来自某个依赖，就把它定义成普通对象再跑。`
          }
        : {
            source: 'code', kind: 'runtime',
            title: `运行环境里没有 ${ref}——它只有纯 JS，没有浏览器 API`,
            reason: `这行用到的是浏览器的 ${ref}，跑代码的沙箱里没有 DOM，所以走到这里就断了。跟你的写法对不对无关。`,
            fix: `不依赖 ${ref} 的纯逻辑可以照常跑；要连 DOM 一起验，就在「运行脚本」里自己桩一个最小的 ${ref}（比如 const ${ref} = { parseFromString: () => ({ body: { innerHTML: '<div>a</div>' } }) }），再接着断言。`
          }
    } else if (!err.diag) {
      err.diag = {
        source: 'code', kind: 'runtime',
        title: `用到了一个没定义的变量：${ref}`,
        reason: `这行代码里用到的 ${ref} 之前没有声明过，运行到这里就断了。`,
        fix: `检查拼写；如果它是你想定义的变量，先在前面用 let / const / function 声明。`
      }
    }
  }

  /**
   * 错误帧落在场景脚本里（level-tests.js）：不能照搬内核的诊断。
   *
   * 内核那句是给项目关卡写的——那里测试文件坏了确实是内容作者的问题。
   * 但工作台里「测试文件」就是 AI 刚给的场景，它崩在用户返回值上的概率远高于
   * 自己写错。把这事说成「关卡自己的测试文件没编译过」，等于把用户的 bug
   * 甩给了一个不存在的作者，他照着这句只会去怀疑场景代码。
   */
  if (raw?.diag?.source === 'tests') {
    err.diag = {
      source: 'code', kind: 'runtime',
      title: '场景跑在你返回的东西上，断了',
      reason: `V8 原话：${message}。这不是场景脚本写错——它拿着你的返回值继续往下操作时断的。最常见的原因：函数太早返回了 undefined（还没走到 return，或者某条分支漏了 return），场景拿到的不是一个对象。`,
      fix: '先让函数在普通输入下返回一个新对象（哪怕先 return {} 也行），再回来跑同一个场景对比。'
    }
  }

  if (ASSERT_FAILED.test(message)) {
    err.diag = {
      source: 'code', kind: 'runtime',
      title: '这个场景里有一条断言没过',
      reason: `跑到底的时候断在这里：${message}。左边的「期望」是场景要求的结果，「实际」是你的代码跑出来的。`,
      fix: '盯着「期望 / 实际」这组值回去改。如果是循环引用或数组之类才崩的，那就是还差一层处理，不是这一行写错了。'
    }
  }
  return err
}

/**
 * 兜底：把没写 check() 的场景脚本包成一条用例。
 *
 * 提示词里已经要求教练把每条场景包进 check，但本地小模型不一定守规矩。
 * 不包的时候，脚本里第一条断言一挂就把整个脚本打断，内核只能报成「跑出一处异常」，
 * 面板上一条用例都没有——用户看到的是「红了，但不知道是哪一条」。
 * 包起来之后，断言失败会落成一条红用例，带名字和期望/实际，和 AI 自己写 check 的效果一样。
 */
function wrapDriver(driver: string): string {
  const s = String(driver ?? '')
  if (!s.trim()) return s
  if (/\bcheck\s*\(/.test(s)) return s
  return `check('这段场景跑完了吗', () => {\n${s}\n})`
}

/**
 * 执行沙箱里没有 timer / 异步宿主 API（实测报 `setTimeout is not defined`）。
 * 场景一用到这些就必然整段跑不起来，跟用户代码写得对不对无关——只能重出场景。
 */
const HOST_MISSING_CALL = /\b(setTimeout|setInterval|requestAnimationFrame|queueMicrotask)\s*\(/

/**
 * 场景是否跟「他现在这份代码」对不上。两种情况都是「场景该跟着重出」，不是他写错：
 * 1) 场景用了执行宿主不提供的 API（timer / 异步任务），必崩；
 * 2) 场景在调参考入口名，而他当前代码里完全找不到这个名字（换了写法，比如工厂 → class）。
 *
 * 入口名那条只认参考接口里的名字：他自己代码里的笔误也会报 is not defined，
 * 那种不能误判成「场景旧了」，否则会鼓励他去找一个不存在的 bot 按钮。
 */
function scenarioMismatch(profile: CoachProfile, code: string, driver: string): { title: string; reason: string; fix: string } | null {
  const drv = String(driver ?? '')
  const src = String(code ?? '')
  const host = HOST_MISSING_CALL.exec(drv)
  if (host) {
    return {
      title: `场景用了执行环境没有的 ${host[1]}`,
      reason: `这段场景要排 timer / 异步任务，但跑它的沙箱只有纯 JS 运行环境，没有 ${host[1]}——所以场景一开跑就断，跟你的代码写得对不对无关。`,
      fix: '让 bot 按你现在这份代码重新出一段场景（会自动重出），改成直接调用 + 同步断言。'
    }
  }
  const missing = entryNames(profile).find((n) =>
    new RegExp(`\\b${n}\\b`).test(drv) && !new RegExp(`\\b${n}\\b`).test(src))
  if (missing) {
    return {
      title: `场景还在调 ${missing}，你的代码里已经没有这个名字`,
      reason: `这段场景是按你之前的代码生成的：它调用 ${missing}，但你现在的代码里找不到这个名字。你换了写法（函数、class、改名字都行），场景没跟上——不是你写错了。`,
      fix: '让 bot 按你现在代码重新出一段场景，接着跑。'
    }
  }
  return null
}

/** 跑一段场景脚本。用户代码与脚本共享同一个 context，所以脚本能直接调他写的函数 */
async function execScenario(profile: CoachProfile, code: string, driver: string): Promise<CoachRun> {
  const src = String(code ?? '')
  const drv = wrapDriver(driver)
  const codeLines = src.split('\n').length
  /**
   * 跑在哪个环境，由题目声明决定，不从「代码里出现了什么」反推。
   *
   * 反推的写法把「手写 HTML 扫描器」这类题做废了：他一写 DOMParser，内核报没有，
   * 自动切浏览器跑通——题目要他手写扫描的那一段就被浏览器代劳了，跑绿了也没练到东西。
   * 声明成 'node' 的题不切：缺 DOM 就是答案不合题意，诊断直接说这一点。
   */
  const declared = profile.runtime
  let env: CoachRun['env'] = declared === 'browser' ? 'browser' : 'vm'
  let envNote: string | undefined
  let r: any
  if (declared === 'browser') {
    envNote = '这道题声明要在真实浏览器里跑（有 DOM / window）'
    r = await runInBrowser(src, drv, { timeoutMs: SCENARIO_TIMEOUT_MS + 3000 })
  } else {
    r = await runLevel(src, drv, { timeoutMs: SCENARIO_TIMEOUT_MS })
    /**
     * 没声明环境的题沿用旧行为：纯 vm 里没有 DOM，他写的代码（或运行脚本）里出现
     * document / window 太正常了，换真浏览器重跑一次即可。声明 'node' 的题不走这条。
     */
    const miss = declared === 'node' ? null : missingHostGlobal(r)
    if (miss) {
      env = 'browser'
      envNote = `这段用到 ${miss}，已切到真实浏览器环境里跑（有 DOM / window）`
      r = await runInBrowser(src, drv, { timeoutMs: SCENARIO_TIMEOUT_MS + 3000 })
    }
    /**
     * 纯 JS 题里撞上 DOM：要么是答案里用了（不合题意），要么是场景脚本自己用了（场景越界）。
     * 两种都是红，但该怎么改完全不同——这里先把事实记下来，文案交给 normalizeError。
     * 场景崩在 check() 里时内核只留一条失败用例、r.error 是空的，所以补一个 error 把它带出去。
     */
    if (declared === 'node') {
      const ref = missingHostGlobal(r)
      if (ref) {
        const inUser = new RegExp(`\\b${ref}\\b`).test(src)
        r = {
          ...r,
          error: { ...(r.error ?? { name: 'ReferenceError', message: `${ref} is not defined`, stack: '' }), pureJs: { ref, inUser } }
        }
      }
    }
  }
  /**
   * 用例里的行号只认用户代码范围内的。
   * 场景脚本的帧也长在 level-tests.js 里，内核会把「场景第 3 行」当成行号带出来，
   * 前端据此标红就会标到用户代码第 3 行——那是另一个人的代码，指错了比不指更糟。
   */
  const cases = (Array.isArray(r.cases) ? r.cases : []).map((c: any) => ({
    name: String(c?.name ?? ''),
    ok: c?.ok === true,
    message: c?.message ? String(c.message) : undefined,
    line: Number.isFinite(c?.line) && Number(c.line) >= 1 && Number(c.line) <= codeLines ? Number(c.line) : undefined
  }))
  let error = r.error ? normalizeError(r.error, profile, codeLines, env) : null
  /**
   * 场景过时检测（用例层）：check() 会把场景里抛的 ReferenceError 吞成一条失败用例，
   * 错误走不到 normalizeError——所以「场景调的名字他代码里已经没有」只能在这里认。
   * 他换了写法（工厂函数改成 class、改了名）都不是错，是场景该跟着重出；
   * 只认参考接口里的名字：他自己代码里的笔误也会走这条路径，不能误标成「场景旧了」。
   */
  if (!error) {
    const stale = cases.find((c: { ok: boolean; message?: string }) => {
      const m = /^(.+?) is not defined$/.exec(c.message ?? '')
      return !c.ok && m !== null && entryNames(profile).includes(m[1].trim())
    })
    if (stale) {
      const ref = /^(.+?) is not defined$/.exec(stale.message ?? '')![1].trim()
      error = {
        name: 'ReferenceError', message: stale.message!, stack: '',
        diag: {
          source: 'code', kind: 'runtime', adapt: true,
          title: `场景还在调 ${ref}，你的代码里没有这个名字`,
          reason: '这段场景是按你之前的代码生成的，你换了写法它没跟上——不是你写错了，函数、class、改名字都行。',
          fix: '让 bot 按你现在的代码重新出一段场景，接着跑。'
        }
      }
    }
  }
  /**
   * 通用适配判定：用例层抓不到「场景本身就不适配」（timer API / 入口名整体换掉）时在这里兜住。
   * 已经全绿的不动——场景至少跑通了，重出会把用户刚看到的结果抹掉；
   * 已有 adapt 诊断的也不覆盖，那条文案更具体（点了名、说明了原因）。
   */
  const mismatch = scenarioMismatch(profile, src, drv)
  const allGreen = !error && cases.length > 0 && cases.every((c: { ok: boolean }) => c.ok)
  if (mismatch && !allGreen && error?.diag?.adapt !== true) {
    error = {
      name: 'ScenarioMismatch',
      message: mismatch.title,
      stack: '',
      diag: { source: 'code', kind: 'runtime', adapt: true, ...mismatch }
    }
  }
  return {
    driver,
    cases,
    logs: Array.isArray(r.logs) ? r.logs : [],
    error,
    ms: Number(r.ms ?? 0),
    env,
    envNote
  }
}

/**
 * 跑一次：执行他的代码顶层，再跑运行脚本（如果有）。
 *
 * 没有运行脚本不再直接返回错误。以前这里回一句「还没有场景脚本」就收场，
 * 用户点运行等于按了个哑键——代码里明明写了 console.log，面板一个字都不出。
 * 现在没有脚本也照跑顶层：至少能看到输出，或者「第一行就崩了」的那处异常。
 * 返回里带 bare=true，界面据此说明「这次没跑断言」，而不是把它当成一次失败。
 */
export async function coachRun(id: string, code: string, driver: string): Promise<CoachRun> {
  const profile = handwriteCoachProfile(id)
  if (!profile) throw new Error('这道题还不能进工作台')
  const src = String(code ?? '')
  const drv = String(driver ?? '')
  exec('UPDATE handwrite_session SET code=?, driver=?, updated_at=? WHERE handwrite_id=?', [src, drv, now(), id])
  const r = await execScenario(profile, src, drv)
  return drv.trim() ? r : { ...r, bare: true }
}

/**
 * 保存用户自己写的运行脚本。
 * 他不一定写完就立刻跑（可能先攒几行断言），所以「收起编辑框」也要能留住。
 */
export function coachSaveScript(id: string, driver: string) {
  const profile = handwriteCoachProfile(id)
  if (!profile) throw new Error('这道题还不能进工作台')
  ensureSession(profile)
  exec('UPDATE handwrite_session SET driver=?, updated_at=? WHERE handwrite_id=?', [String(driver ?? ''), now(), profile.id])
  return { ok: true }
}

/**
 * 自适应运行：先按旧场景跑一次；发现「场景跟当前代码对不上」时自动让 bot 重出一段再跑。
 *
 * 为什么要有：他把工厂函数改成 class 之后再点运行，跑的还是上一轮那份旧场景，
 * 满屏 `is not defined`——那不是他写错了，却要他自己再问一遍才能恢复，等于每次改写法罚一次。
 *
 * 自动重出刻意不落对话消息：这只是「让运行按钮跟上代码」的系统动作，塞进聊天记录
 * 会打断对话，也会污染后续上下文那 6 轮窗口。新场景只写 session.driver，
 * 并由返回值的 driver 字段带给渲染层显示。
 */
export async function coachRunAdaptive(id: string, code: string, driver: string): Promise<CoachRunAdaptive> {
  const profile = handwriteCoachProfile(id)
  if (!profile) throw new Error('这道题还不能进工作台')
  const src = String(code ?? '')
  const drv = String(driver ?? '')
  // 先按原场景跑一次：多数运行是正常的，不该为了「可能过时」先花一次模型调用
  const first = await coachRun(id, src, drv)
  // bare = 他还没写运行脚本，这次只跑了顶层：没有「场景过时」这回事，不该自动重出
  if (first.bare || first.error?.diag?.adapt !== true) return first

  const last = lastAdaptAt.get(id) ?? 0
  if (Date.now() - last < ADAPT_COOLDOWN_MS) {
    // 冷却中：刚自动重出过一次还是不适配，再重出大概率同一个结果，只会烧钱
    return {
      ...first,
      adapted: false,
      adaptNote: '这段场景没跟上你现在的代码；一分钟内已经自动重出过一次，先按提示改，或点按钮让 bot 重出。'
    }
  }
  // 先记时间再调模型：模型不可用时也算用掉这次机会，避免用户连点运行把端点打爆
  lastAdaptAt.set(id, Date.now())

  const { endpointId } = ensureSession(profile)
  try {
    const ans = await coachAnswer({
      profile,
      code: src,
      question: ADAPT_QUESTION,
      // 自动重出是系统动作，不带对话历史：上下文只靠状态卡 + 这次失败的运行
      history: [],
      state: readState(profile.id),
      lastRun: first,
      // 空串 = 明确「跟随设置」，别把空串当成端点 id 传下去
      endpointId: (endpointId ?? '').trim() || undefined,
      // 运行按钮后面站着用户：给 60s 上限，不能按对话的 4 分钟跑
      timeoutMs: 60000
    })
    const scenario = String(ans.scenario ?? '').trim()
    if (!scenario) {
      return {
        ...first,
        adapted: false,
        adaptNote: '这段场景没跟上你现在的代码；bot 这次没给出新场景，可以点按钮让它重出。'
      }
    }
    const second = await execScenario(profile, src, scenario)
    // 只更新 session.driver（代码已由 coachRun 存过）：对话与状态卡都不动
    exec('UPDATE handwrite_session SET driver=?, code=?, updated_at=? WHERE handwrite_id=?', [scenario, src, now(), id])
    return {
      ...second,
      adapted: true,
      adaptNote: '上一段场景跟你的代码没对上，已按你现在的代码重出并重跑。'
    }
  } catch (e: any) {
    // 用户点了停止：原样抛上去，界面安静收场
    if (e?.kind === 'aborted') throw e
    // 模型不可用不能把第一次已经跑出来的结果弄丢：原样返回它，只补一句下一步建议
    return {
      ...first,
      adapted: false,
      adaptNote: `这段场景没跟上你的代码，自动重出没成功（${String(e?.message ?? e).slice(0, 60)}），可以点按钮让 bot 重出。`
    }
  }
}

/** 场景摘要：优先取 check 名（那是这次场景在验证什么），否则取第一行能跑的代码 */
function summarizeScenario(s: string): string {
  const checks = [...String(s).matchAll(/check\(\s*['"`]([^'"`]{2,60})['"`]/g)].map((m) => m[1])
  if (checks.length) return checks.slice(0, 2).join(' / ')
  const line = String(s).split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('//'))
  return (line ?? '').slice(0, 60)
}

/**
 * 状态卡更新：纯机械，不花模型调用。
 *
 * 只记两类事实：给过哪些场景（tried）、在哪些断言上红过（found）。
 * 刻意不让模型自己维护这张卡——小模型写状态经常自我美化或丢失，
 * 而这张卡是后续上下文的骨架，它失真等于整条对话跑偏。
 */
function updateState(prev: CoachState, scenario: string | null, run: CoachRun | null): CoachState {
  const tried = [...prev.tried]
  if (scenario) tried.push(summarizeScenario(scenario))
  const found = [...prev.found]
  if (run) {
    for (const c of run.cases) {
      if (!c.ok) found.push(`${c.name}${c.message ? `：${String(c.message).slice(0, 60)}` : ''}`)
    }
    if (run.error) found.push(`代码还没跑起来：${String(run.error.diag?.title ?? run.error.message).slice(0, 60)}`)
  }
  const dedupe = (xs: string[]) => [...new Set(xs.filter(Boolean))].slice(-8)
  return { tried: dedupe(tried), found: dedupe(found), next: '' }
}

/** 问一次教练：跑一遍现状 → 拼上下文 → 流式问模型 → 自动跑它给的场景 → 落库 */
export async function coachAsk(id: string, question: string, code: string, driver: string, endpointId?: string, turnId?: number, notify?: CoachNotify): Promise<CoachAskResult> {
  const profile = handwriteCoachProfile(id)
  if (!profile) throw new Error('这道题还不能进工作台')

  // 同一道题同时只留一轮生成：新问题开始就把上一轮还没跑完的停掉，
  // 否则两条回复会先后落库，状态卡和聊天记录都错位。
  aborts.get(id)?.abort()
  const ac = new AbortController()
  aborts.set(id, ac)

  try {
    const src = String(code ?? '')
    const drv = String(driver ?? '')
    const q = String(question ?? '').trim().slice(0, MAX_QUESTION)

    const { code: prevCode, endpointId: savedEndpoint } = ensureSession(profile)
    exec('UPDATE handwrite_session SET code=?, driver=?, updated_at=? WHERE handwrite_id=?', [src, drv, now(), id])

    /**
     * 先跑一遍「他现在这份代码 + 上一轮的场景」。
     * 教练要判断「写得怎么样」，靠的是这次运行结果，不是猜。
     * 没有场景（第一次提问）就跳过，模型会从他的代码本身看。
     */
    const lastRun = drv.trim() ? await execScenario(profile, src, drv) : null
    // 代码一行没改也在问：说明他卡在「这结果什么意思」上，而不是改不动。
    // 把这件事写进上下文，免得教练每次都先说一遍「你还没改代码」。
    const untouched = src.trim() === prevCode.trim()

    const history = msgsOf(profile.id, HISTORY_WINDOW).map((m) => ({ role: m.role, text: m.text }))
    const state = readState(profile.id)

    // 流式回调：思考与正文增量实时推给界面（没传 notify 就一次性返回，走老路径）
    const tid = Number(turnId ?? 0)
    const sink = notify
      ? {
          onReason: (d: string) => notify.send({ turnId: tid, handwriteId: id, kind: 'reason', delta: d }),
          onText: (d: string) => notify.send({ turnId: tid, handwriteId: id, kind: 'text', delta: d }),
          onReset: () => notify.send({ turnId: tid, handwriteId: id, kind: 'reset' })
        }
      : undefined

    const ans = await coachAnswer({
      profile,
      code: src,
      question: q,
      history,
      state,
      lastRun,
      untouched,
      // 以这道题存的选择为准；存的是空串（明确「跟随设置」）就当没指定，交给路由。
      // 旧调用方没传就退回它带来的选择，都没设同样交给路由
      endpointId: (savedEndpoint ?? '').trim() || (String(endpointId ?? '').trim() || undefined),
      // 「停止生成」从界面打到这里：gateway 会立刻断请求，下面的落库自然不会发生
      signal: ac.signal
    }, sink)

    const run = ans.scenario ? await execScenario(profile, src, ans.scenario) : null

    // 接住用户消息的真 id：渲染层先把消息用自造负 id 顶上去（等模型期间就要显示），
    // 回复落库后用这个 id 替换——不然删除用户消息时负 id 匹配不到库里的行（实测踩过）。
    const uMsg = insertMsg(profile.id, 'user', q || '（改完代码，看看现在怎么样）', null, null, null)
    const msg = insertMsg(profile.id, 'coach', ans.text, ans.scenario, run, ans.reasoning)
    const nextState = updateState(state, ans.scenario, run)
    writeState(profile.id, nextState)

    /**
     * 思考过程翻译：异步补，不挡这条回复。
     * 模型思考大多英文——中文占比过低才值得花一次 fast 端点调用。
     * 翻完落库（重进页面不用再翻）并推给界面；失败就留在原文，不重试不报错。
     */
    if (ans.reasoning && reasoningNeedsZh(ans.reasoning)) {
      void translateReasoning(ans.reasoning, ans.endpointId)
        .then((zh) => {
          if (!zh) return
          exec('UPDATE handwrite_msg SET reasoning_zh=? WHERE id=?', [zh, msg.id])
          notify?.send({ turnId: tid, handwriteId: id, kind: 'reason-zh', delta: zh })
        })
        .catch(() => { /* 翻译是锦上添花，失败了就显示原文 */ })
    }

    return {
      msg,
      userMsgId: uMsg.id,
      run,
      state: nextState,
      model: ans.model,
      ms: ans.ms,
      inTokens: ans.inTokens,
      outTokens: ans.tokens,
      cachedTokens: ans.cachedTokens,
      endpointId: ans.endpointId,
      fallbackFrom: ans.fallbackFrom,
      fallbackNote: ans.fallbackNote,
      truncated: ans.truncated === true
    }
  } catch (e: any) {
    /**
     * 用户点了「停止生成」：这不是失败，是「这一轮不要了」。
     * 什么都不落库——用户消息本来就是在模型返回之后才 insertMsg 的，此时库里干净；
     * 状态卡也没动。只抛一个可辨认的 aborted 让渲染层安静收掉占位消息。
     */
    if (e?.kind === 'aborted' || ac.signal.aborted) {
      const stopped = new Error('已停止生成')
      ;(stopped as any).kind = 'aborted'
      throw stopped
    }
    throw e
  } finally {
    // 只有自己还是 map 里那一个时才删：同一道题后开的一轮可能已经把自己登记进去了
    if (aborts.get(id) === ac) aborts.delete(id)
  }
}

/**
 * 停止这道题正在生成的那一轮回复。
 * 没有在生成的（已经结束 / 早停了）就返回 ok:false，不报错——停止是幂等的。
 */
export function coachStop(id: string): { ok: boolean } {
  const ac = aborts.get(String(id ?? ''))
  if (!ac) return { ok: false }
  ac.abort()
  return { ok: true }
}

/** 清空这道题：代码回到空壳，对话只剩开场白。用户想从零再来一次时用 */
export function coachReset(id: string): { ok: boolean } {
  const profile = handwriteCoachProfile(id)
  if (!profile) throw new Error('这道题还不能进工作台')
  exec('DELETE FROM handwrite_msg WHERE handwrite_id=?', [id])
  exec('DELETE FROM handwrite_session WHERE handwrite_id=?', [id])
  ensureSession(profile)
  // 重建出来的行本来就带默认值，这里显式再清一遍：重置的语义包含「这题的计时和
  // 通过记录一起归零」，不依赖建表默认值这种实现细节。
  exec('UPDATE handwrite_session SET elapsed_ms=0, passed_at=NULL WHERE handwrite_id=?', [id])
  return { ok: true }
}

/**
 * 累加这道题的用时。渲染层按「真的在编辑器里动手」的时间增量上报，
 * 服务端只负责夹紧与累加：负数按 0、单次上限 10 分钟，防界面传脏数据把总数搞崩。
 */
export function coachElapsed(id: string, deltaMs: number): { ok: true; elapsedMs: number } {
  const profile = handwriteCoachProfile(id)
  if (!profile) throw new Error('这道题还不能进工作台')
  ensureSession(profile)
  const raw = Number(deltaMs)
  const delta = Number.isFinite(raw) ? Math.max(0, Math.min(600000, Math.floor(raw))) : 0
  exec('UPDATE handwrite_session SET elapsed_ms=COALESCE(elapsed_ms,0)+?, updated_at=? WHERE handwrite_id=?',
    [delta, now(), profile.id])
  const row = get<Pick<SessionRow, 'elapsed_ms'>>('SELECT elapsed_ms FROM handwrite_session WHERE handwrite_id=?', [profile.id])
  return { ok: true, elapsedMs: Math.max(0, Number(row?.elapsed_ms ?? 0) || 0) }
}

/**
 * 记录这道题有没有写出过全绿。
 * passed=true 只在第一次全绿时写时间，之后再全绿保持第一次的时间（用户要看的是
 * 「我什么时候第一次把它跑通」）；passed=false 清空，用于「从头再来」。
 */
export function coachPassed(id: string, passed: boolean): { ok: true; passedAt: string | null } {
  const profile = handwriteCoachProfile(id)
  if (!profile) throw new Error('这道题还不能进工作台')
  ensureSession(profile)
  const row = get<Pick<SessionRow, 'passed_at'>>('SELECT passed_at FROM handwrite_session WHERE handwrite_id=?', [profile.id])
  const cur = row?.passed_at ?? null
  if (passed !== true) {
    exec('UPDATE handwrite_session SET passed_at=NULL, updated_at=? WHERE handwrite_id=?', [now(), profile.id])
    return { ok: true, passedAt: null }
  }
  if (cur) return { ok: true, passedAt: cur }
  const at = now()
  exec('UPDATE handwrite_session SET passed_at=?, updated_at=? WHERE handwrite_id=?', [at, now(), profile.id])
  return { ok: true, passedAt: at }
}

/**
 * 删除单条对话消息。上下文每轮都从库里现读（msgsOf），所以删掉的自然不计入——
 * 不需要任何「排除名单」机制，库里没有就是没有。
 */
export function coachDeleteMsg(id: string, msgId: number): { ok: boolean } {
  const profile = handwriteCoachProfile(id)
  if (!profile) throw new Error('这道题还不能进工作台')
  exec('DELETE FROM handwrite_msg WHERE handwrite_id=? AND id=?', [id, Number(msgId)])
  return { ok: true }
}

/**
 * 只清对话，不清代码/状态卡/断点——和「从头再来」的区别就在这：
 * 他可能只是聊跑偏了，代码还是好的，清对话重新问就行。
 * 清完重插开场白：session 还在（代码不动），ensureSession 不会替我们插，这里手动插。
 */
export function coachClearMsgs(id: string): { ok: boolean } {
  const profile = handwriteCoachProfile(id)
  if (!profile) throw new Error('这道题还不能进工作台')
  exec('DELETE FROM handwrite_msg WHERE handwrite_id=?', [id])
  insertMsg(profile.id, 'coach', opening(profile), null, null, null)
  return { ok: true }
}

/** 压缩上下文的提示词：只给摘要要保留什么，别教它怎么说话（它自己会写） */
const COMPRESS_SYSTEM = `你是对话压缩器。把这段「工程师陪练对话」压缩成一份摘要，给下一次对话当历史背景。只输出摘要正文，不要任何说明、前缀或后缀。

摘要必须保留：
1. 题目要交付什么（函数签名 / 目标行为）。
2. 他的代码现在写到什么程度（有哪些函数、大致思路）。
3. 已经试过哪些场景、得到过哪些结论（对的和错的都要留）。
4. 已经指出过的问题和纠正。
5. 当前进行到哪一步、下一步在干什么。

摘要不要保留：客套话、重复的问法、被删掉的分支讨论。用简体中文，行内代码用 \`x\` 包，总量不超过 300 字。`

/**
 * 压缩上下文：全部历史 → 模型做一次摘要 → 之后对话只带摘要 + 新轮次。
 *
 * 为什么值得做：coachAsk 的上下文是「状态卡 + 最近 6 轮」，旧轮次虽然不在窗口里，
 * 但整段聊天记录还在库里拖着重开速度，而且他想翻旧讨论时信息密度很低。
 * 压缩后库里只剩开场白 + 摘要，翻起来快，新轮次的 6 格窗口也全是有效信息。
 */
export async function coachCompress(id: string, endpointId?: string): Promise<{ ok: boolean; summary: string; note?: string }> {
  const profile = handwriteCoachProfile(id)
  if (!profile) throw new Error('这道题还不能进工作台')
  const msgs = msgsOf(profile.id, KEEP_MSGS)
  const talk = msgs.filter((m) => m.role === 'user' || m.role === 'coach')
  // 开场白 + 少于三轮对话：没什么可压的，白花一次模型调用
  if (talk.length < 5) {
    return { ok: false, summary: '', note: '对话还很短，不用压缩' }
  }
  const transcript = talk
    .map((m) => `${m.role === 'user' ? '他' : '陪练'}：${m.text}${m.scenario ? `\n[场景脚本]\n${m.scenario}` : ''}`)
    .join('\n\n')
  const r = await chat({
    task: 'handwrite_compress', role: 'strong', endpointId: String(endpointId ?? '').trim() || undefined,
    refType: 'handwrite', refId: id,
    system: COMPRESS_SYSTEM,
    user: transcript,
    maxTokens: 900, timeoutMs: 120000, reasoningEffort: 'none'
  })
  const summary = String(r.text ?? '').trim()
  if (!summary) throw new Error('模型没返回摘要，稍后再试')
  // 重写消息表：开场白 + 摘要。代码、状态卡、断点都不动
  exec('DELETE FROM handwrite_msg WHERE handwrite_id=?', [id])
  ensureSession(profile)
  insertMsg(profile.id, 'coach', `【历史摘要】\n\n${summary}`, null, null, null)
  return { ok: true, summary }
}

/**
 * 渲染模型给的 archify 图形。自动修复那一轮走这道题存的端点（和对话同一来源），
 * 修复调用失败就按原错误回落成代码块——图形不能挡对话。
 */
export async function archifyRender(
  id: string, type: 'workflow' | 'sequence', rawJson: string, endpointId?: string
): Promise<ArchifyResult> {
  return archifyRenderSvc(id, type, rawJson, async (schemaError, json) => {
    const r = await chat({
      task: 'handwrite_archify_repair', role: 'strong', endpointId: String(endpointId ?? '').trim() || undefined,
      refType: 'handwrite', refId: id,
      system: REPAIR_SYSTEM,
      user: `校验错误：\n${schemaError}\n\n原 JSON：\n${json}`,
      maxTokens: 1600, timeoutMs: 90000, reasoningEffort: 'none'
    })
    return String(r.text ?? '')
  })
}