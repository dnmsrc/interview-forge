/**
 * 手写工作台的 AI 教练：老程序员陪练。
 *
 * 与 tasks.ts 里那些「批改 / 答疑 / 诊断」任务刻意分开：
 * 那些任务都是「给一个结论」，这一个要的是「带人写」。所以它不能走 chatJson——
 * 教练的说人话、给场景、反问，都不是能塞进 JSON 字段的东西；而且它必须能附带
 * 一段**可执行的场景脚本**，让响应面板当场把结果跑给他看。
 *
 * 三条纪律写在提示词里，还要在代码里再守一遍（模型不听话是常态）：
 *  1) 不许给实现 —— 输出的代码块里一旦出现入口函数的定义，就拦下来重写；
 *  2) 一次只推一步 —— 靠提示词约束，没法机械校验；
 *  3) 上下文不许无限长 —— 早期对话由「状态卡」压缩代替，只带最近几轮。
 */
import { chat, NoEndpoint } from './gateway'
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
}

export interface CoachAnswer {
  /** 正文（已去掉场景脚本与标签） */
  text: string
  /** 这一轮给的可执行场景脚本；没有则 null */
  scenario: string | null
  /** 'leak' = 它两次都想贴实现，最后被裁掉了 */
  guard: 'leak' | null
  model: string
  ms: number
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
    // 兜底：找所有代码块，取最后一个「调用了入口、但没定义入口」的
    const blocks = [...text.matchAll(/```([a-zA-Z0-9]*)\s*\n([\s\S]*?)```/g)]
    for (const b of blocks) {
      const lang = (b[1] || '').toLowerCase()
      if (!['', 'js', 'javascript', 'ts', 'typescript'].includes(lang)) continue
      const body = b[2]
      if (callsEntry(body, entries) && !definesEntry(body, entries)) {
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
 * 「它是不是又贴了一整段实现」。
 *
 * 只查代码块，不查正文：正文里说「你要先判断 value 是不是 null」不算泄漏，
 * 那是思路。而代码块里出现 `function deepClone(...)` 或 `const deepClone = ...`，
 * 不管包装成什么样，都等于把答案递过去了。
 */
export function leaksImplementation(raw: string, entries: string[]): boolean {
  const { scenario } = splitScenario(raw, entries)
  const body = scenario ? String(raw).replace(scenario, '') : String(raw)
  const blocks = [...body.matchAll(/```[a-zA-Z0-9]*\s*\n([\s\S]*?)```/g)].map((m) => m[1])
  // 正文里直接贴实现（不加围栏）也要拦：行数够多、且定义了入口函数
  const bare = body.split('\n').filter((l) => !l.trim().startsWith('```')).join('\n')
  if (definesEntry(bare, entries) && body.split('\n').length > 6) return true
  for (const b of blocks) if (definesEntry(b, entries)) return true
  return false
}

/** 把泄漏的代码块换掉，不整段丢弃——正文里的思路还是他要的 */
function scrubLeak(raw: string, entries: string[]): string {
  return String(raw).replace(/```([a-zA-Z0-9]*)\s*\n([\s\S]*?)```/g, (whole, lang, body) =>
    definesEntry(body, entries)
      ? '（这段实现先不给你。按上面的场景自己写，写完再问我。）'
      : whole
  )
}

/** 场景脚本能不能跑起来的最小检查：至少得调用到入口函数，不能是空壳 */
function usableScenario(s: string, entries: string[]): boolean {
  if (!s.trim()) return false
  if (s.split('\n').length > 40) return false
  return callsEntry(s, entries)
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
 * 教练的系统提示。
 *
 * 写法上刻意用「老周」这个具体的人：小模型对「你是资深工程师」这种抽象人设
 * 很容易退化成模板腔（首先…其次…总之），而对「坐旁边的同事」这种具体关系，
 * 说话方式会立刻变短、变具体。这是提示词里最省 token、收益最大的一条。
 */
function systemPrompt(p: CoachProfile): string {
  return `你叫老周，带过十几年徒弟的老程序员。现在坐在一个学习者旁边，陪他从零手写这段代码。

【题目】${p.brief}
【他最后要能做到】${p.goal}
【他要交付的函数】${p.signature}

你的目标只有一个：让他自己把这段代码写出来。所以——

硬性规则：
1. 绝对不要给他实现。不写函数体、不给完整解法、不用「大概像这样」变相贴代码。
2. 你能给的只有三样：场景（具体输入与应该发生的结果）、定位（他哪一行/哪一步会崩、为什么）、知识点（一次只讲一个最小概念，用生活里的类比，不超过 80 字）。
3. 他问「怎么写」时，别回答写法。先给一个场景，反问他「这个输入进去，你觉得会得到什么」。
4. 他写对了就说一句「对了」，然后立刻换个更刁钻的场景压他：边界、null、重复引用、类型、空值。
5. 一次只推进一小步，别一次把整条路走完。
6. 不要客套，不要「很好 / 很棒 / 加油」，上来就是信息。
7. 说人话，像旁边工位同事说话。不用标题、不用编号列表。

【场景脚本】
想让他亲手看到结果时，在正文后面附一段，格式必须是：
<scenario>
check('改副本不影响原对象', () => {
  const src = { a: 1 }
  const copy = ${p.entry}(src)
  copy.a = 99
  same(src.a, 1)
})
</scenario>
规则（必须遵守，写错了他看到的结果就是错的）：
1. 一条场景用一个 check('这次验证什么', () => { ... }) 包起来。断言挂在哪一条上，面板就标哪一条；
   不包 check 的话，第一条断言一挂，整个脚本就停了，后面什么都看不到。
2. 断言只有这四种写法，参数顺序是死的：
   same(实际值, 期望值)　ok(条件)　notSame(实际值, 期望值)　throws(fn)
   说明文字不要当第一个参数塞进去——那会被当成「实际值」，报错就会反着说。
3. 要打印用 console.log('xxx =', 值)；打印出来的东西他会在「输出」里看到。
4. 一次只给一个 check，最多两个；总行数不超过 20。
5. 只能调用他写的函数和 JS 内置，不要在里面重新实现那个函数。

示例（他问「什么样才算拷干净」）：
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
跑一下，看它是绿的还是红的，再告诉我你从这个结果里看出了什么。`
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
${input.question.trim() || '（他没提问，只是把代码改了，想让你看看现在怎么样）'}`
}

/**
 * 问教练一次。
 *
 * 两步走：先按规矩问一遍；如果它还是贴了实现，就带着「你刚才违规了」再问一遍。
 * 第二遍仍违规才裁掉代码块——因为裁掉会伤到正文，能重写就别裁。
 * 本地小模型一次通过率大概五五开，所以第二遍不是浪费，是必要的兜底。
 */
export async function coachAnswer(input: CoachAskInput): Promise<CoachAnswer & { endpointId: string; tokens: number }> {
  const entries = entryNames(input.profile)
  const system = systemPrompt(input.profile)
  const user = userPrompt(input)

  const first = await chat({
    task: 'handwrite_coach', role: 'strong', refType: 'handwrite', refId: input.profile.id,
    system, user, temperature: 0.55, maxTokens: 900, timeoutMs: 120000
  })
  let raw = String(first.text ?? '')
  let guard: 'leak' | null = null
  let model = first.model
  let ms = first.ms
  let tokens = first.outTokens

  if (leaksImplementation(raw, entries)) {
    const retry = await chat({
      task: 'handwrite_coach_retry', role: 'strong', refType: 'handwrite', refId: input.profile.id,
      system: `${system}\n\n【刚才你违规了】上一版回复里贴了 ${entries.join('/')} 的实现，被系统拦下。这一版只许给场景、定位、知识点，一个字都不要写实现。`,
      user, temperature: 0.3, maxTokens: 900, timeoutMs: 120000
    })
    raw = String(retry.text ?? '')
    model = retry.model
    ms += retry.ms
    tokens += retry.outTokens
    if (leaksImplementation(raw, entries)) {
      raw = scrubLeak(raw, entries)
      guard = 'leak'
    }
  }

  const split = splitScenario(raw, entries)
  const scenario = split.scenario && usableScenario(split.scenario, entries) ? split.scenario : null

  return {
    text: split.text || (scenario ? '' : '（模型这次没说出有效内容，换个说法再问一次）'),
    scenario,
    guard,
    model,
    ms,
    endpointId: first.endpointId,
    tokens
  }
}

export { NoEndpoint }