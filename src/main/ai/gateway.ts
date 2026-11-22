import { all, get, run, settingGet, settingSet } from '../db'
import type { EndpointConfig } from '../../shared/types'
// JSON 抽取/截断抢救是零依赖纯函数，放在 shared 里让 CLI 与单元测试也能直接验证
import { extractJson, salvageElements } from '../../shared/knowledge-core.mjs'
// 错误分类同样是零依赖纯函数：让"模型服务没启动"的秒级失败有专门可读提示
import { classifyError } from '../../shared/ai-error-core.mjs'
// 内置答疑小模型（llama.cpp CPU 推理）：懒启动、零显存、空闲自动卸载
import { ensureTutor, touchTutor, TUTOR_ALIAS, TUTOR_BASE_URL, TUTOR_ENDPOINT_ID, TUTOR_PORT } from './tutor-model'

/**
 * OpenAI 兼容网关：多端点注册 + 角色路由 + JSON 严格解析 + 重试降级 + 用量记账。
 * 不依赖 Electron API，可在纯 Node 下测试。
 */

// 本机推理栈是 Strata（OpenAI 兼容，端口 1234，模型别名 qwen），不是 Ollama（11434）。
// 端口必须与 docs/ops/local-model-service.md 的实测启动方式一致，否则全新安装会默认打到无人监听的端口。
export const DEFAULT_ENDPOINTS: EndpointConfig[] = [
  // 内置答疑专精小模型：随项目分发、CPU 推理（显存 0）、按需启动/空闲卸载，负责"看不懂时的讲解"
  { id: TUTOR_ENDPOINT_ID, label: '本地答疑·Qwen3.8-4B（CPU，零显存）', baseUrl: TUTOR_BASE_URL, model: TUTOR_ALIAS, role: 'tutor', enabled: true, local: true, temperature: 0.4, maxTokens: 250 },
  { id: 'local-qwen', label: '本地 qwen（免费离线）', baseUrl: 'http://127.0.0.1:1234/v1', model: 'qwen', role: 'fast', enabled: true, local: true, temperature: 0.3 },
  { id: 'deepseek-chat', label: 'DeepSeek V3（在线强档）', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', role: 'strong', enabled: true, temperature: 0.2 }
]

/** 判断端点是否是内置答疑模型（id 或端口命中都算，便于用户改过 baseUrl 后仍能识别） */
export function isLocalTutor(ep: EndpointConfig): boolean {
  return ep.id === TUTOR_ENDPOINT_ID || ep.baseUrl.includes(`:${TUTOR_PORT}`)
}

/** 连接层故障分类：让"模型服务没启动"这种秒级失败有专门的可读提示，而不是笼统的 fetch failed。 */
// aborted 不是故障：是用户自己点了「停止生成」。它必须独立成一类，
// 否则会被当成 timeout/network 去重试、降级，甚至被界面提示「模型服务异常」。
export type AiErrorKind = 'service-down' | 'timeout' | 'http' | 'network' | 'empty' | 'budget' | 'aborted' | 'unknown'
export interface ClassifiedError { kind: AiErrorKind; message: string; retryable: boolean }

export function endpoints(): EndpointConfig[] {
  const saved = settingGet<EndpointConfig[]>('ai.endpoints')
  if (Array.isArray(saved) && saved.length) {
    // 老库/老配置升级：把后续版本新增的「内置答疑模型」补进去（用户自己动手删过也不会被反复加回，
    // 因为只要列表里出现过该 id 就算他做过选择；这里只在完全没出现过时补一次）。
    if (!saved.some((e) => e.id === TUTOR_ENDPOINT_ID)) {
      const tutor = DEFAULT_ENDPOINTS.find((d) => d.id === TUTOR_ENDPOINT_ID)!
      const merged = [tutor, ...saved]
      settingSet('ai.endpoints', merged)
      return merged
    }
    return saved
  }
  // 首次：允许用环境变量播种（便于初期免配置跑通）
  const seeded = [...DEFAULT_ENDPOINTS]
  const key = process.env.DEEPSEEK_API_KEY || process.env.FORGE_API_KEY
  if (key) {
    for (const e of seeded) if (!e.local) e.apiKey = key
    if (process.env.DEEPSEEK_BASE_URL) seeded.find((e) => e.id === 'deepseek-chat')!.baseUrl = process.env.DEEPSEEK_BASE_URL.replace(/\/$/, '')
    if (process.env.LLM_MODEL) seeded.find((e) => e.id === 'deepseek-chat')!.model = process.env.LLM_MODEL
  }
  settingSet('ai.endpoints', seeded)
  return seeded
}
export function saveEndpoints(list: EndpointConfig[]) {
  settingSet('ai.endpoints', list)
}

export type AiRole = 'fast' | 'strong' | 'tutor'

export function pickEndpoint(role: AiRole, endpointId?: string): EndpointConfig | null {
  const list = endpoints().filter((e) => e.enabled !== false)
  if (endpointId) return list.find((e) => e.id === endpointId) ?? null
  const routing = settingGet<{ fastEndpointId?: string; strongEndpointId?: string; tutorEndpointId?: string }>('ai.routing') ?? {}
  const forced = role === 'fast' ? routing.fastEndpointId : role === 'tutor' ? routing.tutorEndpointId : routing.strongEndpointId
  if (forced) { const hit = list.find((e) => e.id === forced); if (hit) return hit }
  const direct = list.find((e) => e.role === role)
  if (direct) return direct
  // 答疑角色是「体验优先」而非「必须」：本地小模型没配/被禁用时退回 fast，再退 strong（云端兜底）
  if (role === 'tutor') {
    return list.find((e) => e.role === 'fast') ?? list.find((e) => e.role === 'strong')
      ?? list.find((e) => e.role === 'any') ?? list[0] ?? null
  }
  return list.find((e) => e.role === 'any') ?? list[0] ?? null
}

export class NoEndpoint extends Error {}

export interface ChatOpts {
  task: string
  system?: string
  user: string
  role?: AiRole
  endpointId?: string
  temperature?: number
  maxTokens?: number
  timeoutMs?: number
  /**
   * 外部取消信号（界面上的「停止生成」）。
   *
   * 用户经常打到一半就发出去，或发现模型答歪了，需要立刻停下再补充重问。
   * 传进来后与内部超时用的 AbortController 合并：外部 abort 时把内部的一起停，
   * 但收尾要能分辨——外部取消抛 kind='aborted'，调用方据此静默收场，
   * 而不是当成网络失败去重试或降级换端点。
   */
  signal?: AbortSignal
  refId?: string
  refType?: string
  /**
   * 跨端点降级（只给对话类任务用，批量判分/组卷永远不降级）。
   *
   * 首选端点「连不上」（服务没起、超时、网络断、返回空）时，按设置里的
   * ai.fallback 顺序换端点再试一遍，而不是直接把错误甩给用户。
   * 批量任务传 false：弱模型产出的卷子比报错更糟，宁可让用户看到失败。
   */
  fallback?: boolean
  /**
   * 思考链开关（仅本地端点有效，云端 API 不认 chat_template_kwargs）。
   *
   * - true：要求它先想再答。Qwen3 系会把思考放 `reasoning_content` 一起返回，
   *   界面折叠展示「它是怎么想的」。
   * - false：显式关掉（省 token、省时间）。
   * - 不传：内置答疑模型默认关（答疑要直给），其它端点保持各自模板默认。
   *
   * 注意：打开后思考内容也吃 max_tokens。实测本机 35B 在显存被占、退化成 CPU
   * 推理时只有 ~5 tok/s，想 800 个 token 就是两三分钟——调用方要同步放宽超时。
   */
  think?: boolean
  /**
   * 思考力度（OpenAI 兼容的 reasoning_effort，云端思考模型认这个）。
   *
   * 不传 effort 时，部分托管思考模型（百度千帆的 glm-5.3-flash 实测）会把
   * max_tokens 当思考池——思考永远占 ~92% 预算，加预算它跟着涨，正文永远轮不上。
   * 传了之后思考量才受控：medium 实测 ~150 tokens，none 实测彻底不思考。
   * 端点不认这个参数报 400 时，网关会自动去掉该参数重试一次。
   */
  reasoningEffort?: 'none' | 'low' | 'medium' | 'high'
}
export interface ChatResult {
  text: string
  /** 模型这一轮的思考过程（开了思考链才有）。调用方不要把它塞回上下文，只拿来展示 */
  reasoning?: string
  model: string; endpointId: string; inTokens: number; outTokens: number; ms: number
  /** 命中提示词缓存的输入 token（端点上报才有；流式没有 usage 时为 0，界面显示「未知」） */
  cachedTokens?: number
  /** 本轮结束原因：stop=自然写完；length=思考/正文被 max_tokens 截断（话可能说了一半） */
  finishReason?: string
  /** 这次是降级来的：原本该走的端点 id。没降级就没有这个字段 */
  fallbackFrom?: string
  /** 给界面看的一句人话说明（「A 没连上，这条是 B 回的」） */
  fallbackNote?: string
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * 把外部取消信号接到内部 AbortController 上，返回清理函数。
 *
 * 内部 controller 还挂着超时：任何一个先 abort，fetch 都会立刻断。
 * 监听必须用 { once: true } 并在 finally 里移除，否则一个长命 signal 反复调用
 * 会攒下一堆再也不会触发的监听（每轮对话都加一个，进程不重启就不释放）。
 */
function linkAbort(signal: AbortSignal | undefined, ac: AbortController): () => void {
  if (!signal) return () => {}
  // 传进来之前就已经被取消：直接把内部 controller 也停掉，省一次没意义的请求
  if (signal.aborted) { ac.abort(signal.reason); return () => {} }
  const onAbort = () => ac.abort(signal.reason)
  signal.addEventListener('abort', onAbort, { once: true })
  return () => signal.removeEventListener('abort', onAbort)
}

/**
 * 哪些故障值得换端点再试：连不上 / 超时 / 网络断 / 返回空。
 * HTTP 4xx（Key 错、模型名不存在）不降级——换了端点只会把「配置错了」掩盖成「换个试试」，
 * 用户更难定位。批量任务根本不会走到这里（调用方不传 fallback）。
 */
const FALLBACK_KINDS: ReadonlySet<AiErrorKind> = new Set<AiErrorKind>(['service-down', 'timeout', 'network', 'empty'])

/** 降级候选：首选之外、还开着的端点。用户排了顺序就照办；没排就「内置答疑模型 → 在线 → 其它本地」 */
export function fallbackCandidates(first: EndpointConfig): EndpointConfig[] {
  const cfg = settingGet<{ enabled?: boolean; order?: string[] }>('ai.fallback')
  if (cfg?.enabled === false) return []
  const rest = endpoints().filter((e) => e.enabled !== false && e.id !== first.id)
  const order = Array.isArray(cfg?.order) ? cfg!.order! : []
  if (order.length) {
    // 只认用户列出来的顺序；列了但已被禁用的端点 natural 地被 rest 过滤掉
    return order.map((id) => rest.find((e) => e.id === id)).filter((e): e is EndpointConfig => !!e)
  }
  return [
    ...rest.filter(isLocalTutor),                        // 内置 4B：零显存、CPU 就能跑，最适合兜底
    ...rest.filter((e) => !isLocalTutor(e) && !e.local), // 在线端点
    ...rest.filter((e) => !isLocalTutor(e) && e.local)   // 别的本地模型（可能和首选抢显存，垫底）
  ]
}

export async function chat(o: ChatOpts): Promise<ChatResult> {
  const first = pickEndpoint(o.role ?? 'fast', o.endpointId)
  if (!first) throw new NoEndpoint('尚未配置可用的 AI 端点，请在设置页添加 OpenAI 兼容端点')
  if (!o.fallback) return chatOnce(o, first)

  const chain = [first, ...fallbackCandidates(first)]
  let firstErr: any = null
  for (let i = 0; i < chain.length; i++) {
    const ep = chain[i]
    // 兜底走内置 4B 时压缩预算：CPU 推理开思考会把等待拉到分钟级，它本来也不是主力
    const eff: ChatOpts = i > 0 && isLocalTutor(ep)
      ? { ...o, think: false, maxTokens: Math.min(o.maxTokens ?? 520, 520), timeoutMs: Math.min(o.timeoutMs ?? 120000, 120000) }
      : o
    try {
      const r = await chatOnce(eff, ep, i > 0 ? first.id : undefined)
      if (i > 0) {
        r.fallbackFrom = first.id
        r.fallbackNote = `「${first.label}」没连上，这条是「${ep.label}」回的`
      }
      return r
    } catch (e: any) {
      if (!firstErr) firstErr = e
      if (!FALLBACK_KINDS.has(e?.kind)) throw e
    }
  }
  // 全都没连上：把首选端点的原始错误抛出去（那才是真实原因），并说明已经试过降级
  const tried = chain.length - 1
  const base = firstErr?.message ?? 'AI 调用失败'
  const err = new Error(tried > 0 ? `${base}（已自动试过 ${tried} 个备用端点，都没连上）` : base)
  ;(err as any).kind = firstErr?.kind ?? 'unknown'
  throw err
}

/** 单个端点的一次调用（含端点内短重试）。降级由外层 chat() 负责，这里只管把这一枪打好 */
async function chatOnce(o: ChatOpts, ep: EndpointConfig, fallbackFrom?: string): Promise<ChatResult> {
  // 内置答疑模型：懒启动。没进程就拉起来（首次约 3-6s），失败把具体原因抛给上层而不是笼统 fetch failed
  if (isLocalTutor(ep)) {
    const w = await ensureTutor()
    if (!w.ok) {
      const err = new Error(w.message)
      ;(err as any).kind = 'service-down'
      throw err
    }
  }
  const t0 = Date.now()
  const body: Record<string, unknown> = {
    model: ep.model,
    messages: [
      ...(o.system ? [{ role: 'system', content: o.system }] : []),
      { role: 'user', content: o.user }
    ],
    temperature: o.temperature ?? ep.temperature ?? 0.2,
    stream: false
  }
  // Qwen3.5 默认开思考链，reasoning 会把 max_tokens 吃光导致正文为空；答疑场景要直给，默认显式关闭。
  // 只有调用方明确要「看它怎么想」（think=true）才打开——那类任务必须自己放宽 max_tokens 与超时。
  const wantThink = o.think === true ? true : o.think === false ? false : isLocalTutor(ep) ? false : undefined
  if (wantThink !== undefined && ep.local) body.chat_template_kwargs = { enable_thinking: wantThink }
  // 云端思考模型的思考力度。默认一律 'none'：判分/出题/翻译/探活这些任务用户看不到思考，
  // 被默认思考烧光预算纯属浪费（实测 fast 路由指到百度 glm-5.3-flash 时，
  // 不传 effort 它把 max_tokens 当思考池，思考占 ~92%）。要展示思考的任务显式传 medium/high。
  // 不认该参数的端点报 400 时在请求处去参重试。
  body.reasoning_effort = o.reasoningEffort ?? 'none'
  const maxTok = o.maxTokens ?? ep.maxTokens
  if (maxTok) body.max_tokens = maxTok

  const url = `${ep.baseUrl.replace(/\/+$/, '')}/chat/completions`
  const timeoutMs = o.timeoutMs ?? 90000
  let lastErr = ''
  let lastKind: AiErrorKind = 'unknown'
  for (let attempt = 1; attempt <= 2; attempt++) {
    // controller 与清理函数声明在 try 外：finally 里要用它们，块作用域内声明的看不见
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeoutMs)
    // 外部「停止生成」与内部超时共用这个 controller，收尾时把它摘掉
    const unlink = linkAbort(o.signal, ac)
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(ep.apiKey ? { authorization: `Bearer ${ep.apiKey}` } : {}) },
        body: JSON.stringify(body),
        signal: ac.signal
      })
      clearTimeout(timer)
      if (!res.ok) {
        const txt = await res.text()
        // 端点不认 reasoning_effort（严格校验未知参数）：去掉重试，别让整个调用废掉
        if (res.status === 400 && body.reasoning_effort && /reasoning_effort/i.test(txt)) delete body.reasoning_effort
        lastErr = `HTTP ${res.status} ${txt.slice(0, 200)}`; lastKind = 'http'; throw new Error(lastErr)
      }
      const j: any = await res.json()
      const msg: any = j?.choices?.[0]?.message ?? {}
      const text: string = msg.content ?? ''
      // Qwen3 / DeepSeek 系把思考放 reasoning_content；有的 OpenAI 兼容层叫 reasoning
      const reasoning = String(msg.reasoning_content ?? msg.reasoning ?? '').trim()
      const finish: string | null = j?.choices?.[0]?.finish_reason ?? null
      if (!text.trim()) {
        // 与流式同口径：思考流出来了且被 length 截断 → 预算烧光（budget）；
        // 真的什么都没有 → empty。budget 重试同参数必复发，标成不可重试。
        const budgetBurned = Boolean(reasoning) && finish === 'length'
        lastErr = budgetBurned
          ? `思考把输出预算吃光了：max_tokens=${maxTok ?? '未设'} 全部花在思考上，正文没开始写`
          : '模型返回空内容'
        lastKind = budgetBurned ? 'budget' : 'empty'
        throw new Error(lastErr)
      }
      const usage = j?.usage ?? {}
      const out: ChatResult = {
        text,
        reasoning: reasoning || undefined,
        model: j?.model ?? ep.model,
        endpointId: ep.id,
        inTokens: usage.prompt_tokens ?? 0,
        outTokens: usage.completion_tokens ?? 0,
        // OpenAI 兼容层把缓存放 prompt_tokens_details.cached_tokens；有的端点直接给 cached_tokens
        cachedTokens: Number(usage.prompt_tokens_details?.cached_tokens ?? usage.cached_tokens ?? 0) || 0,
        ms: Date.now() - t0,
        finishReason: finish ?? undefined
      }
      logUsage(o, out, true, fallbackFrom ? `fallback:${fallbackFrom}` : undefined)
      if (isLocalTutor(ep)) touchTutor()
      return out
    } catch (e: any) {
      const c = classifyError(e, { timeoutMs, baseUrl: ep.baseUrl, local: ep.local })
      lastErr = c.message; lastKind = c.kind
      // 外部取消导致的断流会被分类成 timeout/network；以外部 signal 为准覆盖回来。
      // 这是用户主动停的，重试与降级都不该发生。
      if (o.signal?.aborted) { lastErr = '已停止生成'; lastKind = 'aborted'; break }
      // 超时（重 payload 再试必再超时）与服务未启动（没人监听，重试只会再秒拒）都不重试；
      // 只有 HTTP/网络/空响应这类可能瞬时恢复的错误，才在第一次失败后短暂等待重试。
      if (!c.retryable) break
      if (attempt === 1) await sleep(800)
    } finally {
      clearTimeout(timer)
      unlink()
    }
  }
  logUsage(o, { text: '', model: ep.model, endpointId: ep.id, inTokens: 0, outTokens: 0, ms: Date.now() - t0 }, false, lastErr)
  const err = new Error(lastErr || 'AI 调用失败')
  ;(err as any).kind = lastKind
  throw err
}

/** 流式回调：思考链与正文各自一份增量 */
export interface StreamCallbacks {
  onReason?: (d: string) => void
  onText?: (d: string) => void
}

/**
 * 流式对话：思考过程与正文随生成逐步推给调用方，而不是等完整 JSON 一次落地。
 *
 * 降级语义与 chat() 一致：首选端点在「吐出第一个增量之前」失败（连不上 / 超时 / 空），
 * 换备用端点重来；一旦开始吐增量，中途断流就只能把错误抛出去——
 * 界面上已经渲染了半段话，换端点重打会让前后两半对不上。
 */
export async function chatStream(o: ChatOpts, cb: StreamCallbacks): Promise<ChatResult> {
  const first = pickEndpoint(o.role ?? 'fast', o.endpointId)
  if (!first) throw new NoEndpoint('尚未配置可用的 AI 端点，请在设置页添加 OpenAI 兼容端点')

  const chain = [first, ...fallbackCandidates(first)]
  let firstErr: any = null
  for (let i = 0; i < chain.length; i++) {
    const ep = chain[i]
    const eff: ChatOpts = i > 0 && isLocalTutor(ep)
      ? { ...o, think: false, maxTokens: Math.min(o.maxTokens ?? 520, 520), timeoutMs: Math.min(o.timeoutMs ?? 120000, 120000) }
      : o
    try {
      const r = await chatOnceStream(eff, ep, i > 0 ? first.id : undefined, cb)
      if (i > 0) {
        r.fallbackFrom = first.id
        r.fallbackNote = `「${first.label}」没连上，这条是「${ep.label}」回的`
      }
      return r
    } catch (e: any) {
      if (e?.streamed) throw e   // 已经吐过增量：没有干净的退路，直接抛
      if (!firstErr) firstErr = e
      if (!FALLBACK_KINDS.has(e?.kind)) throw e
    }
  }
  const tried = chain.length - 1
  const base = firstErr?.message ?? 'AI 调用失败'
  const err = new Error(tried > 0 ? `${base}（已自动试过 ${tried} 个备用端点，都没连上）` : base)
  ;(err as any).kind = firstErr?.kind ?? 'unknown'
  throw err
}

/** 单端点的流式调用。SSE 逐行解析：reasoning_content / reasoning 是思考，content 是正文 */
async function chatOnceStream(o: ChatOpts, ep: EndpointConfig, fallbackFrom: string | undefined, cb: StreamCallbacks): Promise<ChatResult> {
  if (isLocalTutor(ep)) {
    const w = await ensureTutor()
    if (!w.ok) {
      const err = new Error(w.message)
      ;(err as any).kind = 'service-down'
      throw err
    }
  }
  const t0 = Date.now()
  const body: Record<string, unknown> = {
    model: ep.model,
    messages: [
      ...(o.system ? [{ role: 'system', content: o.system }] : []),
      { role: 'user', content: o.user }
    ],
    temperature: o.temperature ?? ep.temperature ?? 0.2,
    stream: true
  }
  const wantThink = o.think === true ? true : o.think === false ? false : isLocalTutor(ep) ? false : undefined
  if (wantThink !== undefined && ep.local) body.chat_template_kwargs = { enable_thinking: wantThink }
  // 云端思考模型的思考力度（默认 'none'，理由见 chatOnce 同名注释）；不认该参数的端点报 400 时在请求处去参重发
  body.reasoning_effort = o.reasoningEffort ?? 'none'
  const maxTok = o.maxTokens ?? ep.maxTokens
  if (maxTok) body.max_tokens = maxTok

  const url = `${ep.baseUrl.replace(/\/+$/, '')}/chat/completions`
  const timeoutMs = o.timeoutMs ?? 90000
  let text = ''
  let reasoning = ''
  let streamed = false   // 是否已经向回调吐过增量（决定还能不能降级换端点）

  const ac = new AbortController()
  // 空闲超时：每收到一个块就重置。流式下「卡住」表现为长时间没有任何新块，
  // 和一次性请求的超时含义不同——这里衡量的是生成是否还在推进
  let idle = setTimeout(() => ac.abort(), timeoutMs)
  const kick = () => { clearTimeout(idle); idle = setTimeout(() => ac.abort(), timeoutMs) }
  // 外部「停止生成」接进来：它和空闲超时谁先来都算这个请求结束
  const unlink = linkAbort(o.signal, ac)
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(ep.apiKey ? { authorization: `Bearer ${ep.apiKey}` } : {}) },
      body: JSON.stringify(body),
      signal: ac.signal
    })
    if (!res.ok) {
      const msg = `HTTP ${res.status} ${(await res.text()).slice(0, 200)}`
      // 端点不认 reasoning_effort（严格校验未知参数）：此时还没吐过任何增量，去参重发是干净的
      if (res.status === 400 && body.reasoning_effort && /reasoning_effort/i.test(msg)) {
        clearTimeout(idle)
        const { reasoningEffort: _drop, ...rest } = o
        return await chatOnceStream(rest, ep, fallbackFrom, cb)
      }
      throw new Error(msg)
    }
    if (!res.body) { const e = new Error('模型返回空内容'); (e as any).kind = 'empty'; throw e }

    let buf = ''
    let usage: any = null
    let finish: string | null = null
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      kick()
      buf += new TextDecoder().decode(chunk, { stream: true })
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      for (const line of lines) {
        const s = line.trim()
        if (!s.startsWith('data:')) continue
        const payload = s.slice(5).trim()
        if (payload === '[DONE]') continue
        let j: any
        try { j = JSON.parse(payload) } catch { continue }   // 心跳/残行，跳过
        const d = j?.choices?.[0]?.delta ?? {}
        const rDelta = String(d.reasoning_content ?? d.reasoning ?? '')
        const tDelta = String(d.content ?? '')
        if (rDelta) { reasoning += rDelta; streamed = true; cb.onReason?.(rDelta) }
        if (tDelta) { text += tDelta; streamed = true; cb.onText?.(tDelta) }
        if (j?.choices?.[0]?.finish_reason) finish = j.choices[0].finish_reason
        if (j?.usage) usage = j.usage
      }
    }
    if (!text.trim()) {
      // 思考把 max_tokens 吃光时正文会是空的。区分两种情况：
      //  - budget：思考确实流出来了、被 length 截断——换端点也没用（同参数大概率复发），
      //    要靠调用方换策略（如关掉思考重答），标记 kind='budget'；
      //  - empty：思考和正文都没有，才走端点级降级。
      const budgetBurned = Boolean(reasoning.trim()) && finish === 'length'
      const e = budgetBurned
        ? new Error(`思考把输出预算吃光了：max_tokens=${maxTok ?? '未设'} 全部花在思考上（约 ${Math.ceil(reasoning.length / 3)} tokens），正文没开始写`)
        : new Error('模型返回空内容（可能思考链把输出预算吃光了）')
      ;(e as any).kind = budgetBurned ? 'budget' : 'empty'
      ;(e as any).streamed = streamed
      throw e
    }
    const out: ChatResult = {
      text,
      reasoning: reasoning.trim() || undefined,
      model: ep.model,
      endpointId: ep.id,
      // 流式响应大多不带 usage：按字符数粗估（中文 ~3 字符/token），记账口径够用
      inTokens: usage?.prompt_tokens ?? Math.ceil((String(o.system ?? '').length + o.user.length) / 3),
      outTokens: usage?.completion_tokens ?? Math.ceil((text.length + reasoning.length) / 3),
      cachedTokens: Number(usage?.prompt_tokens_details?.cached_tokens ?? usage?.cached_tokens ?? 0) || 0,
      ms: Date.now() - t0,
      finishReason: finish ?? undefined
    }
    logUsage(o, out, true, fallbackFrom ? `fallback:${fallbackFrom}` : undefined)
    if (isLocalTutor(ep)) touchTutor()
    return out
  } catch (e: any) {
    if (streamed) (e as any).streamed = true
    const c = classifyError(e, { timeoutMs, baseUrl: ep.baseUrl, local: ep.local })
    // 外部取消会被分类成 timeout/network；以外部 signal 为准，抛可辨认的 aborted。
    // 已经吐过的增量留在界面上不管——调用方自己决定保留还是清掉。
    const stopped = o.signal?.aborted === true
    logUsage(o, { text: '', model: ep.model, endpointId: ep.id, inTokens: 0, outTokens: 0, ms: Date.now() - t0 }, false, stopped ? 'aborted' : c.message)
    const err = new Error(stopped ? '已停止生成' : c.message)
    ;(err as any).kind = stopped ? 'aborted' : c.kind
    ;(err as any).streamed = streamed
    throw err
  } finally {
    clearTimeout(idle)
    unlink()
  }
}

/** 结构化输出：整段解析失败先尝试逐元素抢救，实在救不回才补一轮"只准输出 JSON"的修复请求 */
export async function chatJson<T = any>(o: ChatOpts): Promise<{ data: T } & ChatResult> {
  const r = await chat(o)
  try { return { ...r, data: extractJson(r.text) as T } } catch { /* fall through */ }
  const salvaged = salvageElements(r.text)
  if (salvaged?.length) {
    logUsage(o, r, true, `salvaged:${salvaged.length}`)   // 留痕：这批题是从截断输出里抢救的
    return { ...r, data: salvaged as unknown as T }
  }
  if (!r.text.trim()) throw new Error('模型返回空内容，无法修复')
  const fixed = await chat({
    ...o,
    task: o.task + ':repair',
    system: '你是一个只输出合法 JSON 的序列化器。把输入内容整理成要求的 JSON，不要任何解释文字。',
    user: `要求：保持原意，输出合法 JSON（UTF-8，不加 markdown 代码块）。\n原始输出：\n${r.text.slice(0, 6000)}`,
    temperature: 0,
    // 修复只是重排版，不该比重试原文更久；不给上限就会拖满 90s×2 次重试
    timeoutMs: Math.min(o.timeoutMs ?? 60000, 60000),
    refId: o.refId,
    refType: o.refType
  })
  try { return { ...fixed, data: extractJson(fixed.text) as T } } catch {
    const again = salvageElements(fixed.text)
    if (again?.length) return { ...fixed, data: again as unknown as T }
    throw new Error('模型输出无法解析为 JSON')
  }
}

function logUsage(o: ChatOpts, r: ChatResult, ok: boolean, note?: string) {
  run(`INSERT INTO ai_log(ts,task,model,in_tokens,out_tokens,ms,ref_type,ref_id,ok,note)
       VALUES(datetime('now','localtime'),?,?,?,?,?,?,?,?,?)`,
    [o.task, r.model, r.inTokens, r.outTokens, r.ms, o.refType ?? '', o.refId ?? '', ok ? 1 : 0, note ?? ''])
}

export async function testEndpoint(cfg: EndpointConfig): Promise<{ ok: boolean; message: string; latency: number; models?: string[] }> {
  const t0 = Date.now()
  const base = cfg.baseUrl.replace(/\/+$/, '')
  try {
    const res = await fetch(`${base}/models`, { headers: cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}, signal: AbortSignal.timeout(12000) })
    const models = res.ok ? ((await res.json() as any)?.data ?? []).map((m: any) => m.id).slice(0, 20) : undefined
    if (res.ok) return { ok: true, message: `/models 可用${models?.length ? `，共 ${models.length} 个模型` : ''}`, latency: Date.now() - t0, models }
  } catch { /* 很多端点不实现 /models，继续试对话 */ }
  try {
    const r = await chat({ task: 'test', endpointId: cfg.id, user: '回复两个字：可用', maxTokens: 16, timeoutMs: 20000 })
    return { ok: true, message: `对话连通：${r.text.slice(0, 40)}`, latency: Date.now() - t0 }
  } catch (e: any) {
    return { ok: false, message: String(e?.message || e), latency: Date.now() - t0 }
  }
}

export function usageSummary(days = 7) {
  return get<{ calls: number; tokens: number; ms: number; fails: number }>(
    `SELECT COUNT(*) calls, COALESCE(SUM(in_tokens+out_tokens),0) tokens, COALESCE(SUM(ms),0) ms,
       SUM(CASE WHEN ok=0 THEN 1 ELSE 0 END) fails
     FROM ai_log WHERE ts>=datetime('now','localtime',?)`, [`-${days} day`]) ?? { calls: 0, tokens: 0, ms: 0, fails: 0 }
}
export function usageByTask(days = 7) {
  // ⚠️ 这里必须用 all()：get() 走 prepare().get()，只返回「一行」而不是数组。
  // 之前误用 get() 导致渲染层 v-for 迭代到的是单个对象的各个字段值（界面出现 "次 · tokens · NaNs"）。
  return all<{ task: string; calls: number; tokens: number; ms: number; fails: number }[]>(
    `SELECT task, COUNT(*) calls, COALESCE(SUM(in_tokens+out_tokens),0) tokens, COALESCE(SUM(ms),0) ms,
       SUM(CASE WHEN ok=0 THEN 1 ELSE 0 END) fails
     FROM ai_log WHERE ts>=datetime('now','localtime',?) GROUP BY task ORDER BY calls DESC`, [`-${days} day`]) ?? []
}
export function recentAiErrors(limit = 20) {
  return all<{ ts: string; task: string; model: string; note: string }[]>(
    `SELECT ts,task,model,note FROM ai_log WHERE ok=0 ORDER BY id DESC LIMIT ?`, [limit]) ?? []
}
