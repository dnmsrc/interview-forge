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
import { all, get, run as exec } from '../db'
import { handwriteCoachProfile } from './handwrite'
import { coachAnswer, entryNames, reasoningNeedsZh, translateReasoning } from '../ai/coach'
import { chat } from '../ai/gateway'
import { runLevel } from '../../shared/project-core.mjs'
import type {
  ArchifyResult, CoachAskResult, CoachDeltaEvent, CoachMsg, CoachProfile, CoachRun, CoachSession, CoachState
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
  return { profile, code, driver, msgs, state: readState(profile.id), lastRun, endpointId }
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
  exec('UPDATE handwrite_session SET endpoint_id=?, updated_at=? WHERE handwrite_id=?', [ep || null, now(), profile.id])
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

function normalizeError(raw: any, profile: CoachProfile, codeLines: number) {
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
  if (missing && name === 'ReferenceError' && !err.diag) {
    const ref = missing[1].trim()
    const isEntry = entryNames(profile).includes(ref)
    if (isEntry) {
      // 他换了写法（比如把工厂函数写成了 class），场景还在调旧名字——这不是他写错，
      // 是场景过时了。教学上要把这两个方向分开：让他改代码去凑旧场景，等于又回到
      // 「预设写法」的老路；正确动作是让 bot 按他现在的代码重新出一段场景。
      err.diag = {
        source: 'code', kind: 'runtime', adapt: true,
        title: `场景还在调 ${ref}，你的代码里已经不用这个名字了`,
        reason: `这段场景是按你之前的代码生成的。你换了写法它没跟上——不是你写错了，用什么形式实现（函数、class、const）都行。`,
        fix: `让 bot 按你现在的代码重新出一段场景，接着跑。`
      }
    } else {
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

/** 跑一段场景脚本。用户代码与脚本共享同一个 context，所以脚本能直接调他写的函数 */
async function execScenario(profile: CoachProfile, code: string, driver: string): Promise<CoachRun> {
  const src = String(code ?? '')
  const drv = wrapDriver(driver)
  const codeLines = src.split('\n').length
  const r: any = await runLevel(src, drv, { timeoutMs: SCENARIO_TIMEOUT_MS })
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
  let error = r.error ? normalizeError(r.error, profile, codeLines) : null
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
  return {
    driver,
    cases,
    logs: Array.isArray(r.logs) ? r.logs : [],
    error,
    ms: Number(r.ms ?? 0)
  }
}

/**
 * 手动/自动跑一次场景。
 * 空脚本直接返回一句人话，不执行——运行空脚本只会得到「什么也没发生」，
 * 而用户点按钮是想看结果，不是想看空白。
 */
export async function coachRun(id: string, code: string, driver: string): Promise<CoachRun> {
  const profile = handwriteCoachProfile(id)
  if (!profile) throw new Error('这道题还不能进工作台')
  const src = String(code ?? '')
  const drv = String(driver ?? '')
  exec('UPDATE handwrite_session SET code=?, driver=?, updated_at=? WHERE handwrite_id=?', [src, drv, now(), id])
  if (!drv.trim()) {
    return {
      driver: '',
      cases: [],
      logs: [],
      error: {
        name: 'NoScenario',
        message: '还没有场景脚本',
        stack: '',
        diag: {
          source: 'tests', kind: 'runtime',
          title: '还没有场景可以跑',
          reason: '响应面板跑的是教练给的那段场景脚本，不是你的代码本身——它负责调用你写的函数、把结果和期望摆出来对比。',
          fix: '在右边问一句「什么样才算写对了」，教练会给一段场景；它到了这里会自动跑。'
        }
      },
      ms: 0
    }
  }
  return execScenario(profile, src, drv)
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
    // 以这道题存的选择为准；旧调用方没传就用它，都没设就交给路由
    endpointId: savedEndpoint ?? (String(endpointId ?? '').trim() || undefined)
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
}

/** 清空这道题：代码回到空壳，对话只剩开场白。用户想从零再来一次时用 */
export function coachReset(id: string): { ok: boolean } {
  const profile = handwriteCoachProfile(id)
  if (!profile) throw new Error('这道题还不能进工作台')
  exec('DELETE FROM handwrite_msg WHERE handwrite_id=?', [id])
  exec('DELETE FROM handwrite_session WHERE handwrite_id=?', [id])
  ensureSession(profile)
  return { ok: true }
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