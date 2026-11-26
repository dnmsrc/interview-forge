import type { ExamSpec, GradeResult, TeachingResult, ProbeTurn, QaResult, EndpointConfig, AppSettings, DailyPlan, DashboardSummary, GraphNode, NodeDetail, QuestionRow, VariantLite, TutorStatus, TutorCatalog, InferMode } from './types'
import type { RelationType } from './relations'

/* ---------- 知识体系（knowledge / knowledge_fts）DTO：与 services/knowledge.ts 的返回结构一一对应 ---------- */

/** AI 通俗解析的结果判别联合：没配端点时走 err 分支，前端给引导而不是抛错 */
/** 摸底会话内一道已作答题的还原快照（placement.turns 返回元素，形状对齐前端 PlacementSnap） */
export interface PlacementTurnSnap {
  item: QuestionRow
  answer: unknown
  scale4: number
  pct: number
  verdict: string
  gapType: string | null
  /** 「这题我是蒙的」标记只活在当次前端会话、不持久化，历史还原恒为 false */
  guessed: boolean
}

/** R23「我不会」自由描述的缺口分类结果：gapType 三类之一，source 标明判定来源（便于排查误判） */
export interface GapInterpret {
  gapType: 'concept' | 'code' | 'skip'
  source: 'rule' | 'ai' | 'fallback'
  note: string
}
export type ExplainStyle = 'easier' | 'example' | 'short' | 'from-prereq'
export interface ExplainOk {
  id: number; answer_md: string; model: string; tokens: number; ms: number
  created_at: string; cached: boolean; style: ExplainStyle
}
export interface ExplainErr { error: 'no-endpoint'; message: string }
export type ExplainRunResult = ExplainOk | ExplainErr

/** R22 受限多轮辅导：一轮对话的消息（角色 + Markdown 文本） */
export interface TutorTurn { role: 'user' | 'assistant'; content: string }
/** 私教建议回补的前置考点（id 已在服务侧与真实前置求交，前端可直接渲染跳转） */
export interface TutorPrereq { id: string; title: string; lit: boolean; summary: string | null }
export interface TutorChatOk {
  answer_md: string; model: string; tokens: number; ms: number
  offTopic: boolean; suggestPrereq: TutorPrereq | null
}
export type TutorChatResult = TutorChatOk | ExplainErr

/** frontmatter.sources 落库后的来源行；trust 是来源可信度（0-1），snippet 是抓取到的原文片段 */
export interface KnowledgeSourceRow {
  url: string
  title: string | null
  kind: string | null          // official | source | doc | blog …
  fetched_at: string | null
  trust: number
  snippet: string | null
}
/** 一个考点的知识正文。missing=true 表示该节点还没有正文文件（不是出错） */
export interface KnowledgeEntry {
  nodeId: string
  title: string
  summary: string              // 「一句话本质」小节首段
  bodyMd: string               // 去掉 frontmatter 的正文，交给 markdown 渲染器
  sources: KnowledgeSourceRow[]
  confidence: string           // high | medium | low | unknown
  reviewed: boolean            // frontmatter.reviewed
  wordCount: number
  qualityFlags: string[]       // 质量闸门未通过的条目（空数组 = 合格）
  updatedAt: string | null     // frontmatter.updated
  indexedAt: string | null     // 入库时间
  missing: boolean
}
/** 检索命中：score 越大越相关（已对 bm25 取反）；fragment 里命中词用 <mark> 包裹 */
export interface KnowledgeSearchHit {
  nodeId: string
  title: string
  summary: string
  confidence: string
  score: number
  masteryLevel: number         // 该考点当前掌握度（0-5），用于「弱项优先」排序
  lit: number                  // node_mastery.lit：点过灯的数量
  stale: number                // 过期标记数
  fragment: string
  matchedTerms: string[]
}
/** 索引健康度面板用的一次性快照 */
export interface KnowledgeStatus {
  total: number                // 已入库正文数
  nodesTotal: number           // 图谱节点总数
  covered: number              // 挂了题且已有正文的考点数
  missingBody: number          // level4 考点里还缺正文的数量（铺量进度）
  byConfidence: Record<string, number>
  flagged: number              // 带 quality_flags 的正文数
  problems: number             // 同 flagged，语义别名，面板直接显示
  lastIndexedAt: string | null
  contentDir: string
  filesScanned: number         // 本次扫描到的 md 文件数
}
/** syncFromFiles 的结果 */
export interface KnowledgeSyncStats {
  added: number
  updated: number
  removed: number
  skipped: number
  problems: KnowledgeProblem[]
}
export interface KnowledgeProblem {
  file: string                 // 相对 content/knowledge 的路径
  nodeId: string
  reason: string               // quality-gate | duplicate-node-id | read-error | write-error | probe-miss:*
  detail: string[]
}
/** AI 生成讲义的单节点结果（管道状态语义与 scripts/kb-draft-core.mjs 一致） */
export interface DraftOutcome {
  node: string
  status: 'written' | 'stale' | 'dry' | 'skip-exists' | 'no-official' | 'fetch-thin' | 'sources-only' | 'no-endpoint' | 'missing-node' | 'error'
  path?: string
  flags?: string[]             // stale 时未过质量闸门的原因清单
  error?: string
  words?: number
  repaired?: string[]          // 自动补写过的内容（tail-sections / ai-complete:xxx）
}

/**
 * 手写代码卡片上的标签。只有两个维度，且都是受控枚举，直接对齐知识图谱。
 *
 * stack 用知识图谱节点的 stack 字面量（vue / js / mysql …），回答「这是哪个技术的题」；
 * topic 用节点的 topic 字面量（reactivity / scheduler …），回答「考这个技术的哪个主题」。
 *
 * 为什么不允许作者自由写标签：这套标签是要拿来做筛选的。一旦允许随手写
 * 「Proxy 拦截与懒代理」这种句子，就既筛选不了、也没人看得懂。
 * 只接受枚举，新增标签 = 在设计表里登记一行，不是每道题现编一个词。
 */
export interface HandWriteTag {
  /** 受控枚举值，与知识图谱节点上 stack / topic 字段同一个字面量 */
  id: string
  /** 人话标签：Vue / JavaScript / 响应式 / 调度 */
  label: string
  /** 维度。stack 是「哪个技术」，topic 是「考哪个主题」，决定卡片上的颜色 */
  kind: 'stack' | 'topic'
}

/**
 * 手写代码（content/handwrite/*.json 的运行时视图）。
 *
 * 和项目闯关刻意分开：项目是「搭一个能跑的东西」，手写题是「一段代码从空白写到能讲清」，
 * 所以卡片上要的不是关卡清单，而是「这道题一共几关、我到第几关了」。
 * 目前只有第一道题，关卡层还没落地（doneCount 恒为 0）。
 */
export interface HandWriteCard {
  id: string
  /** 大类 fe/be/cs/ai/eng，与知识图谱 domain 同一套；筛选页按它分栏 */
  domain: string
  title: string
  /** 这道题的实现出自哪个系统，如「Vue 3 响应式系统」。卡片上以「出自 …」打头 */
  source: string
  /** 一句话说清要手写什么。不写步骤流水账——步骤是关卡的事 */
  tagline: string
  /** 难度 1-5，对应前端的 DIFF_LABEL */
  difficulty: number
  levelCount: number
  doneCount: number
  tags: HandWriteTag[]
  started: boolean; finished: boolean
  /**
   * 在这道题上累计花的时间（毫秒）。手写题不再分关卡，界面量的是「我在这上面坐了多久」，
   * 由工作台进出时累加上报，不是拿做题开始/结束两次时间戳相减。
   */
  elapsedMs: number
  /** 第一次把一段场景跑全绿的时间；null = 还没写成过。卡片据此显示「写成了 · 用时 12 分钟」 */
  passedAt: string | null
}

/**
 * 一道手写题里的一关。
 *
 * 字段刻意和 HandWriteCard 对齐：卡片上有的三样东西——「写什么」「挂到图谱哪一节」「到哪了」，
 * 关卡上也必须有。level 不是只有标题的目录项，否则地图上九个点全是空壳。
 */
/** 关卡挂到的知识图谱节点：地图上点一下就能跳到图谱里那一节，标签才算真的有用 */
export interface HandWriteNodeRef {
  /** 图谱节点 id（如 fe.vue.reactivity.proxify）；图鉴里能直接定位到它 */
  id: string
  /** 节点标题，长，放在情报面板里；地图上不放，免得九张站牌糊成一片 */
  title: string
}

export interface HandWriteLevel {
  id: string
  title: string
  /**
   * 两个字的动作名（拦截 / 记账 / 唤醒 …）。
   *
   * 九关合起来是一条链路，每一关只负责链路上一个动作——地图的站牌和关卡页的
   * 轨道都用这个词定位「我现在站在链路的哪一段」。它不是分类标签：标签可以随便贴，
   * 动作名必须能对上这一关真正写的那件事，所以内容里逐关手写，不自动截标题。
   */
  short: string
  /** 这关要写什么、在整条链路里起什么作用 */
  summary: string
  /** 这关对着图谱里的哪几节课。可以是 0 个（还没接上图谱），也可以几关共用一个节点——那是事实 */
  nodes: HandWriteNodeRef[]
  /** 这关要动手做的几步。steps.length 就是「这关几步」 */
  steps: string[]
  /** 在整道题里的序号，从 1 开始；地图用它标注路径顺序 */
  index: number
  /** 这一关是否已经写完。判题跑在项目闯关里（详情里的 projectId），完成状态由那边给 */
  done: boolean
  /** 这关一共几步。接了项目闯关时取那边的校验阶段数，否则取内容里的 steps 条数 */
  stepCount: number
  /** 已通过几步（项目那边通过过的阶段数）。没跑过测试就是 0 */
  doneSteps: number
  /** 前置关是否都过了。项目那边的同一套判定，确保「能不能进」只有一个说法 */
  unlocked: boolean
}

/** 手写题详情页：整题信息 + 关卡清单。地图用 levels 铺路径 */
export interface HandWriteDetail extends HandWriteCard {
  levels: HandWriteLevel[]
  /**
   * 这道题的关卡实际跑在哪个项目闯关里（content/projects 的 id）。
   * 有它，点「进入这一关」就是进那个项目的同一关，判题、阶段进度、草稿全部共用一份；
   * 没有它（内容里没写 project），这题只有一张地图，进不了关——不假装能进。
   */
  projectId: string | null
}

/**
 * 手写工作台：这道题固定的「要交付什么」。
 *
 * 从「关卡验收」改成「老程序员陪练」之后，页面里唯一不变的锚点就是这几行：
 * 他写的东西叫什么、调用方会怎么调它。没有它，AI 给的场景脚本和用户的函数对不上名，
 * 响应面板里全是 "xxx is not defined"——那不是教学，是噪音。
 *
 * 起点代码（start）刻意只留一个空壳加一行注释：给空壳是为了让「调用方」找得到函数，
 * 不是给答案。任何带实现的分支都必须出现在 AI 的正文里（而 AI 被禁止贴实现）。
 */
export interface CoachProfile {
  /** 手写题 id（content/handwrite/*.json 的 id） */
  id: string
  title: string
  domain: string
  /** 你要交付的入口函数名，如 deepClone。AI 给的场景脚本按这个名字调用 */
  entry: string
  /** 完整签名，如 deepClone(value, memo?) */
  signature: string
  /** 一句话任务。只说「要达成什么效果」，不说步骤 */
  brief: string
  /**
   * 写完的标准：要覆盖到哪些能力（不是步骤清单）。
   * 只给 AI 看：它据此判断「这个实现够了没有」，也给它的场景挑靶子。
   * 界面不显示——显示出来就变成检查点了，而这一版刻意没有检查点。
   */
  goal: string
  /** 进页面时编辑器里的初始内容（空壳） */
  start: string
  /**
   * 这道题所有关卡对着的图谱节点（各关 nodes 的并集，已去重）。
   * 工作台在题目描述下面把它们列出来，点一下直接进图谱那一节：
   * 题面里的词不认识时，正确的动作是去看考点，而不是坐在这里猜。
   */
  nodes: HandWriteNodeRef[]
  /**
   * 这道题要求的运行环境（内容里声明的，不靠探测）：
   * - 'node'：只收纯 JS。DOM 相关的全局（DOMParser / document …）出现在答案里就是错；
   * - 'browser'：直接放进真实 Chromium 跑；
   * - 省略：纯 JS 先跑，命中缺 DOM 再自动切浏览器（旧行为）。
   */
  runtime?: 'node' | 'browser'
  tags: HandWriteTag[]
}

/** 一次场景运行的结果。形状与项目闯关的 testCase 同源，复用同一套断言引擎（shared/project-core.mjs） */
export interface CoachRun {
  /** 这次跑的场景脚本原文（AI 生成的那段） */
  driver: string
  cases: { name: string; ok: boolean; message?: string; line?: number }[]
  logs: { level: string; text: string }[]
  /** 代码整体没跑起来时的那一个异常；diag 是中文诊断，翻不出来时为 null */
  error: { name?: string; message: string; stack: string; line?: number; diag?: CodeDiag | null } | null
  ms: number
  /**
   * true = 这次没有运行脚本，只执行了你的代码顶层。
   * 界面据此说明「没有断言，想验证就自己写一段或让 bot 出场景」，而不是当失败处理。
   */
  bare?: boolean
  /**
   * 这次跑在哪个环境里：
   * - vm（默认）：纯 JS 沙箱，快、有硬超时，但没有 DOM；
   * - browser：代码用到 document/window 这类浏览器全局时，自动切到真实 Chromium 隐藏窗口重跑。
   *
   * 两条通道的执行语义一致（同一个 check/same/ok、同一套行号映射），界面只需要在
   * browser 时说明一句「已切到真实浏览器」，别让人以为结果凭空变了。
   */
  env?: 'vm' | 'browser'
  /** 切换环境的原因，给界面直接显示（例如「这段用到 document」） */
  envNote?: string
}

/**
 * 自适应运行的结果：在普通运行之上多带两个「这次跑之前发生过什么」的说明。
 * 只对这次调用有效，不落库——对话记录里不留「系统自动重出过」的痕迹。
 */
export interface CoachRunAdaptive extends CoachRun {
  /** true = 旧场景跟当前代码对不上，服务端让 bot 重出了一段并按新场景跑 */
  adapted?: boolean
  /** 给界面看的一句人话：重出的原因，或自动重出没成功时的下一步建议 */
  adaptNote?: string
}

/** 一条对话。coach 消息可以带场景脚本与它那次运行的结果快照 */
export interface CoachMsg {
  id: number
  role: 'user' | 'coach'
  text: string
  /** 这一轮教练给的场景脚本；没有则为 null（只讲道理也可以） */
  scenario: string | null
  /** 模型这一轮的思考过程（设置里开了「显示思考」才有）；只展示，不回灌上下文 */
  reasoning: string | null
  /** 思考过程的中文翻译（reasoning 常是英文；翻译由 fast 端点异步完成，没翻成就是 null） */
  reasoningZh?: string | null
  /** 该场景跑出来的结果。存快照不重跑：重跑会把「当时的红」变成「现在的绿」 */
  run: CoachRun | null
  at: string
}

/** archify 交互图形的渲染结果。html 是自包含网页原文，file 是磁盘路径（可能为空） */
export interface ArchifyResult {
  ok: boolean
  type: 'workflow' | 'sequence'
  /** 渲染出的自包含 HTML 原文（iframe srcdoc 内嵌用）；失败时为空 */
  html?: string
  /** 产出的磁盘文件绝对路径；「新窗口打开」用 */
  file?: string
  /** 一句话结果说明（自动修复过/校验失败原因） */
  note?: string
}

/**
 * 进展状态卡。它是对早期对话的压缩替身：
 * 上下文只带「状态卡 + 最近几轮」，对话再长，喂给模型的长度也基本不变。
 * 由服务端机械维护（不花一次模型调用），所以不会因为模型跑偏而失真。
 */
export interface CoachState {
  /** 已经给过的场景（一句话，按时间顺序） */
  tried: string[]
  /** 已经指出过的问题 */
  found: string[]
  /** 下一步该干嘛（一句话） */
  next: string
}

/** 打开工作台时一次性拿到的全部状态：代码、上一条场景、对话、状态卡 */
export interface CoachSession {
  profile: CoachProfile
  code: string
  driver: string
  msgs: CoachMsg[]
  state: CoachState
  /** 上次运行快照，重进页面时响应面板不空 */
  lastRun: CoachRun | null
  /** 这道题指定的模型端点；null = 跟随设置里的路由 */
  endpointId: string | null
  /** 这道题累计写了多久（毫秒）。由渲染层按活跃时间增量累加，服务端只负责存 */
  elapsedMs: number
  /** 第一次跑出全绿的时间（YYYY-MM-DD HH:mm:ss）；null = 还没全绿过 */
  passedAt: string | null
}

/**
 * 教练流式输出事件（主进程 → 渲染层，ipcRenderer 事件通道）。
 * turnId 是渲染层发起这次提问时自造的 token，用来把 delta 认领到正确的占位消息上。
 */
export interface CoachDeltaEvent {
  turnId: number
  handwriteId: string
  kind: 'reason' | 'text' | 'reset' | 'final' | 'reason-zh' | 'note'
  /** reason/text：增量片段；final：完整正文；reason-zh：完整译文；note：系统说明（渲染成引用块） */
  delta?: string
  /** final 时的整条消息（正文/场景/思考都已经是最终值） */
  msg?: CoachMsg
}

/** 问一次教练的结果。msg 是教练这条（含场景与自动运行结果） */
export interface CoachAskResult {
  msg: CoachMsg
  /** 用户这条消息在库里的真 id：渲染层先用自造负 id 占位，落库后替换（删除要用真 id） */
  userMsgId?: number
  run: CoachRun | null
  state: CoachState
  model: string
  ms: number
  /** 这一轮的输入 token（提示词 + 上下文的量级，来自 usage 或字符估算） */
  inTokens?: number
  /** 这一轮思考 + 正文花了多少输出 token */
  outTokens?: number
  /** 命中提示词缓存的 token 数（端点上报才有；没有就是 0/未知） */
  cachedTokens?: number
  /** 这一条实际是哪个端点回的 */
  endpointId?: string
  /** 有值说明这是降级来的：原本该走的端点没连上 */
  fallbackFrom?: string
  /** 给界面看的一句人话（「本地 qwen 没连上，这条是内置 4B 回的」） */
  fallbackNote?: string
  /** true = 思考或正文被输出预算截断（话可能说了一半），界面提示 */
  truncated?: boolean
}

/**
 * 单步调试（会话式）。
 *
 * 2026-12 按用户定位重做：点「调试」= 停在他的代码第一行，之后每点一次「下一步」
 * 才真正执行一行——和浏览器调试器一个手感。执行发生在主进程开的一个隐藏窗口里
 * （接 V8 调试器，会话保活），用户代码不进应用自己的渲染进程，界面每次拿当前
 * 快照（停在哪一行、栈顶变量是什么）。
 */
export interface DebugVar {
  name: string
  /** 值的类型：string / number / object / function … */
  type: string
  /** 给人看的短文本；对象会序列化成 JSON 预览 */
  value: string
}

/** 当前停的一帧：这份代码的第几行、栈顶变量是什么 */
export interface DebugPos {
  file: 'user' | 'driver'
  /** 1 基行号，按 file 解释 */
  line: number
  /** 停在哪个函数里（顶层叫 顶层代码 / 场景脚本） */
  fn: string
  /** 这一步栈顶的局部变量快照 */
  vars: DebugVar[]
}

/** 单步调试会话的一次快照。start / step / skip 都返回它，界面不做任何推断 */
export interface DebugSession {
  ok: boolean
  /** 当前停在哪儿；null = 没有停住的一帧（已结束，或起调试失败） */
  pos: DebugPos | null
  /** true = 执行已经结束（正常跑完 / 抛错 / 跳完），没有下一步了 */
  done: boolean
  /** 到目前为止的 console 输出（全量，最多 200 条） */
  logs: { level: string; text: string }[]
  /** 抛出的异常；没抛就是 null */
  error: { message: string; file: 'user' | 'driver' | null; line: number | null } | null
  /** 给用户的一句话说明（起不来 / 停住 / 异常时有用） */
  note: string
}

/**
 * 悬停取值：调试停在一帧上时，对鼠标下的表达式求值（evaluateOnCallFrame）。
 * throwOnSideEffect 挡住写操作——悬停只是「看」，不能改程序的状态。
 */
export interface DebugInspect {
  ok: boolean
  /** 求值成功的短文本预览（对象走 JSON，函数只给名字） */
  value: string
  /** 求值失败的一句话原因；成功时为空串 */
  note: string
}

/** 项目闯关（content/projects/*.json 的运行时视图）。关卡代码与测试都在主进程，前端只拿结果。 */
export interface ProjectCard {
  id: string
  /** 领域分类 fe/be/cs/ai/eng：列表按它分栏；内容没填时为空串，前端归入「其它」。 */
  domain: string
  title: string; emoji: string; tagline: string; stack: string[]
  levelCount: number; doneCount: number
  /** 这个项目在知识图谱里收编了多少个知识点（关卡 nodes 去重）。列表上给「覆盖」一个数。 */
  nodeCount: number
  nextLevelId: string | null   // 下一个该做的关卡；全部完成时为 null
  started: boolean; finished: boolean
}

/** 覆盖统计桶：按领域 / 技术栈各切一刀 */
export interface CoverageBucket {
  key: string; total: number; covered: number; ratio: number
}

/** 项目闯关 → 知识图谱的覆盖总览（口径见 src/shared/project-coverage.mjs） */
export interface ProjectCoverage {
  /** 计入覆盖的目标知识点数（图谱 L3 + L4） */
  totalTargets: number
  covered: number
  missing: number
  ratio: number
  byDomain: CoverageBucket[]
  byStack: CoverageBucket[]
  /** 未收编的知识点；前端按 stack 分组展示 */
  gaps: { id: string; title: string; stack: string; topic: string; mustMaster: boolean }[]
  /** 还没在 nodes 里声明知识点的关卡数 */
  unmappedLevels: number
}
export interface ProjectConcept { title: string; md: string }
/** 前置知识：动手前必须先看懂的概念。不读完就写不出来，所以放在任务之前、默认展开。 */
export interface ProjectPrereq { title: string; md: string }
/** 你要交付的函数契约：签名、参数含义、返回值、调用示例。只写函数名等于没说。 */
export interface ProjectApiSpec {
  name: string; sig: string; args: string; returns: string; example: string
}
/** 分步做法：每步对应骨架里的一个 TODO，todo 字段就是那个编号（如 "TODO 1"） */
export interface ProjectStep { todo: string; title: string; how: string; code?: string }
/**
 * 思维链：我做这个功能时真实想过的那几句话。
 * 不是「知识点」，是「决策过程」——为什么先做这一步、为什么不用另一种写法、踩过什么坑。
 * 用户明确要的是这个：学我的思考方式，而不是背 API。
 */
export interface ProjectThinking { title: string; md: string }
/** 单词卡：本关会碰到的陌生 API（Proxy / Reflect / WeakMap…），讲到能用为止 */
export interface ProjectVocab { term: string; md: string }
/**
 * 进关第一屏：先让人撞见「没有响应式」的麻烦，再给工具。
 *
 * 手写关卡原本一进去就是编辑器 + 第 1 步，等于「直接开写 Proxy」。
 * 但人并不知道自己为什么要写它——那个坏掉的页面从没出现在他眼前，
 * 于是「拦截」只是为了通过测试，不是为了解决他见过的麻烦。
 *
 * 这一屏只干三件事，顺序不能换：
 *   1) 摆一个坏掉的场景（数据改了，视图没变，两边就摆在同一个屏上）；
 *   2) 先问他「你会怎么修」，答案不立刻给；
 *   3) 把最朴素的办法一层层逼死，最后逼到「需要一层替身」——Proxy 是被问题选中的。
 */
export interface ProjectPrelude {
  /** 一屏只回答一个问题。这句话就是这一屏的标题 */
  question: string
  /** 坏掉的场景：一段代码 + 它跑出来的现象（数据和视图对不上） */
  scene: {
    /**
     * 右侧对照区的抬头。默认「同一时刻，两个地方」—— 那是响应式那九关的说法
     * （数据在变量里、页面在视图里）。换成「两种写法」「两层」的关卡得自己说清楚，
     * 不然抬头和下面两行对不上。
     */
    title?: string
    code: string
    /** 右侧「页面」上的值：stale=true 标红，tag 写它到底怎么了（默认「没跟上」） */
    view: { label: string; value: string; stale?: boolean; tag?: string }[]
    /** 一句话点破，别写成段落 */
    note?: string
  }
  /** 先问，不急着答。一两条就够，多了变成测验 */
  ask: string[]
  /**
   * 折叠标题：「这条路怎么一步步逼到 ___」。
   * 每关的落点不一样（第 1 关是 Proxy，第 6 关是清旧账），写死一句就会在别的关上说错话；
   * 内容侧不填时用一个中性说法，不假装通用。
   */
  route?: string
  /** 一层层逼近：每条是「一个办法」+「它死在哪」。最后一条才通向本关的做法 */
  approach: { idea: string; flaw: string }[]
  /** 落点：所以这一关从哪开始 */
  landing: string
}
/**
 * 一个可独立跑测试的阶段。整关由若干阶段递进组成：
 * 每写完一步就能跑一次，绿了再进下一步；不是等到最后才知道对错。
 */
export interface ProjectStage {
  n: number
  title: string
  /** 一句话：这一步要回答的问题。摆在标题下面，不用点开抽屉就知道现在在解决什么 */
  aim?: string
  /** 这一步我怎么想（为什么要现在做它） */
  think: string
  /** 步骤提示：说清要做什么，不给完整代码 */
  hint: string
  vocab: ProjectVocab[]
  /** 这一步完成后的完整代码；只有这一步已经通过时才有（避免直接抄） */
  code: string | null
  /** 这一步有几个检查点（只给个数，测试源码留在主进程） */
  caseCount: number
  /**
   * 这一步的验收条件：每个检查点的一句名字，如「对象是副本：改副本不影响原对象」。
   *
   * 只给名字不给断言源码——名字本来就是这一步的规格（输入 → 预期），它让还没动笔的人
   * 知道自己要满足什么；断言那几行是答案的一部分，留在主进程。
   */
  cases: string[]
}
/**
 * 这一关讲透的知识点（详情页与知识抽屉的联结点）。
 *
 * 只带三样：id 给抽屉/图谱用，stackLabel/topicLabel 是「Vue / 响应式」这类大类标签，
 * title 是图谱里的细标题。详情页把大类摆在前面——细标题（「Proxy 拦截与懒代理」）
 * 单独拿出来当标签没人看得懂，但作为点进知识点的入口是准确的。
 */
export interface ProjectNodeRef {
  id: string
  /** 技术栈大类的中文名（Vue / JavaScript …），来自 shared/tag-labels 的受控表 */
  stackLabel: string
  /** 主题大类的中文名（响应式 / 调度 …） */
  topicLabel: string
  /** 知识图谱里的节点标题 */
  title: string
}
export interface ProjectLevelCard {
  id: string; title: string; emoji: string; index: number
  goal: string; why: string; task: string
  prereq: ProjectPrereq[]; api: ProjectApiSpec[]; steps: ProjectStep[]
  hints: string[]; concepts: ProjectConcept[]; xp: number
  /** 思维链（v3 关卡才有；旧的 TODO 填空式关卡为空数组） */
  thinking: ProjectThinking[]
  /** 进关第一屏：先看它怎么坏，再动笔。没有就是老关卡，直接进编辑器 */
  prelude: ProjectPrelude | null
  /**
   * 这一关讲透、并在检查点里验证的知识点 id（知识图谱节点）。
   * 不是标签：覆盖统计与章节分组都靠它；构建时校验 id 必须存在于图谱。
   */
  nodes: string[]
  /** 同 nodes，但每条带上大类标签与中文标题：详情页「前置准备」直接用它，不再查一遍图谱 */
  nodeCards: ProjectNodeRef[]
  /**
   * 关卡所属章节（由 nodes 的首个知识点 topic 推出）：同一 topic 的关卡排在同一个网格里。
   * 没有映射的老关卡为 null，前端归入「主线」。
   */
  chapter: { key: string; title: string } | null
  /** 分阶段（v3 关卡才有）；为空时按 steps/TODO 的老流程走 */
  stages: ProjectStage[]
  /**
   * 已经通过过的阶段编号（服务端持久化，刷新页面不丢）。
   * 只增不减：它记的是「我写出过能通过的代码」；内容改版后阶段结构变了，这里会退回空数组。
   */
  stageDone: number[]
  /** 每步的连续失败次数（服务端算）：到 3 次就允许看这一步的答案 */
  stageFails: Record<string, number>
  /** 看过答案的步骤号：不扣 XP，但关卡卡片上会如实标出来 */
  answerSteps: number[]
  /** 整关的完整体验代码与调用示例；通关后才有 */
  finalCode: string | null
  usage: string | null
  done: boolean; attempts: number; unlocked: boolean
  skeleton: string
  /** 编辑器打开时应该显示的内容：上次的草稿优先，没有就用骨架 */
  draft: string
  /** 参考答案：只有已通关的关卡才有，未通过时是 null（避免 devtools 直接抄） */
  solution: string | null
  caseCount: number
}
export interface ProjectDetail extends ProjectCard {
  intro: string; outcome: string; levels: ProjectLevelCard[]
  /** 这个项目收编的知识点 / 全书目标知识点总数，给页头「覆盖」一个进度 */
  coverage: { covered: number; total: number; ratio: number }
}
/**
 * 用户代码的诊断：由 shared/code-diagnose.mjs 生成，主进程判题时挂在 error 上。
 *
 * 它只回答「代码本身出了什么问题」，不回答「题目要求哪条没满足」——后者是判据的事。
 * 分开的理由：人看到「你写的这不是函数」和「这一条要求还没做到」时，下一步动作完全不同。
 */
export interface CodeDiag {
  /** code = 用户代码的问题；tests = 关卡内容自己写坏了（要让作者修，不是用户改） */
  source: 'code' | 'tests'
  /** syntax = 编译不过；runtime = 能跑但抛错 */
  kind: 'syntax' | 'runtime'
  /** 一句话结论，如「第 2 行第 12 列是中文标点「，」，JS 不认」 */
  title: string
  /** 为什么引擎会这么理解（把 V8 的原话翻成人话） */
  reason?: string
  /** 怎么改：具体到「把 A 换成 B」，不能是「检查语法」这种空话 */
  fix?: string
  /** 用户代码里的行号（1-based） */
  line?: number
  /** 列号（1-based）；只有自己扫描出来的位置才有，V8 的语法错误不带列 */
  col?: number
  /** 场景过时了：他换了写法，场景还在调旧名字——前端据此给「按我的代码重出场景」按钮 */
  adapt?: boolean
  /** 出错那一行的原文，气泡里直接展示，不用人去数行 */
  snippet?: string
}

/**
 * 「语法没错，但写法不是你想的」。
 *
 * 这类问题编译能过、V8 永远不会报，只在判据跑红时作为嫌疑提出来，
 * 所以措辞是「最可能是这里」，不是「这里一定错了」。
 */
export interface CodeTrap {
  kind: string
  /** 用户代码里的行号：能直接标到编辑器那一行 */
  line: number
  title: string
  reason: string
  fix: string
}

export interface ProjectRunCase { name: string; ok: boolean; message: string
  /**
   * 这条检查点失败时，用户代码里的行号（执行内核从 V8 错误栈的 level-code.js:N 取出）。
   *
   * 只有「运行时在这里抛错」才有值；断言失败（期望/实际不符）是从测试文件里抛的，
   * 行号属于测试而不是用户代码，所以这里留空。前端据此把真正出错的那几行标红。
   */
  line?: number
  /**
   * 失败诊断：这条检查点没做到时，最可能少写了什么。
   * 只在「跑红的用例」上由主进程附加（通过的、没跑到的都没有）——
   * 内容里逐条写，避免把「期望/实际」留成用户看不懂的原始值。
   */
  diag?: string
  /**
   * `message` 是运行时错误原文时（用户代码在断言里自己抛了错），它的中文诊断。
   *
   * 和 diag 并存、各说一半：diag 是内容作者的判断（「你可能漏了数组分支」），
   * codeDiag 是引擎事实的翻译（「你在 undefined 上读了属性 b」）。
   * 没有 diag 时它是唯一的线索；有 diag 时它负责把英文原文换成能读的话。
   */
  codeDiag?: { kind: 'syntax' | 'runtime'; title: string; reason?: string; fix?: string }
}
/** 某个阶段的执行结果：前端据此点亮阶段进度条、「这一步已通过」标记 */
export interface ProjectStageRun {
  n: number
  title: string
  ok: boolean
  /** 通过的阶段会把「这一步的完整代码」带回来，供对照自己少想了什么 */
  code: string | null
  cases: ProjectRunCase[]
  /** 前面的步骤没通过，这一步没跑（不是失败，是还没轮到） */
  skipped?: boolean
}
export interface ProjectRunResult {
  passed: boolean
  cases: ProjectRunCase[]
  /** 分阶段结果（v3 关卡才有）；cases 是它们按顺序拍平的合集 */
  stages: ProjectStageRun[]
  /** 推进到的阶段下标：第一个没过的阶段；全过时等于 stages.length */
  stageIndex: number
  /** 跑完之后「累计通过过」的阶段号（含以前的），前端据此点亮进度条，刷新后由 detail 提供同一份 */
  stageDone: number[]
  /** 每步连续失败次数（本次跑完后的账）；键是步骤号的字符串形式 */
  stageFails: Record<string, number>
  /** 看过答案的步骤号（含本次之前看过的） */
  answerSteps: number[]
  /**
   * 这次跑红的那一步是否已经够格看答案。
   * 只是提示：真正取答案要调 project.stepAnswer，服务端会重新校验次数。
   */
  answerReady: boolean
  logs: { level: string; text: string }[]
  /**
   * 代码整体没跑起来时的那一个异常（语法错误、顶层抛错、超时）。
   * diag 是它的中文诊断；为空说明这类错没被规则覆盖，前端只能显示原话。
   */
  error: { name?: string; message: string; stack: string; line?: number; diag?: CodeDiag | null } | null
  /**
   * 「语法没错、但写法不是你想的」的嫌疑，只在判据跑红且代码本身能跑时给出。
   * 和 error 互斥：代码都没跑起来，说写法是噪音。
   */
  traps?: CodeTrap[]
  ms: number
  attempts: number
  /** 本次实际发放的 XP；重做已通关的关卡为 0（不重复给奖） */
  xpAwarded: number
  firstPass: boolean
  nextLevelId: string | null
  projectDone: boolean
  solution: string | null
}

/** 卡关诊断里 AI 指出的「这一行有什么问题」 */
export interface ProjectDiagHint {
  /** 用户代码里的行号（1-based），服务端已校验落在代码范围内 */
  line: number
  text: string
}
/**
 * 同一步连续卡住后，AI 对「我这段代码」的读法。
 * 行号来自真实失败信息（V8 栈 / 服务端重跑判定），不是模型自己数的位置，
 * 所以它可以直接接到编辑器的标红上。
 */
export interface ProjectDiag {
  /** 一句话结论：这次卡住的主因 */
  summary: string
  hints: ProjectDiagHint[]
  model: string
  tokens: number
  ms: number
}
export type ProjectDiagResult = ProjectDiag | ExplainErr

/** preload 据此生成同名桥接方法（必须与主进程 impl 的方法名一一对应） */
export const API_METHODS: Record<string, string[]> = {
  app: ['paths', 'openExternal', 'reveal', 'versions'],
  // 启动自检：库没起来时统一说明原因，并允许在不重开应用的情况下重试
  boot: ['health', 'retryDb'],
  // 整体脱离主窗口：写字台搬进独立的真窗口（可最大化 / 全屏 / 拖到任意显示器）
  win: ['openDetached', 'closeDetached', 'toggleFullscreen', 'detachState'],
  bank: ['stats', 'gaps', 'update', 'versions', 'rollback', 'reload', 'validate'],
  dirty: ['report', 'list', 'triage'],
  graph: ['tree', 'edges', 'node', 'forceUnlock', 'setWeight'],
  practice: ['queue', 'submit', 'teach', 'probe', 'qa', 'genVariant', 'stats', 'history', 'setSetting', 'markGuessed'],
  exam: ['templates', 'start', 'summary', 'questions', 'draft', 'resume', 'submit', 'gradingStatus', 'history', 'abandon', 'remove'],
  placement: ['start', 'next', 'submit', 'resume', 'turns', 'results', 'history', 'gaps', 'interpretGap'],
  mistakes: ['list', 'detail', 'remove', 'clear'],
  daily: ['plan', 'checkin', 'exportWeekly'],
  dashboard: ['summary', 'wrongNotes'],
  knowledge: ['get', 'search', 'status', 'sync', 'saveDraft', 'generate', 'generateBatch'],
  explain: ['run', 'history', 'followups', 'tutor', 'askAbout'],
  ai: ['endpoints', 'saveEndpoints', 'test', 'usage', 'byTask', 'errors', 'tutorStatus', 'tutorStart', 'tutorStop', 'tutorLog', 'tutorSetMode', 'tutorSetModel', 'tutorCatalog'],
  settings: ['all', 'get', 'set'],
  game: ['overview', 'badges', 'events', 'drainEvents', 'bosses', 'chapters', 'reportExplorer'],
  project: ['list', 'detail', 'run', 'saveDraft', 'resetLevel', 'revertLevel', 'stepAnswer', 'diagnose', 'resetAll', 'coverage'],
  handwrite: ['list', 'detail', 'coachOpen', 'coachCode', 'coachRun', 'coachSaveScript', 'coachRunAdaptive', 'coachAsk', 'coachStop', 'coachElapsed', 'coachPassed', 'coachModel', 'coachReset', 'coachDeleteMsg', 'coachClearMsgs', 'coachCompress', 'archifyRender', 'debugStart', 'debugStep', 'debugSkip', 'debugStop', 'debugInspect'],
  progress: ['summary', 'resetAll']
}

/** 渲染进程可调用的全部能力；主进程实现必须 satisfies 这个形状 */
export interface ForgeApi {
  boot: {
    /** 库是否可用；不可用时 reason 是「能照着做」的那句话，不是内部术语 */
    health(): Promise<{ ok: boolean; reason: string; dataDir: string }>
    retryDb(): Promise<{ ok: boolean; reason: string; tries: number }>
  }
  app: {
    paths(): Promise<{ db: string; content: string; snapshots: string }>
    openExternal(url: string): Promise<void>
    reveal(file: string): Promise<void>
    versions(): Promise<{ app: string; electron: string; node: string; sqlite: boolean }>
  }
  win: {
    openDetached(hash: string, opts?: { fullscreen?: boolean; width?: number; height?: number }): Promise<{ ok: boolean; open: boolean; fullscreen: boolean; maximized: boolean; message?: string }>
    closeDetached(): Promise<{ ok: boolean }>
    toggleFullscreen(): Promise<{ open: boolean; fullscreen: boolean; maximized: boolean }>
    detachState(): Promise<{ open: boolean; fullscreen: boolean; maximized: boolean }>
  }
  bank: {
    stats(): Promise<any>
    gaps(opts?: { domains?: string[]; perNodeTarget?: number }): Promise<any>
    update(opts?: { domains?: string[]; perNodeTarget?: number; maxNodes?: number; note?: string; digest?: string }): Promise<any>
    versions(limit?: number): Promise<any[]>
    rollback(id: string): Promise<{ ok: boolean; message: string }>
    reload(): Promise<any>
    validate(): Promise<{ ok: boolean; output: string }>
  }
  dirty: {
    report(qid: string, reason: string, userEdit?: Partial<any>): Promise<any>
    list(limit?: number): Promise<any[]>
    triage(limit?: number): Promise<any>
  }
  graph: {
    tree(domain?: string): Promise<GraphNode[]>
    edges(domain?: string): Promise<{ from: string; to: string; type: RelationType; note: string | null }[]>
    node(nodeId: string): Promise<NodeDetail | null>
    forceUnlock(nodeId: string, on: boolean): Promise<void>
    setWeight(nodeId: string, weight: number): Promise<void>
  }
  practice: {
    queue(spec: any): Promise<QuestionRow[]>
    submit(qid: string, answer: unknown, opts?: { endpointId?: string; selfScale4?: number; revealOnly?: boolean }): Promise<any>
    teach(qid: string, myAnswer: string, opts?: { endpointId?: string }): Promise<TeachingResult>
    probe(qid: string, history: { me: string; probe: string }[], lastAnswer: string, opts?: { endpointId?: string }): Promise<ProbeTurn & { done?: boolean }>
    qa(qid: string, question: string, prior: { role: string; content: string }[], opts?: { endpointId?: string }): Promise<QaResult>
    genVariant(qid: string, n?: number): Promise<{ ok: boolean; added: number; error?: string }>
    stats(): Promise<any>
    history(qid: string, limit?: number): Promise<any[]>
    setSetting(key: 'mixRatio' | 'dailyTarget' | 'includeDue', value: number | boolean): Promise<void>
    /** 回看时主动承认某题是蒙的：追加 0 档记录、降级掌握度、提前复习、自动进错题本（不改原批改） */
    markGuessed(qid: string): Promise<{ ok: boolean; qid: string; masteryLevel: number; lit: number }>
  }
  exam: {
    templates(): Promise<{ id: string; title: string; spec: ExamSpec }[]>
    start(spec: ExamSpec): Promise<any>
    summary(id: string): Promise<any>
    questions(id: string): Promise<QuestionRow[]>
    draft(id: string, qid: string, answer: unknown, selfEst?: number): Promise<void>
    resume(): Promise<any>
    submit(id: string): Promise<any>
    gradingStatus(id: string): Promise<{ status: string; done: number; total: number }>
    history(limit?: number): Promise<any[]>
    abandon(id: string): Promise<void>
    remove(id: string): Promise<void>
  }
  placement: {
    /** 默认复用该板块未完成会话（resumed=true）；force=true 显式放弃旧进度、开新一轮 */
    start(domain: string, opts?: { force?: boolean }): Promise<{ sessionId: string; item: QuestionRow | null; hint: string; progress: { done: number; total: number }; resumed?: boolean }>
    next(sessionId: string): Promise<{ item: QuestionRow | null; hint: string; progress: { done: number; total: number } }>
    submit(
      sessionId: string, qid: string, answer: unknown,
      opts?: { gapType?: 'concept' | 'code' | 'skip' | 'guess' | null; gapNote?: string | null }
    ): Promise<{
      scale4: number; pct: number; verdict: string; gapType: string | null; finished: boolean;
      nextLevel: number; item: QuestionRow | null; hint: string; progress: { done: number; total: number }
    }>
    /** 断点续测：取该板块（或全局）最近一个未完成会话，无则返回 null；返回值带 domain 以便前端对齐当前板块 */
    resume(domain?: string): Promise<{ sessionId: string; item: QuestionRow | null; hint: string; progress: { done: number; total: number }; domain: string } | null>
    /** R15 续测回看：还原该会话已作答的每一题（题目 + 我的答案 + 判定），按作答顺序，供胶片回看 */
    turns(sessionId: string): Promise<PlacementTurnSnap[]>
    results(): Promise<Record<string, any>>
    history(limit?: number): Promise<any[]>
    /** 摸底中明确标记「不会」的缺口清单（concept 知识点 / code 手写代码 / skip 跳过） */
    gaps(domain?: string): Promise<{ nodeId: string; title: string; gapType: string; count: number; lastAt: string }[]>
    /**
     * R23「我不会」输入框直接提交：把用户一句自由描述（如「不知道 AST 是什么」）判成
     * concept / code / skip，前端据此带着原话一起 submit（gapNote 保留用户原话）。
     * source 标判定来源：rule 离线规则命中（0 延迟）/ ai 模型判定 / fallback 兜底归 concept。
     */
    interpretGap(note: string, nodeId?: string | null): Promise<GapInterpret>
  }
  mistakes: {
    list(opts?: { domain?: string; limit?: number; onlyUnmastered?: boolean }): Promise<any[]>
    detail(qid: string): Promise<{ qid: string; node_id: string; q: any; history: any[] } | null>
    remove(qid: string): Promise<{ ok: boolean; qid: string }>
    clear(domain?: string): Promise<{ ok: boolean; hidden: number }>
  }
  daily: {
    plan(): Promise<DailyPlan>
    checkin(done: boolean): Promise<void>
    exportWeekly(): Promise<{ path: string; markdown: string }>
  }
  dashboard: {
    summary(): Promise<DashboardSummary>
    wrongNotes(limit?: number, domain?: string): Promise<any[]>
  }
  /** 知识正文（content/knowledge → knowledge / knowledge_fts），契约见 docs/design/KNOWLEDGE-SYSTEM.md §2 */
  knowledge: {
    /** 取一个考点的正文；未收录时返回 missing:true，前端据此显示「未收录」而非报错 */
    get(nodeId: string): Promise<KnowledgeEntry>
    /** FTS5 全文检索（中文按单字+二字组合索引，bm25 加权排序） */
    search(q: string, limit?: number): Promise<KnowledgeSearchHit[]>
    /** 索引健康度：总数 / 覆盖 / 缺正文考点数 / 各 confidence 计数 / 质量标记数 */
    status(): Promise<KnowledgeStatus>
    /** 增量重扫 content/knowledge（hash 比对），返回新增/更新/删除与问题清单 */
    sync(opts?: { force?: boolean }): Promise<KnowledgeSyncStats>
    /** AI 起草后落盘并立即重建该行索引；flags 非空表示没过质量闸门（文件仍会写入） */
    saveDraft(nodeId: string, md: string, relPath?: string): Promise<{ path: string; ok: boolean; flags: string[] }>
    /** AI 生成单考点讲义（抓官方源→起草→八小节闸门，与 kb-build CLI 同一管道）；written 已落盘并入索引 */
    generate(nodeId: string, opts?: { force?: boolean }): Promise<DraftOutcome>
    /** 批量补齐讲义：默认只补无讲义考点、mustMaster 优先；本机模型约 1-2 分钟/篇 */
    generateBatch(opts?: { domain?: string; limit?: number; onlyEmpty?: boolean; force?: boolean; concurrency?: number }):
      Promise<{ tally: Record<string, number>; results: DraftOutcome[]; indexed: KnowledgeSyncStats | null }>
  }
  /** AI 通俗解析（契约 §6）：看了正文/解析仍不懂时，用「已点亮前置」当已知量换个说法重讲 */
  explain: {
    /** 生成或复用缓存讲解；没配 AI 端点时不抛错，返回 error:'no-endpoint' 让前端给引导文案 */
    run(
      nodeId: string, ask?: string | null,
      style?: ExplainStyle,
      opts?: { questionId?: string | null }
    ): Promise<ExplainRunResult>
    /** 该考点问过的讲解历史（抽屉里回看） */
    history(nodeId: string, limit?: number): Promise<{ id: number; ask: string; style: string; created_at: string }[]>
    /** 追问快捷 chips：点一下就是一个新 ask，降低提问门槛 */
    followups(): Promise<{ label: string; ask: string; style: ExplainStyle }[]>
    /**
     * R22 受限多轮辅导：围绕当前考点的连续对话。
     * history 由前端维护并回传（只带最近若干轮）；服务端做作用域护栏、零基础前置引导、风格自适应。
     * 没配 AI 端点时返回 error:'no-endpoint'，前端给引导而不是抛错。
     */
    tutor(
      nodeId: string, question: string,
      history?: TutorTurn[],
      opts?: { questionId?: string | null; role?: 'tutor' | 'strong' }
    ): Promise<TutorChatResult>
    /**
     * 星海答疑：题库里没有对应考点的树节点（1176 个节点里只有 112 个严格对齐）也能问。
     * 材料只有「正在读的这一篇讲解」，服务端据此设护栏：讲解没写的必须承认没写。
     */
    askAbout(
      title: string, contextMd: string, question: string,
      history?: TutorTurn[],
      opts?: { role?: 'tutor' | 'strong' }
    ): Promise<TutorChatResult>
  }
  ai: {
    endpoints(): Promise<EndpointConfig[]>
    saveEndpoints(list: EndpointConfig[]): Promise<void>
    test(cfg: EndpointConfig): Promise<{ ok: boolean; message: string; latency: number; models?: string[] }>
    usage(days?: number): Promise<any>
    byTask(days?: number): Promise<any[]>
    errors(limit?: number): Promise<any[]>
    /** 内置答疑小模型（CPU 推理）状态：显存恒 0，空闲自动卸载 */
    tutorStatus(): Promise<TutorStatus>
    /** 手动预热（不想等首次 3-6s 加载时点一下） */
    tutorStart(): Promise<{ ok: boolean; message: string; waitedMs: number }>
    /** 立即卸载释放内存（平时空闲也会自动卸载） */
    tutorStop(): Promise<TutorStatus>
    /** 最近运行日志，用于排查「模型没下载 / 端口被占 / 加载失败」 */
    tutorLog(limit?: number): Promise<string[]>
    /** 切换推理模式：auto 按显存实测判定，cpu/gpu 是用户强制 */
    tutorSetMode(mode: InferMode): Promise<TutorStatus>
    /** 切换使用的模型（注册表 id） */
    tutorSetModel(modelId: string): Promise<TutorStatus>
    /** 模型与运行时清单 + 推荐后端 + 缺依赖时的补下载命令 */
    tutorCatalog(): Promise<TutorCatalog>
  }
  settings: {
    all(): Promise<AppSettings>
    get<T = any>(key: string): Promise<T | undefined>
    set(key: string, value: unknown): Promise<void>
  }
  /** R20 游戏化：XP/等级、连续打卡、徽章墙、章节 Boss、庆祝事件 */
  game: {
    overview(): Promise<import('./game').GameOverviewDto>
    badges(domain?: string): Promise<import('./game').BadgeWallItem[]>
    /** 只读拉取未读庆祝事件（不标已读），用于进页面时预览 */
    events(): Promise<import('./game').GameEventDto[]>
    /** 拉取未读庆祝事件并标记已读（前端弹窗后调用） */
    drainEvents(): Promise<import('./game').GameEventDto[]>
    bosses(domain?: string): Promise<import('./game').BossStage[]>
    chapters(domain?: string): Promise<import('./game').ChapterProgressDto[]>
    /** 上报图谱浏览过的章节 id，用于「地图探索者」徽章 */
    reportExplorer(visitedChapterIds: string[]): Promise<boolean>
  }
  /** 项目闯关：真敲代码，跑测试判定，通过后解锁下一关并发奖励 */
  project: {
    list(): Promise<ProjectCard[]>
    detail(id: string): Promise<ProjectDetail>
    /**
     * 跑一关。stepBase 是「这一步开始时编辑器里的代码」（每步快照）：
     * 主进程用它与提交的 code 比对，逐字相同表示人还没动笔，这次红不计入「连续失败」。
     *
     * stepN 是「我现在正站在第几步」：串行判定会把后面的步也跑一遍，那些步红了
     * 只是「还没写到」，不能算成这一步的连续失败。
     */
    run(projectId: string, levelId: string, code: string, stepBase?: string, stepN?: number): Promise<ProjectRunResult>
    saveDraft(projectId: string, levelId: string, code: string): Promise<{ ok: boolean }>
    resetLevel(projectId: string, levelId: string): Promise<{ ok: boolean }>
    /** 只撤掉「通关」标记，保留代码/草稿/阶段进度；返回是否真的改动了状态 */
    revertLevel(projectId: string, levelId: string): Promise<{ ok: boolean; changed?: boolean }>
    /**
     * 看「这一步」的答案：同一步连续失败满 3 次才可用（服务端校验）。
     * 只回这一步写完后到文件为止的代码，不含后面步骤，也不回测试源码。
     */
    stepAnswer(projectId: string, levelId: string, step: number): Promise<{ code: string; step: number }>
    /**
     * 同一步连续卡住后，请 AI 读一遍「我这段代码错在哪一行」。
     * 服务端会自己重跑这一关的判定，不信任前端传来的失败信息；
     * 没配 AI 端点时返回 error:'no-endpoint'，前端给引导而不是抛错。
     */
    diagnose(projectId: string, levelId: string, code: string, stepN: number): Promise<ProjectDiagResult>
    resetAll(projectId: string): Promise<{ ok: boolean }>
    /**
     * 全站覆盖总览：知识图谱里多少个知识点已经被项目闯关收编。
     * 口径与 scripts/project-coverage.mjs 共用 src/shared/project-coverage.mjs。
     */
    coverage(): Promise<ProjectCoverage>
  }
  /** 手写代码：筛选页的卡片墙 + 点进去的关卡地图（详情页） */
  handwrite: {
    list(): Promise<HandWriteCard[]>
    /** 一道题的详情：整题信息 + 关卡清单。题不存在时返回 null，不抛异常 */
    detail(id: string): Promise<HandWriteDetail | null>

    /**
     * 打开工作台：拿到题目契约、上次的代码、对话、状态卡。
     * 第一次打开（没有会话行）就按内容里的 start 建一份，并落一条开场白。
     */
    coachOpen(id: string): Promise<CoachSession | null>
    /** 自动保存编辑器内容（前端防抖调用，不返回值给界面） */
    coachCode(id: string, code: string): Promise<{ ok: boolean }>
    /**
     * 跑一段场景脚本。由前端在「手动重跑」或「AI 给了新场景」时调用。
     * 用户代码与场景脚本在同一个 vm context 里，所以脚本能直接调用用户定义的函数。
     */
    coachRun(id: string, code: string, driver: string): Promise<CoachRun>
    /**
     * 只保存用户自己写的运行脚本，不执行。
     * 运行脚本不是 bot 的专利：他自己能写断言、能造输入，就自己写——这条是给编辑框用的。
     */
    coachSaveScript(id: string, driver: string): Promise<{ ok: boolean }>
    /**
     * 自适应运行：先按旧场景跑一次；发现场景跟当前代码对不上（调了不存在的入口名，
     * 或用了沙箱没有的 timer API）就自动让 bot 按当前代码重出一段再跑。
     *
     * 自动重出不落对话消息，只把 session.driver 换成新场景并通过返回值的 driver 带回来；
     * 同一道题 60 秒内最多自动重出一次（防「重出→还不适配→再重出」的死循环）。
     */
    coachRunAdaptive(id: string, code: string, driver: string): Promise<CoachRunAdaptive>
    /**
     * 问教练。服务端负责：拼上下文（状态卡 + 最近几轮）→ 调模型 → 拦「直接给实现」
     * → 解析场景脚本 → 自动跑一次 → 落库。前端只负责显示。
     */
    coachAsk(id: string, question: string, code: string, driver: string, endpointId?: string, turnId?: number): Promise<CoachAskResult>
    /**
     * 停止这道题正在生成的那一轮回复。被停掉的那轮不落库任何消息、不动状态卡，
     * 而 coachAsk 会以 message='已停止生成' 的异常收场（渲染层据此静默收掉占位消息）。
     */
    coachStop(id: string): Promise<{ ok: boolean }>
    /** 累加这道题的用时（毫秒，服务端把 0..600000 之外的数夹紧）。返回累计后的总时长 */
    coachElapsed(id: string, deltaMs: number): Promise<{ ok: true; elapsedMs: number }>
    /**
     * 记录这道题有没有写出过全绿。passed=true 只在第一次全绿时写通过时间，
     * 之后重复调用保持原时间；passed=false 清空（「从头再来」）。
     */
    coachPassed(id: string, passed: boolean): Promise<{ ok: true; passedAt: string | null }>
    /**
     * 这道题改用哪个模型。endpointId 为空串/null = 回到「跟随设置里的路由」。
     * 每道题各记各的，不互相影响。
     */
    coachModel(id: string, endpointId: string | null): Promise<{ ok: boolean; endpointId: string | null }>
    /** 清空这道题的全部记录（代码回到空壳、对话清空）。不可撤销 */
    coachReset(id: string): Promise<{ ok: boolean }>
    /** 删除单条对话消息。删掉的不计上下文（上下文每轮从库里现读） */
    coachDeleteMsg(id: string, msgId: number): Promise<{ ok: boolean }>
    /** 只清对话（代码、状态卡、断点都保留），回到开场白。与 coachReset 不同：不清代码 */
    coachClearMsgs(id: string): Promise<{ ok: boolean }>
    /** 压缩上下文：把全部历史交给模型做一次摘要，之后对话只带摘要 + 新轮次 */
    coachCompress(id: string, endpointId?: string): Promise<{ ok: boolean; summary: string; note?: string }>
    /**
     * 把模型输出的 archify JSON 渲染成交互图形网页。
     * 主进程负责：补齐应用侧字段 → 校验 → 不合法时自动让模型修一轮 → 产出 HTML。
     * 返回 html 原文（对话里用 iframe srcdoc 内嵌）与文件路径（新窗口打开用）。
     */
    archifyRender(id: string, type: 'workflow' | 'sequence', json: string, endpointId?: string): Promise<ArchifyResult>

    /**
     * 开始调试：挂好执行环境，停在他的代码第一行。会话保活——之后的
     * debugStep / debugSkip 都作用在这同一个会话上，直到 debugStop。
     * 同步执行；await 之后的代码不会按行停。
     */
    debugStart(id: string, code: string, driver: string): Promise<DebugSession>
    /** 下一步：真正执行到他的代码（或场景脚本）的下一行，返回那一帧的变量 */
    debugStep(id: string): Promise<DebugSession>
    /** 继续：放开跑到结束（或抛错），返回最终快照 */
    debugSkip(id: string): Promise<DebugSession>
    /** 结束调试：销毁隐藏窗口 */
    debugStop(id: string): Promise<{ ok: boolean }>
    /**
     * 悬停取值：调试停在一帧上时，对鼠标下的表达式求值（编辑器悬停提示用）。
     * 只读（throwOnSideEffect），只有暂停态才有意义；否则 ok=false + 原因。
     */
    debugInspect(id: string, expression: string): Promise<DebugInspect>
  }
  /** 学习进度总账：设置页「从零开始」用它列清单、清空后回报清掉了什么 */
  progress: {
    /** 每块进度各有多少条，dirty=false 说明已经是初始状态（按钮可置灰） */
    summary(): Promise<ProgressSummary>
    /**
     * 清空全部学习进度（项目关卡/作答/复习/掌握度/考试/摸底/打卡/XP与徽章）。
     * 不动 AI 端点与偏好、不动题库缓存、不动已花过钱的讲解缓存。
     */
    resetAll(): Promise<ProgressResetResult>
  }
}

export interface ProgressArea {
  key: string
  label: string
  detail: string
  n: number
}

export interface ProgressSummary {
  xp: number
  level: number
  streak: number
  /** 各块进度条数之和，用于「共 N 条记录」的概述 */
  total: number
  areas: ProgressArea[]
  /** 有东西可清为 true；全新用户为 false */
  dirty: boolean
}

export interface ProgressResetResult {
  ok: boolean
  /** 清空前那一刻的快照，界面据此说明「你的 Lv.x 已经归零」 */
  before: ProgressSummary
  /** 实际被删掉的行，按表计数（0 行的表不列） */
  cleared: { table: string; n: number }[]
  after: ProgressSummary
}
