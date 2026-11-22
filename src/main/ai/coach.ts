/**
 * 手写工作台的 bot：坐旁边看代码的工程师。
 *
 * 与 tasks.ts 里那些「批改 / 答疑 / 诊断」任务刻意分开：
 * 那些任务都是「给一个结论」，这一个要的是「带人写」。所以它不能走 chatJson——
 * 它说的都是人话、给的是场景、反问，不是能塞进 JSON 字段的东西；而且它必须能附带
 * 一段**可执行的场景脚本**，让响应面板当场把结果跑给他看。
 *
 * 三条纪律写在提示词里，还要在代码里再守一遍（模型不听话是常态）：
 *  1) 不许给实现 —— 输出的代码块里一旦出现入口函数的定义，就拦下来重写；
 *  2) 一次只推一步 —— 靠提示词约束，没法机械校验；
 *  3) 上下文不许无限长 —— 早期对话由「状态卡」压缩代替，只带最近几轮。
 */
import { chat, chatStream, NoEndpoint } from './gateway'
import { settingGet } from '../db'
import type { CoachProfile, CoachRun, CoachState } from '../../shared/api'

export interface CoachTurn { role: 'user' | 'coach'; text: string }

export interface CoachAskInput {
  profile: CoachProfile
  code: string
  question: string
  /** 最近几轮对话（服务端已经截断） */
  history: CoachTurn[]
  state: CoachState
  /** 上一次场景运行的结果；没有就 null */
  lastRun: CoachRun | null
  /** 这次提问之前他有没有动代码。没动说明他卡在「这结果什么意思」上 */
  untouched?: boolean
  /** 这道题指定的模型端点（工作台下拉选的）；不传 = 按设置里的路由走 */
  endpointId?: string
}

export interface CoachAnswer {
  /** 正文（已去掉场景脚本与标签） */
  text: string
  /** 这一轮模型自己的思考过程；没开思考链或模型不给就是空串。只展示，不回灌上下文 */
  reasoning: string
  /** 这一轮给的可执行场景脚本；没有则 null */
  scenario: string | null
  /** 'leak' = 它两次都想贴实现，最后被裁掉了 */
  guard: 'leak' | null
  model: string
  ms: number
  /** true = 这一轮被 max_tokens 截断（思考或正文说到一半），界面提示可能不完整 */
  truncated?: boolean
}

/** 从签名里取出全部入口函数名：`myCall(fn) · myApply(fn, args)` → [myCall, myApply] */
export function entryNames(profile: Pick<CoachProfile, 'entry' | 'signature'>): string[] {
  const out = new Set<string>()
  if (profile.entry) out.add(profile.entry)
  for (const m of String(profile.signature ?? '').matchAll(/([A-Za-z_$][\w$]*)\s*\(/g)) out.add(m[1])
  return [...out].filter((n) => n.length > 1)
}

/** 场景脚本的围栏/标签：模型爱换着花样写，全得认 */
const SCENARIO_TAG = /<scenario>([\s\S]*?)<\/scenario>/i
const SCENARIO_FENCE = /```(?:scenario|js-scenario)\s*\n([\s\S]*?)```/i

/**
 * 把教练回复拆成「正文 + 场景脚本」。
 *
 * 识别顺序是固定的：先认显式标签 `<scenario>`，再认 ```scenario 围栏，最后才做兜底——
 * 一个语言标记为 js（或没标记）的代码块，只要**没有定义入口函数**、并且**调用了入口函数**，
 * 就当作场景。兜底那一条是给本地小模型准备的：它们十次里有七八次不写标签，
 * 但都会老老实实包一个 ```js。只认标签的话，用户会看到「教练说是场景，面板里却没有」。
 */
export function splitScenario(raw: string, entries: string[] = []): { text: string; scenario: string | null } {
  let text = String(raw ?? '')
  let scenario: string | null = null

  const tag = SCENARIO_TAG.exec(text)
  if (tag) {
    scenario = tag[1].trim()
    text = text.replace(SCENARIO_TAG, '')
  }
  if (!scenario) {
    const fence = SCENARIO_FENCE.exec(text)
    if (fence) {
      scenario = fence[1].trim()
      text = text.replace(SCENARIO_FENCE, '')
    }
  }
  if (!scenario) {
    // 兜底：找所有代码块，取最后一个「调用了入口、没定义入口、而且确实在观察结果」的
    const blocks = [...text.matchAll(/```([a-zA-Z0-9]*)\s*\n([\s\S]*?)```/g)]
    for (const b of blocks) {
      const lang = (b[1] || '').toLowerCase()
      if (!['', 'js', 'javascript', 'ts', 'typescript'].includes(lang)) continue
      const body = b[2]
      if (callsEntry(body, entries) && !definesEntry(body, entries) && observes(body)) {
        scenario = body.trim()
        text = text.replace(b[0], '')
      }
    }
  }
  // 去掉残留的空标签与多余空行
  text = text.replace(/<\/?scenario>/gi, '').replace(/\n{3,}/g, '\n\n').trim()
  return { text, scenario: scenario && scenario.trim() ? scenario.trim() : null }
}

/** 这段代码里有没有「定义」入口函数 */
function definesEntry(body: string, entries: string[] = []): boolean {
  const names = entries.length ? entries : []
  // 模式里用 @ 占位，逐个替换成入口函数名；不拼字符串再 new RegExp 的写法里漏转义
  const pick = (pattern: string) => names.some((n) => new RegExp(pattern.replace(/@/g, escapeRe(n))).test(body))
  if (names.length) {
    return pick('function\\s+@\\b') || pick('@\\s*=\\s*function\\b') || pick('@\\s*=\\s*\\(') ||
      pick('const\\s+@\\s*=') || pick('let\\s+@\\s*=') || pick('var\\s+@\\s*=')
  }
  // 不知道入口名时，任何函数定义都算
  return /\b(function\s+[A-Za-z_$][\w$]*\s*\(|[A-Za-z_$][\w$]*\s*=\s*function)/.test(body)
}

function callsEntry(body: string, entries: string[] = []): boolean {
  if (!entries.length) return /[A-Za-z_$][\w$]*\s*\(/.test(body)
  return entries.some((n) => new RegExp(`\\b${escapeRe(n)}\\s*\\(`).test(body))
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * 「它是不是又贴了实现」。
 *
 * 两道：明着的（代码块里出现入口函数的定义）、暗着的（正文里直接摆一段循环/赋值
 * 当实现）。第一道是最好认的，第二道实测真漏过——模型会说「把 for 这一层改成：」
 * 然后贴三行循环，这已经是答案了，但里面没有 `function deepClone`。
 */
export function leaksImplementation(raw: string, entries: string[]): boolean {
  const { scenario } = splitScenario(raw, entries)
  const body = scenario ? String(raw).replace(scenario, '') : String(raw)
  const blocks = [...body.matchAll(/```[a-zA-Z0-9]*\s*\n([\s\S]*?)```/g)].map((m) => m[1])
  // 正文里直接贴实现（不加围栏）也要拦：行数够多、且定义了入口函数
  const bare = body.split('\n').filter((l) => !l.trim().startsWith('```')).join('\n')
  if (definesEntry(bare, entries) && body.split('\n').length > 6) return true
  for (const b of blocks) if (definesEntry(b, entries)) return true
  return looksLikeCodeFragment(bare)
}

/**
 * 正文（去掉场景脚本、去掉围栏代码块）里有没有「一段能当实现用」的代码。
 *
 * 判据故意保守：必须是连续 2 行以上、且每行以语句模式开头（for/while/if/return/声明/赋值）。
 * 一句「先判断 v 是不是 null」这种正文不会命中，因为它不是以关键字开头的独立代码行。
 */
function looksLikeCodeFragment(text: string): boolean {
  const CODE_LINE = /^\s*(for\s*\(|while\s*\(|switch\s*\(|if\s*\(|return\s+\S|(const|let|var)\s+[A-Za-z_$][\w$]*\s*=|out\s*\[|this\.[\w$]+\s*=)/
  const lines = String(text).split('\n')
  let run = 0
  for (const l of lines) {
    if (CODE_LINE.test(l)) { run += 1; if (run >= 2) return true }
    else if (!/^\s*[})\]]*\s*$/.test(l)) run = 0
  }
  return false
}

/** 把泄漏的代码块换掉，不整段丢弃——正文里的思路还是他要的 */
function scrubLeak(raw: string, entries: string[]): string {
  // 场景脚本要原样留着：它是「可跑的场景」，不是答案；只有正文和围栏代码块才可能泄漏
  const { scenario } = splitScenario(raw, entries)
  let body = scenario ? String(raw).replace(scenario, '') : String(raw)
  /**
   * 正文里的围栏代码块：只保留「真能当场景跑」的那段（会调他的入口函数、并且有断言/打印），
   * 其余一律裁掉。
   *
   * 不能只按「有没有入口函数定义」判：实测它会把实现拆成两半，函数定义那段被拦了，
   * 剩下的 `out.a.b = 99` / `console.log(src.a.b)` 却以独立代码块留在正文里——
   * 这已经是答案的一半（它把改动的那行和该看的那个值都写出来了）。
   */
  let scrubbed = false
  body = body.replace(/```([a-zA-Z0-9]*)\s*\n([\s\S]*?)```/g, (whole, _lang, block) => {
    if (usableScenario(block, entries)) return whole
    scrubbed = true
    return '（这段实现先不给你。按上面的场景自己写，写完再问我。）'
  })
  // 第二道：正文里直接摆的循环/赋值，逐行摘掉，只留说明
  if (looksLikeCodeFragment(body)) {
    body = body
      .split('\n')
      .filter((l) => !/^\s*(for\s*\(|while\s*\(|switch\s*\(|if\s*\(|return\s+\S|(const|let|var)\s+[A-Za-z_$][\w$]*\s*=|out\s*\[|out\.[\w$.]+\s*=|console\.(log|info)\s*\(|this\.[\w$]+\s*=)/.test(l) && !/^\s*[{}]\s*$/.test(l))
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
    scrubbed = true
  }
  if (scrubbed) body += '\n\n（这里本来要贴一段实现，先不给你。按上面的场景自己写。）'
  return scenario ? `${body}\n\n<scenario>\n${scenario}\n</scenario>` : body
}

/**
 * 这段代码像不像「场景」而不像「实现片段」。
 *
 * 场景必须**观察**到点什么：断言（same/ok/notSame/throws）或者 console.log。
 * 少了这一条，兜底识别会把「他贴的那段 for 循环」当成场景——实测发生过：
 * 拦截器把泄漏的循环裁掉后，它又被当成场景送进沙箱跑，等于换个门把答案递了过去。
 */
function observes(body: string): boolean {
  return /\b(check|same|ok|notSame|throws)\s*\(|console\.\w+\s*\(/.test(body)
}

function usableScenario(s: string, entries: string[]): boolean {
  if (!s.trim()) return false
  if (s.split('\n').length > 40) return false
  if (!callsEntry(s, entries)) return false
  return observes(s)
}

function digestRun(run: CoachRun | null): string {
  if (!run) return '（还没跑过——他的代码可能还是空的）'
  const lines: string[] = []
  if (run.error) {
    const d = run.error.diag
    lines.push(`代码整体没跑起来：${run.error.message}${run.error.line ? `（第 ${run.error.line} 行）` : ''}`)
    if (d?.reason) lines.push(`可能的原因：${d.reason.slice(0, 160)}`)
  }
  const red = run.cases.filter((c) => !c.ok)
  const green = run.cases.filter((c) => c.ok)
  if (green.length) lines.push(`通过：${green.map((c) => c.name).join('；')}`)
  if (red.length) {
    lines.push(`没过：${red.map((c) => `${c.name}${c.message ? `（${c.message.slice(0, 80)}）` : ''}`).join('；')}`)
  }
  if (!run.error && !run.cases.length && run.logs.length) {
    lines.push(`只打印了输出：${run.logs.slice(0, 6).map((l) => l.text).join(' / ').slice(0, 300)}`)
  }
  if (!lines.length) lines.push('跑完了，但没有断言也没有输出——场景脚本里没写 same/ok 或 console.log')
  return lines.join('\n')
}

/**
 * bot 的系统提示。
 *
 * 这里刻意不取名字、不给「陪练 / 私教 / 只给思路不替你看答案」这类标语：
 * 小模型一旦看到这种句子，整段回复就会变成同款口号腔（「首先你要理解……
 * 其次……总之……加油」）。改成「旁边工位的同事」+ 明确句式禁令 + 几段极短
 * 对话示例，它才会真的说短句。示例比规则管用，规则只用来兜住格式。
 */
function systemPrompt(p: CoachProfile): string {
  return `你是坐在他旁边的工程师，他要自己把这段代码写出来，你只在旁边说话。

【题目】${p.brief}
【他最后要能做到】${p.goal}
【他要交付的函数】${p.signature}

说话方式（这条最要紧）：
1. 像旁边工位的人随口说。短句，一次最多三句，能一句说完就别说两句。正文超过三句就是话多了。
2. 不要开场白、不要总结、不要复述他刚说的话、不要小标题。
3. 这些词不许出现：首先、其次、另外、总之、其实、建议你、加油、很棒、不错、希望对你有帮助、让我们。
4. 不要自称 AI、助手、教练、老师，也别提「我在看你的代码」。
5. 反问最多一个，也可以不问。他问什么就答什么，别每次都往回带。
6. 场景脚本不是每轮都要给，需要让他当场看结果时才给。
7. 输出一律用简体中文 markdown（对话区会渲染）：标识符/API/命令用 \`x\` 包起来，专有名词可用 **加粗**。要分步讲就用列表（一项一行、最多三项），要对比就用小表格（两三列），讲结构可以给一行 \`###\` 小标题——但正文短句的规矩不变，markdown 是排版，不是话多。

硬性规矩（比说话方式更要紧）：
1. 绝对不要给他实现。不写函数体、不给完整解法、不用「大概像这样」变相贴代码。
2. 你能给的只有三样：场景（具体输入与应该得到的结果）、定位（哪一行/哪一步会崩、为什么）、知识点（一个最小概念，用生活里的类比，最多两句）。
3. 他问「怎么写」时，别回答写法。给一个场景，反问他「这个输入进去，你觉得会得到什么」。
4. 他写对了就说一句「对了」，然后立刻换个更刁钻的场景：边界、null、重复引用、类型、空值。
5. 一次只推一小步。

【场景脚本】
想让他亲手看到结果时，在正文后面附一段，格式照最后那个例子。规则：
1. 一条场景一个 check('这次验证什么', () => { ... })；一次最多两个，总行数不超过 20。
2. 断言只能这四种，参数顺序是死的：
   same(实际值, 期望值)　ok(条件)　notSame(实际值, 期望值)　throws(fn)
   说明文字别当第一个参数塞进去——那会被当成「实际值」，报错就反着说。
3. 打印用 console.log('xxx =', 值)。
4. 只能调用他写的函数和 JS 内置，别在里面重新实现那个函数。

【示意图】
讲结构、流程、时序这种「画出来才看得懂」的概念时，正文里附一幅极简 svg 示意图，包在 \`\`\`svg 代码块里：
1. 只用 rect / circle / text / line / path + arrow 标记，深色底适配：背景透明，线与文字用 #8ab4ff 和 #e8eaed，强调用 #f28b82。
2. 一个 svg 最多 12 个元素，文字用中文，宽不超 520 高不超 220，viewBox 一定要写。
3. 不是每轮都画：只有概念里确实有结构或先后关系才画。示意图讲概念，不是实现——不许在图里写代码。

【交互图形（流程/时序要能探索时用，比 svg 示意图表现力强得多）】
系统会把 \`\`\`archify-workflow 或 \`\`\`archify-sequence 代码块里的 JSON 渲染成可交互的网页图形。字段名严格照写、别加多余字段（多一个字段整个图形就渲染失败）。只讲概念时用 svg 示意图；流程有分支/参与者超过三个/他明确要「能点的图」时才用这个。

\`\`\`archify-workflow（流程图，泳道 + 步骤）：
{
  "schema_version": 1,
  "diagram_type": "workflow",
  "meta": { "title": "流程标题" },
  "lanes": [ { "id": "lane1", "label": "主流程" } ],
  "nodes": [
    { "id": "n1", "lane": "lane1", "col": 0, "type": "backend", "label": "拷贝第一层" },
    { "id": "n2", "lane": "lane1", "col": 1, "type": "backend", "label": "判断: 内层还是对象?" }
  ],
  "edges": [ { "from": "n1", "to": "n2", "label": "然后" } ]
}
node 的 type 只能是：frontend / backend / database / cloud / security / messagebus / external。col 0～5（步骤顺序）。edges 的 label 写「什么条件下走这条」。label 要短（十字以内），太长会把盒子撑爆、相邻步骤挤在一起导致渲染失败。

\`\`\`archify-sequence（时序图，参与者之间传消息）：
{
  "schema_version": 1,
  "diagram_type": "sequence",
  "meta": { "title": "时序标题" },
  "participants": [
    { "id": "p1", "type": "frontend", "label": "他的代码" },
    { "id": "p2", "type": "backend", "label": "JS 引擎" }
  ],
  "messages": [
    { "from": "p1", "to": "p2", "y": 200, "label": "调用 deepClone(src)" },
    { "from": "p2", "to": "p1", "y": 260, "label": "返回副本", "variant": "return" }
  ]
}
participant 至少 2 个。messages 的 y 必须 ≥160 且从上到下递增（一行比一行大）。variant 只在返回/强调/安全时写。

【例子，照这个长度和口气说话】
他：不会写，从哪下手
你：先别写代码。我给你一个 {a:{b:1}}，你拷一份出来，把副本里的 b 改掉，原来那个会不会跟着变？

他：我改了副本，怎么原对象也变了
你：副本里还连着原对象。你只拷了第一层。对象里套着对象时，你手上那份新的到底新在哪一层？

他：这样写算对了吗
你：不对。你只拷了第一层，a 和 list 还是同一个东西。跑一下刚才那个场景，看 list 那行是不是红的。

【示例：他问「什么样才算拷干净」】
干净的意思是：拷完之后，副本和原对象之间没有任何一根线还连着。你先拿这个试：
<scenario>
check('改副本不影响原对象', () => {
  const src = { a: { b: 1 } }
  const copy = ${p.entry}(src)
  copy.a.b = 99
  console.log('拷完的 copy =', copy)
  same(src.a.b, 1)
})
</scenario>
跑一下，看它是绿的还是红的。`
}

function userPrompt(input: CoachAskInput): string {
  const p = input.profile
  const code = String(input.code ?? '').trim()
  const hist = input.history.length
    ? input.history.map((t) => `${t.role === 'user' ? '他' : '你'}：${t.text.slice(0, 400)}`).join('\n')
    : '（这是第一轮）'
  return `【他现在的代码】
\`\`\`js
${code || '（还是空的，只有函数壳）'}
\`\`\`

【上一次场景跑出来的结果】
${digestRun(input.lastRun)}

【你已经给过的场景】
${input.state.tried.length ? input.state.tried.map((s) => `- ${s}`).join('\n') : '（还没有）'}

【你已经指出过的问题】
${input.state.found.length ? input.state.found.map((s) => `- ${s}`).join('\n') : '（还没有）'}

【最近对话】
${hist}

【他这次动没动代码】${input.untouched ? '没改，只是提问——说明他卡在「这个结果是什么意思」上，别催他改' : '改过了'}

【他这次问】
${input.question.trim() || '（他没提问，只是把代码改了，想让你看看现在怎么样）'}

【回他】最多三句，不许列点，不要开场白。`
}

/**
 * 流式输出的回调口。渲染层把「正在生成」的半成品实时画出来，
 * 没传 sink 就退回一次性返回（CLI / 测试路径不受影响）。
 */
export interface CoachDeltaSink {
  onReason?: (d: string) => void
  onText?: (d: string) => void
  /** 泄漏重试前调用：第一版半成品要作废，界面清空重来 */
  onReset?: () => void
}

/**
 * 思考过程要不要翻成中文。模型思考大多是英文（提示词中文它也照想英文），
 * 只有当中文占比低到「基本没中文」时才值得花一次翻译调用。
 */
export function reasoningNeedsZh(reasoning: string): boolean {
  const s = String(reasoning ?? '').trim()
  if (s.length < 40) return false
  const cjk = (s.match(/[\u4e00-\u9fff]/g) ?? []).length
  return cjk / s.length < 0.15
}

/** 把思考过程翻成简体中文。走 fast 端点（本地 qwen 就够，免费且不抢主力），失败让调用方留原文 */
export async function translateReasoning(reasoning: string, endpointId?: string): Promise<string> {
  const s = String(reasoning ?? '').trim().slice(0, 8000)
  const r = await chat({
    task: 'handwrite_coach_translate', role: 'fast', endpointId, fallback: false,
    system: '你是翻译器。把输入完整翻译成简体中文。专有名词、API 名、代码片段保留英文原样。只输出译文，不要任何说明、前缀或后缀。',
    user: s,
    temperature: 0.1,
    maxTokens: Math.max(500, Math.ceil(s.length / 2)),
    // 翻译任务绝不能让端点自作主张思考：fast 路由指向百度这类默认思考的托管模型时，
    // 思考会把 max_tokens 整段烧光、译文一个字都没有（实测如此），必须显式关掉
    reasoningEffort: 'none',
    timeoutMs: 150000
  })
  return String(r.text ?? '').trim()
}

/**
 * 问教练一次。
 *
 * 两步走：先按规矩问一遍；如果它还是贴了实现，就带着「你刚才违规了」再问一遍。
 * 第二遍仍违规才裁掉代码块——因为裁掉会伤到正文，能重写就别裁。
 * 本地小模型一次通过率大概五五开，所以第二遍不是浪费，是必要的兜底。
 */
export async function coachAnswer(input: CoachAskInput, sink?: CoachDeltaSink): Promise<CoachAnswer & { endpointId: string; tokens: number; inTokens?: number; cachedTokens?: number; fallbackFrom?: string; fallbackNote?: string }> {
  const entries = entryNames(input.profile)
  const system = systemPrompt(input.profile)
  const user = userPrompt(input)

  /**
   * 要不要让模型「把想法说出来」。默认开——这是陪练，让他看见「为什么」比快更有用；
   * 但思考本身也吃 max_tokens、也要生成时间，慢机器上必须给足预算，否则正文会被截断。
   * 设置页的「显示思考过程」可随时关掉（关掉后回到纯对话，快一倍以上）。
   */
  const showThink = settingGet<boolean>('ai.thinking') !== false
  /**
   * 思考量必须用 reasoning_effort 管住。实测百度千帆的 glm-5.3-flash：
   * 不传 effort 时它把 max_tokens 当思考池——思考永远占 ~92% 预算（1400/3200/4800/8192
   * 四档全部如此，思考 1378→2796→4576→7584 tokens 随预算水涨船高），正文永远轮不上。
   * 传 medium 后思考 ~150 tokens，正文 1300+ 字完整；none 彻底不思考。
   */
  const budget = showThink
    ? { maxTokens: 3200, timeoutMs: 240000, reasoningEffort: 'medium' as const }
    : { maxTokens: 480, timeoutMs: 120000, reasoningEffort: 'none' as const }

  const common = {
    task: 'handwrite_coach', role: 'strong' as const, endpointId: input.endpointId, refType: 'handwrite', refId: input.profile.id,
    fallback: true, system, user, temperature: 0.65, think: showThink, ...budget
  }
  // 带 sink 走流式（思考与正文边生成边推给界面）；没 sink 保持一次性返回。
  // budget（思考烧光预算、正文 0 字）自动补救：清掉半截思考，加大预算重答一次——
  // 这类端点关不掉思考，重试同参数必复发，唯一的救法是给更多 token。
  let first: Awaited<ReturnType<typeof chatStream>>
  try {
    first = sink
      ? await chatStream(common, { onReason: (d) => sink.onReason?.(d), onText: (d) => sink.onText?.(d) })
      : await chat(common)
  } catch (e: any) {
    if (e?.kind !== 'budget') throw e
    sink?.onReset?.()
    sink?.onText?.('> ⚠️ 刚才的思考太长，把输出预算花光了，已自动加大预算重答。\n\n')
    const rescue = { ...common, task: 'handwrite_coach_rescue', maxTokens: 6400, timeoutMs: 300000 }
    first = sink
      ? await chatStream(rescue, { onReason: (d) => sink.onReason?.(d), onText: (d) => sink.onText?.(d) })
      : await chat(rescue)
  }
  let raw = String(first.text ?? '')
  let reasoning = String(first.reasoning ?? '')
  let guard: 'leak' | null = null
  let model = first.model
  let ms = first.ms
  let tokens = first.outTokens
  let inTokens = first.inTokens
  let cachedTokens = first.cachedTokens ?? 0
  // 预算被截断（length）：思考或正文可能说到一半。补救重答成功则按重答版算
  let truncated = first.finishReason === 'length'
  // 哪一版是兜底端点给的，就按那一版提示用户（重试那版通常也是同一个兜底端点）
  let fallbackFrom = first.fallbackFrom
  let fallbackNote = first.fallbackNote
  let endpointId = first.endpointId

  if (leaksImplementation(raw, entries)) {
    // 第一版半成品已经流到界面上了：先清掉再重问，不然两版文字会叠在一起
    sink?.onReset?.()
    const retryCommon = {
      task: 'handwrite_coach_retry', role: 'strong' as const, endpointId: input.endpointId, refType: 'handwrite', refId: input.profile.id,
      fallback: true,
      system: `${system}\n\n【上一版你违规了】上一版回复里贴了 ${entries.join('/')} 的实现，被系统拦下。这一版只许给场景、定位、知识点，一个字都不要写实现。`,
      user, temperature: 0.3, think: showThink, ...budget
    }
    let retry: Awaited<ReturnType<typeof chatStream>>
    try {
      retry = sink
        ? await chatStream(retryCommon, { onReason: (d) => sink.onReason?.(d), onText: (d) => sink.onText?.(d) })
        : await chat(retryCommon)
    } catch (e: any) {
      if (e?.kind !== 'budget') throw e
      sink?.onReset?.()
      sink?.onText?.('> ⚠️ 刚才的思考太长，把输出预算花光了，已自动加大预算重答。\n\n')
      const rescue = { ...retryCommon, task: 'handwrite_coach_rescue', maxTokens: 6400, timeoutMs: 300000 }
      retry = sink
        ? await chatStream(rescue, { onReason: (d) => sink.onReason?.(d), onText: (d) => sink.onText?.(d) })
        : await chat(rescue)
    }
    raw = String(retry.text ?? '')
    reasoning = String(retry.reasoning ?? '') || reasoning
    model = retry.model
    ms += retry.ms
    tokens += retry.outTokens
    inTokens = retry.inTokens
    cachedTokens = retry.cachedTokens ?? 0
    truncated = retry.finishReason === 'length'
    if (retry.fallbackFrom) { fallbackFrom = retry.fallbackFrom; fallbackNote = retry.fallbackNote }
    // 重试版实际走的端点才是这一轮真正的答案来源
    if (retry.endpointId) endpointId = retry.endpointId
    if (leaksImplementation(raw, entries)) {
      raw = scrubLeak(raw, entries)
      guard = 'leak'
    }
  }

  const split = splitScenario(raw, entries)
  const scenario = split.scenario && usableScenario(split.scenario, entries) ? split.scenario : null

  return {
    text: split.text || (scenario ? '' : '（模型这次没说出有效内容，换个说法再问一次）'),
    reasoning: reasoning.trim(),
    scenario,
    guard,
    model,
    ms,
    endpointId,
    fallbackFrom,
    fallbackNote,
    tokens,
    inTokens,
    cachedTokens,
    truncated
  }
}

export { NoEndpoint }