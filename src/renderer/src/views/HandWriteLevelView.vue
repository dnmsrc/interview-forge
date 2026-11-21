<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type {
  HandWriteDetail, ProjectDetail, ProjectLevelCard, ProjectRunCase, ProjectRunResult, ProjectStage, ProjectStageRun
} from '@shared/api'
import CodeEditor from '../components/CodeEditor.vue'
import Icon from '../components/Icon.vue'
import { ipc } from '../lib/ipc'
import { levelStart } from '../lib/start-code'
import { dialog, renderMd, toast } from '../lib/ui'

/**
 * 手写题的关卡：通电台。
 *
 * 为什么不复用项目闯关的工作台——那一页回答的是「这一关的任务怎么完成」，
 * 而手写题要回答的是「这段代码跑起来，电到底怎么走」。两者的重心不在一个地方：
 * 前者把讲解摞在左边、编辑器放右边，靠「读完再写」；后者必须先看见「接上会怎样、
 * 没接上断在哪」，人才能知道自己缺的是哪一块。
 *
 * 所以这一页**只有一层**：编辑器。
 *
 * 早先是左右分栏——左边一栏判据、右边编辑器。问题不在放不下，在于那一栏常驻，
 * 于是「这一屏有个红色错误列表」变成了默认状态：人还没动笔，六条诊断已经摊在左边，
 * 视线每打一行字都要先扫过一列红字。判据是**结果**，不该占据布局。
 *
 * 现在判据说的话全部走**浮现层**：
 *   1) 编辑器内：出错的那一行画红波浪（精确到行时才画），
 *      精确不了就框住「这一步要写的那一块」；
 *   2) 右下角气泡：只放第一条没过的判据，一句病因，其余折起来；
 *   3) 底部一条：成功/下一步，一句话。
 *
 * 布局里只剩编辑器，所以「读」这件事不再抢「写」的位置——要读的东西都在需要时才浮上来。
 */

const route = useRoute()
const router = useRouter()

const hwId = computed(() => String(route.params.id ?? ''))
const levelId = computed(() => String(route.params.levelId ?? ''))

const hw = ref<HandWriteDetail | null>(null)
const proj = ref<ProjectDetail | null>(null)
const loading = ref(true)
const loadError = ref('')

const projectId = computed(() => hw.value?.projectId ?? '')
const level = computed<ProjectLevelCard | null>(
  () => proj.value?.levels.find((l) => l.id === levelId.value) ?? null
)
/**
 * 这一关的代码是从上一关「接」过来的那位关卡（没有就是 null）。
 *
 * 不是内部状态，是要摆到台面上的事实：人进第 2 关看见代码不是骨架，
 * 必须能立刻知道「这是我第 1 关写的那份」，而不是「系统把我的代码换了、或者给了答案」。
 */
const startFrom = ref<ProjectLevelCard | null>(null)
const stages = computed<ProjectStage[]>(() => level.value?.stages ?? [])

/**
 * 进关第一屏（「先看它怎么坏」）已经搬到导览页（/handwrite/:id）去了：
 * 那才是「进关之前先看什么」的地方，读完了再点进这一关。
 * 关卡页一进来就是台面——不在这里再拦一道，也就不会出现「看过一次的人第二遍又被挡」
 * 或者「想回头再看前情却找不到入口」这两件事。
 */

/** 这道题的关卡清单：词是内容里逐关写的动作名，标题用它标「这段管什么」 */

/* ---------- 编辑与判题 ---------- */

const code = ref('')
/** 进关那一刻编辑器里的内容：判题用它判断「这次红是不是人还没动笔」 */
const codeAtEntry = ref('')
const running = ref(false)
const runRes = ref<ProjectRunResult | null>(null)
const editorRef = ref<{ focusLine: (n: number) => void } | null>(null)
let saveTimer: number | null = null

/** 已接通的段号：服务端记的 + 本次跑通的 + 整关通关时全部 */
const stageDone = computed(() => {
  const set = new Set<number>()
  if (level.value?.done) for (const s of stages.value) set.add(s.n)
  for (const n of runRes.value?.stageDone ?? level.value?.stageDone ?? []) set.add(n)
  return set
})

/**
 * 水位：第一个还没接通的段（0-based）。只进不退——
 * 前面某段被自己改坏了，是「写坏了」，不是「退回去了」，不能把人从正在写的地方拽走。
 */
const progressIdx = computed(() => {
  if (!stages.value.length) return 0
  const i = stages.value.findIndex((s) => !stageDone.value.has(s.n))
  return i < 0 ? stages.value.length - 1 : i
})

/** 此刻看的是第几段。手动回看旧段时不被水位拽回来 */
const focus = ref(-1)
const curIdx = computed(() => {
  if (!stages.value.length) return 0
  return focus.value >= 0 ? Math.min(focus.value, stages.value.length - 1) : progressIdx.value
})
const curStage = computed<ProjectStage | null>(() => stages.value[curIdx.value] ?? null)
const curN = computed(() => curStage.value?.n ?? 0)
const curDone = computed(() => stageDone.value.has(curN.value))

/** 本次判题里当前这一段的结果 */
const curRun = computed<ProjectStageRun | null>(() => {
  const r = runRes.value
  if (!r) return null
  return (r.stages ?? []).find((s) => s.n === curN.value) ?? null
})

interface Port {
  name: string
  ok: boolean
  diag?: string
  /** message 是运行时错误原文时的中文诊断（引擎事实的翻译，和 diag 各说一半） */
  codeDiag?: { kind: 'syntax' | 'runtime'; title: string; reason?: string; fix?: string }
  message?: string
  line?: number
}
function toPort(c: ProjectRunCase): Port {
  return { name: c.name, ok: c.ok, diag: c.diag, codeDiag: c.codeDiag, message: c.message, line: c.line }
}
const ports = computed<Port[]>(() => {
  // 代码整体没跑起来（语法错、顶层抛错、超时）时一条判据都没跑：这里给空。
  // 拿 N 个空壳冒充「要过 N 条」，人会以为自己只是还没写对——其实连编译都没过。
  if (runError.value) return []
  const r = curRun.value
  if (r && !r.skipped) return r.cases.map(toPort)
  // 已经接通过的段（整关通关时不会再跑），检查点全按「过」呈现——跑一次也只是再看一遍名字
  if (curDone.value) {
    const n = curStage.value?.caseCount ?? 0
    return Array.from({ length: n }, (_, i) => ({ name: `检查点 ${i + 1}`, ok: true }))
  }
  // 还没跑过：只知道自己有几个检查点，名字要跑一次才回来（测试源码不进渲染进程）
  const n = curStage.value?.caseCount ?? 0
  return Array.from({ length: n }, (_, i) => ({ name: `检查点 ${i + 1}`, ok: false }))
})
/**
 * 「这一次通电」是哪一步跑出来的。
 *
 * 串行判定会一路跑到第一个失败的步，所以一次 ignite 的结果里不止当前步。
 * 人一旦切到别的一步，那份结果就不是他刚才动手的那一步了——继续拿它显示
 * 「还差 1 条」，等于用上一次的答案审这一屏。绑住步号，切步自动回到干净态。
 */
const ranAt = ref<number | null>(null)
const ran = computed(() => ranAt.value === curN.value)

/**
 * 代码根本没跑起来（语法错误、顶层抛错、超时）。
 *
 * 这一条和「判据没过」不是一回事：那时候一条用例都没跑成，芯片区会空掉。
 * 好消息是它带精确行号，而且诊断层能把它翻成「哪一行、为什么、怎么改」。
 */
const runError = computed(() => {
  if (!ran.value) return null
  const e = runRes.value?.error
  return e ? e : null
})

/** 代码没跑起来时，标红的是诊断给出的那一行：自己扫出来的位置比 V8 的报错行准 */
const badLine = computed(() => runError.value?.diag?.line ?? runError.value?.line)

/** 气泡里「代码本身出了什么问题」的一句话（没有诊断时退回 V8 原话） */
const errTitle = computed(() => runError.value?.diag?.title ?? '代码没跑起来')
const errReason = computed(() => runError.value?.diag?.reason ?? runError.value?.message ?? '')
const errFix = computed(() => runError.value?.diag?.fix ?? '')
/** 气泡里要报的行号（模板用这个名字；内部统一叫 badLine） */
const errLine = computed(() => badLine.value)
/** 关卡自己的测试文件坏了：这句话的意思是「不是你的错」，语气要和普通报错分开 */
const errIsAuthorSide = computed(() => runError.value?.diag?.source === 'tests')

/**
 * 本次结果里真正卡住的那一步：第一个 ok=false 且不是 skipped 的。
 * 串行判定只会停在一个地方，它就是「代码现在只走到哪」。
 */
const redRun = computed<ProjectStageRun | null>(() => {
  const r = runRes.value
  if (!r || r.passed || !ran.value) return null
  return (r.stages ?? []).find((s) => !s.ok && !s.skipped) ?? null
})

/**
 * 这次改动把「比我现在看的这一步更早」的步弄红了。
 *
 * 典型场景：人在第 2 步往下写，顺手把第 1 步的实现改坏了。判定是串行的，
 * 停在第 1 步，于是第 2 步这次直接 skipped。以前这里只看当前步——
 * 第 2 步没跑、cases 是空的，于是没有气泡、没有红点、没有一句话，
 * 通电前后看起来完全一样。真正发生的事是：第 1 步红了，而且是你这次改动弄红的。
 * 这句必须说出来，它才是人需要的线索；但绝不把人拽回去——各步共用同一份代码，
 * 第 2 步的代码里本来就含着第 1 步的实现。
 */
const earlierFail = computed<{ step: ProjectStage; n: number; cases: Port[] } | null>(() => {
  // 代码根本没跑起来时不是「改坏了前面」，是「这一份代码编译不过」——
  // 两者都由 redRun 指向第 1 步，混着说会让人去翻第 1 步的实现，而真正该改的是语法。
  if (runError.value) return null
  const rr = redRun.value
  if (!rr || rr.n >= curN.value) return null
  const step = stages.value.find((s) => s.n === rr.n)
  if (!step) return null
  return { step, n: rr.n, cases: (rr.cases ?? []).filter((c) => !c.ok).map(toPort) }
})

const knownNames = computed(
  () => !!earlierFail.value || (!!curRun.value && !curRun.value.skipped && ran.value)
)

/**
 * 气泡要说「哪几条没过」。两支优先：
 *   1) 前面某步被改红了 → 讲那一步的失败判据（当前步这次根本没跑）；
 *   2) 否则讲当前步。
 * 代码没跑起来时这里用不上：那种情况气泡整个换成「代码本身的问题」。
 */
const pendingPorts = computed<Port[]>(() => (
  earlierFail.value ? earlierFail.value.cases : ports.value.filter((p) => !p.ok)
))

/**
 * 检查点的小灯：通电前只有中性空壳，跑完才染对错——没跑过就先判红等于替人下结论。
 *
 * 「前面某步红了」时尤其要守住这条：当前这一步这次是 skipped，一条判据都没跑，
 * 它的 3 个芯片必须保持「未判」。拿空壳染红等于说「你这步也错了」，而事实是没轮到。
 */
function chipOf(p: Port): string {
  if (earlierFail.value) return curDone.value ? 'ok' : 'idle'
  if (knownNames.value) return p.ok ? 'ok' : 'bad'
  return curDone.value ? 'ok' : 'idle'
}

/** 失败检查点里能定位到用户代码的行 */
const marks = computed(() => {
  const out: { line: number; kind: 'err' | 'warn' }[] = []
  // 代码整体没跑起来（语法错误/顶层抛错）：先标诊断给的那一行
  if (badLine.value) out.push({ line: badLine.value, kind: 'err' })
  for (const p of pendingPorts.value) {
    // 两条判据可能红在同一行（同一次递归爆栈会被多条用例各自撞见）：
    // 同一行只画一道，否则叠起来的底纹会深一档，看起来像「这一行有两条不同的错」
    if (p.line && p.line !== badLine.value && !out.some((m) => m.line === p.line)) {
      out.push({ line: p.line, kind: 'err' })
    }
  }
  // 「语法没错、但写法可能不是你想的」用黄而不是红：它不是引擎的断言，是推断出来的嫌疑。
  // 红表示「这里一定错了」，黄表示「这里值得看一眼」——两者不能同色。
  if (!runError.value) {
    for (const t of runRes.value?.traps ?? []) {
      if (t.line && !out.some((m) => m.line === t.line)) out.push({ line: t.line, kind: 'warn' })
    }
  }
  return out
})

/**
 * 判据失败、但报错位置没落在用户代码里的行时，退一步框住「这一步要写的那一块」。
 *
 * 为什么需要它：断言类的失败（`same(state.count, 1)` 不成立）是在测试文件里抛的，
 * V8 的栈里没有用户代码帧，拿不到行号。这时精确到行只能靠猜——而框错一行比不框更糟，
 * 人会去改一行本来就对的代码。框「块」则是确定的：这一步的骨架里写着 `第 N 步：`
 * 那句注释，它就在要写的函数里。
 *
 * 有精确行的时候不画块：两道红叠在一起，等于同一条错说两遍。
 */
const block = computed<{ from: number; to: number } | null>(() => {
  // 还没通电：一条判据都没跑，这时候框出一块等于替人下结论。
  // 「这一块还没接通」必须是一次判定之后才成立的事——否则一进关整屏就是粉底，
  // 人还以为自己已经写错了什么。
  if (!ran.value) return null
  // 代码整个没跑起来的时候有精确行号，波浪线够了，不要再框一块
  if (runError.value) return null
  // 「前面某步被改红了」不框：要改的是完整一份实现，框住整个函数只是把整屏染粉，
  // 反而看不出哪里是重点。线索交给上面的横幅和气泡（那里有精确的判据和行号）。
  if (earlierFail.value) return null
  if (!pendingPorts.value.length) return null
  if (pendingPorts.value.some((p) => p.line)) return null
  // 陷阱行已经把位置精确到行（黄标），再框一整块等于把「这一块」和「这一行」说成两件事
  if (marks.value.some((m) => m.kind === 'warn')) return null
  // 走到这里只可能是「当前步自己没过」：前面红的分支在上面已经 return 了
  const n = curN.value
  const lines = code.value.split('\n')
  // 骨架/上一步的代码里，每一步开头都有「第 N 步：」注释——这一步写在哪的最稳锚点
  const markAt = lines.findIndex((l) => l.includes(`第 ${n} 步`) || l.includes(`第${n}步`))
  if (markAt >= 0) return blockAround(lines, markAt)
  // 整关只在同一个函数里改（骨架里没有分步注释）时退一步：框住函数体。
  // 宁可指到「就是这个函数」，也不要什么都不画——没有锚点，气泡只能固定飘在右下角，
  // 人还得拿行号回屏幕里对位置。
  const fnAt = lines.findIndex((l) => /^\s*(export\s+)?(async\s+)?function\b/.test(l))
  if (fnAt >= 0) return blockAround(lines, fnAt)
  return null
})

/**
 * 从某一行向上找它所属的函数/箭头函数的首行，再向下配平大括号找末行。
 *
 * 找不到就不框（返回 null）——宁可什么都不画，也不要框到一个错误的范围。
 * 括号配平不处理字符串和注释里的花括号：手写关卡的代码只有几十行，
 * 代价是偶尔多算一层，收益是不用引入解析器。
 */
function blockAround(lines: string[], at: number): { from: number; to: number } | null {
  const headRe = /^\s*(export\s+)?(async\s+)?function\b|^\s*(export\s+)?(const|let|var)\s+\w+\s*=|^\s*class\b/
  let head = -1
  for (let i = at; i >= Math.max(0, at - 20); i--) {
    if (headRe.test(lines[i]) && lines[i].includes('{')) { head = i; break }
  }
  if (head < 0) return null
  let depth = 0
  let opened = false
  for (let i = head; i < lines.length; i++) {
    for (const ch of lines[i]) {
      if (ch === '{') { depth++; opened = true } else if (ch === '}') { depth-- }
    }
    // 0-based 索引 → 1-based 行号：bandStyle 认的是编辑器里的行号，差一行就框歪一整行
    if (opened && depth <= 0) return { from: head + 1, to: i + 1 }
  }
  return null
}

/**
 * 右下角那条气泡关掉了没有。
 *
 * 关掉之后不再自己弹回来：人可能只是想把代码看清楚。重新通电会重置它——
 * 那时候是一条新的结论，该说一次。
 */
const bubbleOff = ref(false)

/**
 * 气泡展开到哪一层：'' 只留结论，'how' 说写法。
 *
 * 「为什么」不再是独立一层：诊断（diag）现在默认就摊开——
 * 病灶是这条判据的一半信息，藏起来等于让人再点一次才看到自己为什么错。
 * 「怎么写」仍然折叠：它是最接近答案的东西，要看的人自己点。
 *
 * 重新通电、切到别的一步都收回默认层——那是另一条结论，
 * 上一层的展开状态留着会让人以为「这句解释说的是现在这条」。
 */
const bubbleLayer = ref<'' | 'how'>('')
watch(runRes, () => { bubbleOff.value = false; bubbleLayer.value = '' })
watch(curN, () => { bubbleLayer.value = '' })

/**
 * 气泡收起之后，鼠标移到被标出来的那块地方就再浮出来。
 *
 * 只认「进去」这一下：把鼠标移开不该把气泡又收走——人可能正顺着气泡里的
 * 那句话去改代码，鼠标一动解释就消失，等于逼他重新点一次。
 */
function onHoverFlag(inside: boolean): void {
  if (inside) bubbleOff.value = false
}

/**
 * 这一步的说明卡片：标题行尾那颗 ⓘ，鼠标停上去才浮出来。
 *
 * 以前它是一颗底部按钮「这一步为什么这么写」，点了才开抽屉——那个入口的问题不在内容，
 * 在于它把「这一步为什么这么写」摆成一个和「通电」平级的动作：人正在写代码，
 * 必须先离开代码、点一下、再读一屏，读完再手动关掉才能继续写。
 *
 * 现在挂在标题旁边，鼠标过去就出现、移开就消失（留 300ms 缓冲，够鼠标走进卡片）。
 * 卡片里装的是原先三颗按钮的全部：为什么这么写、会碰到的词、还是写不出来。
 * 三样都是「这一步的补充说明」，本来就该在同一个地方，而不是散成三个入口。
 */
const noteOpen = ref(false)
let noteTimer: number | null = null
function noteEnter(): void {
  if (noteTimer !== null) window.clearTimeout(noteTimer)
  // 180ms：比 VSCode 的 300ms 短一档——这里的卡片是「随行注解」，不是要读的浮层
  noteTimer = window.setTimeout(() => { noteOpen.value = true }, 180)
}
function noteLeave(): void {
  if (noteTimer !== null) window.clearTimeout(noteTimer)
  noteTimer = window.setTimeout(() => { noteOpen.value = false }, 300)
}
/** 鼠标从图标移进卡片时不能关：和 VSCode 的 hover widget 一样，卡片自己接住鼠标 */
function noteStay(): void {
  if (noteTimer !== null) window.clearTimeout(noteTimer)
}

/** 现在这一段的病因：第一条没接通的检查点自己那句话（页脚按 pendingPorts 说话，这里不重复） */

/**
 * 进关之后一个字都没动过。
 *
 * 这个状态决定「通电」给不给判据：人还没写，能告诉他的只有「先写点什么」。
 * 把六条病因摆给一个空函数，等于用别人的错题本审他——而且那些病因压根不成立
 * （空代码里没有 handler，诊断却说「你给 handler 写了逻辑」）。
 */
const untouched = computed(
  () => String(code.value ?? '').trim() === String(codeAtEntry.value ?? '').trim()
)

/** 首页一次只摊一条：第一条没过的带病因，其余收进折叠 */
const firstPending = computed<Port | null>(() => pendingPorts.value[0] ?? null)
const restPending = computed(() => pendingPorts.value.slice(1))

/** 「改坏了前面」时只摊第一条：三条一起摆，气泡会长到要滚动才看得完 */
const firstEarlier = computed<Port | null>(() => earlierFail.value?.cases[0] ?? null)
const restEarlier = computed(() => earlierFail.value?.cases.slice(1) ?? [])

/**
 * 「事实」那一行要不要说 message。
 *
 * message 是断言函数或 V8 的原话，三种情况只留一种：
 *   - 有 codeDiag：它已经把英文原文翻成中文，再说一遍英文是同一句话说两次；
 *   - 有 diag 且 message 不含「期望/实际」：作者写的断言消息（「副本不能是同一个引用」）
 *     和病因（「还在用 for...in…」）说的是同一件事，留信息量更大的那句；
 *   - 其余（`期望 3，实际 undefined` 这种机器给的差异）：必须留，它是唯一的事实来源。
 */
function factOf(p: Port): string {
  const msg = String(p.message ?? '').trim()
  if (!msg) return ''
  if (p.codeDiag) return ''
  if (p.diag && !/期望|实际/.test(msg)) return ''
  return msg
}

/** 代码里「语法没错、但写法可能不是你想的」的几处：只在判据跑红时才有 */
const traps = computed(() => runRes.value?.traps ?? [])

/** 切到某一页（步号是 1-based，focus 是 0-based 下标）；「去看第 N 步」用 */
function gotoStep(n: number): void {
  const i = stages.value.findIndex((s) => s.n === n)
  if (i >= 0) focus.value = i
}

/**
 * 气泡贴哪、最多能长多高。
 *
 * 两件事必须同时算：
 *   1) 贴上：标记行在上半屏时贴着那一行（人不用拿行号去对屏幕）；
 *   2) 别被裁：编辑器容器会把超出的浮层切掉，所以最大高度要按「离容器底还剩多少」算，
 *      而不是写死一个 vh。for...in 这种问题行常在文件后半段，写死高度的结果
 *      就是气泡底部的「怎么改」永远在视野外。
 */
/**
 * 气泡贴哪、最多能长多高。
 *
 * 只有当问题行在上半屏时才贴着那一行（向下长不会撞到编辑器下沿）；
 * 问题行在文件后半段（for...in 这类最常出现在这里）就改成贴右下角、向上长。
 * 不这么分的话，贴行的气泡从 y=550 往下长，编辑器容器把「怎么改」那一段直接裁掉——
 * 整条气泡最该被读到的部分反而不在视野里。高度按容器剩余空间算，长内容由气泡自己滚。
 */
function bubbleStyle(top: number | null): Record<string, string> {
  if (top == null) return { bottom: '18px', maxHeight: 'calc(100% - 36px)' }
  const t = Math.max(6, Math.min(top, 180))
  return { top: `${t}px`, maxHeight: `calc(100% - ${t + 20}px)` }
}

/**
 * 右下角气泡什么时候在。
 *
 * 三支各自成立，不再共用同一个 knownNames 前提——尤其是 earlierFail：
 * 当前步是 skipped（名字永远回不来），旧条件在这里恒假，
 * 于是「改坏了前面」这种情况一个字都不说。那正是「点了没反应」的来源。
 */
const bubbleOn = computed(() => {
  if (bubbleOff.value) return false
  if (runError.value) return true
  if (earlierFail.value) return true
  if (!knownNames.value || curDone.value) return false
  return !!firstPending.value
})

/** 编辑器撑满整个舞台：min-height 交给 flex 决定，别再用一个固定像素把它顶住 */
const editorMin = 0

async function ignite(silent = false): Promise<void> {
  if (running.value || !level.value) return
  /**
   * 「一个字没动」的拦截只对空骨架成立。
   *
   * 起点来自上一关时（深拷贝第 2 关），编辑器一进来就有内容——那是他刚通过的实现。
   * 这时按通电不是「还没开题」，而是这一关最该先做的一件事：看它在新判据下红在哪。
   * 拿 untouched 拦下来，人会以为按钮又坏了（而且这一关的说明里就写着「先跑一次看它红在哪里」）。
   */
  if (untouched.value && !curDone.value && !startFrom.value) {
    // 一个字没动就通电：不判，只提醒动手。判据是用来查漏的，不是用来替人开题的。
    ranAt.value = curN.value
    runRes.value = null
    // 静默返回会让人以为按钮坏了——这是「点了没反应」最真实的来源：确实没有可判的东西
    toast.info('还没动笔 —— 先写点什么再通电')
    return
  }
  const idxBefore = curIdx.value
  /**
   * 判题开始时「人正在看哪一步」的编号，必须在 await 之前取。
   *
   * 取 curN.value 的时机不能放在结果回来之后：那时 runRes 已经赋值，水位
   * （progressIdx）会立刻把当前步推到下一步，ranAt 就记成了下一步的编号。
   * 后果是切到下一步时 ran 为真，界面拿上一步的失败结果当这一步的——即
   * 「一进来就一片红、还没动笔就说还差 1 条」。
   */
  const nBefore = curN.value
  running.value = true
  try {
    const r = await ipc.project.run(projectId.value, levelId.value, code.value, codeAtEntry.value || undefined, curN.value)
    runRes.value = r
    ranAt.value = nBefore
    if (r.passed) {
      // 整关通了：把人送到下一段，由水位自己接管
      focus.value = -1
    } else {
      // 没通、或者只是这一步通了：都停在刚看的这一步。
      // 以前靠水位自动往前跳，人只看到圆点变蓝就被送到下一步，且下一步沿用
      // 上一次的判定结果显示「还差 1 条」——那是别人的错题。现在由他按「接到下一步」。
      focus.value = idxBefore
    }
  } catch (e) {
    if (!silent) loadError.value = String((e as Error)?.message ?? e)
  } finally {
    running.value = false
  }
}

/** 这一步之后还有没有下一步（回看旧段时，之后那步就是它自己的下一步） */
const hasAfter = computed(() => curIdx.value < stages.value.length - 1)

/** 接到下一步：跟着往前走一格，而不是跳回水位（回看旧段时水位可能在别处） */
function goNext(): void {
  focus.value = Math.min(curIdx.value + 1, stages.value.length - 1)
}

/* ---------- 载入 ---------- */

async function load(): Promise<void> {
  loading.value = true
  loadError.value = ''
  runRes.value = null
  ranAt.value = null
  try {
    const d = await ipc.handwrite.detail(hwId.value)
    if (!d) { loadError.value = '这道题不存在'; return }
    hw.value = d
    if (!d.projectId) { loadError.value = '这道题还没有可以跑的关卡（内容里没声明 project）'; return }
    const p = await ipc.project.detail(d.projectId)
    proj.value = p
    const lv = p.levels.find((l) => l.id === levelId.value)
    if (!lv) { loadError.value = '这一关不在项目里，内容可能改过版'; return }
    // 起点不一定是本关骨架：登记了「接着上一关写」的关卡，起点是上一关通过时写的那份代码。
    // 用 levelStart 而不是直接拿 lv.draft，正是为了第 2 关不再用「抄一遍的参考解」把人顶掉
    const start = levelStart(p, lv)
    startFrom.value = start.from
    code.value = start.code
    codeAtEntry.value = start.code
    focus.value = -1
    // 进关时人正站在哪一步，那一刻的内容就是那一步的「开头」
    stepStart.value = {}
    rememberStart(curN.value, start.code)
    // 进关不跑。
    //
    // 曾经在这里自动 ignite 一次，理由是「不然只看到有 6 个检查点、不知道要什么」。
    // 但代价是：人还没动笔，左栏已经是「还差 6 条」+ 六段病因（650 字）——
    // 那不是判据，那是六次判决。而且空代码根本对不上那些病因（"你给 handler 写了逻辑"，
    // 可 handler 一个字都没有），纯噪音。
    //
    // 判据是用来查漏的，不是事前把答案抄给人。让第一次「通电」由人自己按。
  } catch (e) {
    loadError.value = String((e as Error)?.message ?? e)
  } finally {
    loading.value = false
  }
}

onMounted(load)
watch(() => route.params.levelId, (v, old) => { if (v && v !== old) void load() })

/** 改动只存草稿，绝不自动重跑：跑一次是有代价的动作，该由人按下去 */
watch(code, (v) => {
  if (!projectId.value || !level.value) return
  if (saveTimer !== null) window.clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => {
    saveTimer = null
    void ipc.project.saveDraft(projectId.value, levelId.value, v)
  }, 800)
})
onBeforeUnmount(() => {
  if (saveTimer !== null) window.clearTimeout(saveTimer)
  if (noteTimer !== null) window.clearTimeout(noteTimer)
})

/**
 * 切到哪一步，就把「那一步开头的样子」记下来（只记第一次）。
 *
 * 必须记的是人自己的代码，不是内容里的参考解：拿 stage.code 当起点，
 * 会让「回到这一步开头」把参考实现抄进编辑器——那是另一件事（看答案），
 * 而且它和这个人手上写的版本根本不一样，下一次通电必然对不上。
 */
watch(curN, (n) => { if (n) rememberStart(n, code.value) })

/* ---------- 重置 ---------- */

/**
 * 重置回起点：一颗按钮，两种颗粒度。
 *
 * 「回到这一步开头」只换代码、不动进度——写到一半改坏了想退回去，这是最高频的一次自救；
 * 「整关从头再来」连草稿、每步判题记录、尝试次数一起清（走服务端 resetLevel），
 * 和关卡地图上的「从第 1 步重新练」是同一件事，只是不用退出台面去点。
 *
 * 为什么这个入口必须在台面里：以前只能退回关卡地图再找「重新练」，
 * 等于把「撤销」藏在另一个页面后面。人在编辑器里改崩的那一刻，手边必须有一只手能拉住。
 */
const resetOpen = ref(false)

/**
 * 每一步「开头时的代码」。
 *
 * 一关里所有步骤共用同一份代码（第 N 步是在第 N-1 步的成果上接着写），
 * 所以「回到这一步开头」= 回到切到这一步那一刻的内容。
 * 进关时先记下草稿；之后每次切步、每次跑通某一步都把它的起点补记上——不记就没有「开头」可回。
 */
const stepStart = ref<Record<number, string>>({})
function rememberStart(n: number, src: string): void {
  // 只记第一次：重新通电不该把「我这步开头的样子」改写成后半程的样子
  if (n > 0 && stepStart.value[n] === undefined) stepStart.value = { ...stepStart.value, [n]: src }
}
const stepStartCode = computed(() => {
  const v = stepStart.value[curN.value]
  // 兜底用 draft（服务端给的「起点或草稿」）而不是 skeleton：第 2 关的起点可能来自上一关
  return typeof v === 'string' ? v : (level.value?.draft ?? level.value?.skeleton ?? '')
})
/**
 * 「回到这一步开头」什么时候给点：这一步已经过了就不给。
 *
 * 通过之后服务端的阶段记录只增不减，把代码退回起点会让「这一步过了」和眼前内容对不上，
 * 下一次通电又全红——那是另一种困惑。想过这一关，用「整关从头再来」。
 */
const canResetStep = computed(
  () => !!level.value && !curDone.value && code.value !== stepStartCode.value
)

function applyReset(src: string, msg: string): void {
  if (saveTimer !== null) { window.clearTimeout(saveTimer); saveTimer = null }
  code.value = src
  // 上一次判题说的是旧代码的结论，重置之后它就不成立了：连结论一起撤掉
  runRes.value = null
  ranAt.value = null
  bubbleOff.value = false
  bubbleLayer.value = ''
  toast.ok(msg)
}
function resetStep(): void {
  resetOpen.value = false
  if (!canResetStep.value) return
  applyReset(stepStartCode.value, '已回到这一步的开头')
}
/**
 * 整关从头再来。
 *
 * 必须先掐掉在途的防抖保存：否则 800ms 后那次保存会把旧代码写回草稿，
 * 重做完编辑器里还留着上一次的实现（项目工作台踩过这个坑，注释就在那边）。
 */
function redoLevel(): void {
  resetOpen.value = false
  if (!level.value || running.value) return
  dialog.warning({
    title: '整关从头再来？',
    content: '草稿、每一步的判题记录、尝试次数都会清掉，回到第 1 步的开头。已经拿到的 XP 不回收。',
    positiveText: '整关重来',
    negativeText: '取消',
    onPositiveClick: async () => {
      running.value = true
      try {
        if (saveTimer !== null) { window.clearTimeout(saveTimer); saveTimer = null }
        await ipc.project.resetLevel(projectId.value, levelId.value)
        stepStart.value = {}
        runRes.value = null
        ranAt.value = null
        bubbleOff.value = false
        await load()
        focus.value = -1
        toast.ok('已回到第 1 步')
      } catch (e) {
        toast.err(e instanceof Error ? e.message : String(e))
      } finally {
        running.value = false
      }
    }
  })
}

function backToMap(): void { void router.push(`/handwrite/${hwId.value}`) }
/** 顶栏那个「← 手写代码」是退出一层回列表，不是回这一关的地图 */
function backList(): void { void router.push('/handwrite') }

function jumpLine(n?: number): void { if (n) editorRef.value?.focusLine(n) }

const markdown = computed(() => (s: unknown): string => renderMd(s))
</script>

<template>
  <div class="bench">
    <header class="top">
      <button type="button" class="back" @click="backList">
        <span class="back-arrow">←</span> 手写代码
      </button>
      <div class="crumb">
        <span class="crumb-src">{{ hw?.title ?? '' }}</span>
        <span v-if="level" class="crumb-h1">第 {{ level.index + 1 }} 关 · {{ level.title }}</span>
        <span v-else class="crumb-h1">{{ loading ? '载入中…' : '未找到这一关' }}</span>
      </div>

      <!-- 步骤点挪到顶栏：它是「我在这一关的第几步」，属于导航，不属于这一屏的内容 -->
      <span v-if="level && stages.length" class="steps" role="tablist">
        <button
          v-for="(s, i) in stages" :key="s.n" type="button" class="step-dot"
          :class="{ on: i === curIdx, done: stageDone.has(s.n) }"
          :title="`第 ${i + 1} 步：${s.title}`"
          @click="focus = i"
        >{{ i + 1 }}</button>
      </span>

      <!-- 导览页的入口：这一关为什么这么写、前情、整条路都不在这里拦，
           但门一直开着——回到 /handwrite/:id 能重读。
           动作按钮不放在顶栏：通电和重置属于编辑器手边（见下面的运行条） -->
      <button
        type="button" class="tour" @click="backToMap"
        title="这一关为什么这么写、整条路怎么走——都在关卡导览里"
      >
        <Icon name="route" :size="14" />
        <span>关卡导览</span>
      </button>

      <!-- 重置：写崩了手边就有退路，不用去翻设置 -->
      <span v-if="level" class="reset-wrap">
        <button
          type="button" class="reset" :disabled="running" title="重置代码"
          :aria-expanded="resetOpen" @click="resetOpen = !resetOpen"
        >
          <Icon name="refresh" :size="13" />
          <span>重置</span>
        </button>
        <div v-if="resetOpen" class="reset-pop" role="menu">
          <button type="button" role="menuitem" :disabled="!canResetStep" @click="resetStep">
            <b>回到这一步开头</b>
            <em>{{ canResetStep ? '只换代码，步骤进度不动' : curDone ? '这一步已经过了，用下面的整关重来' : '现在就是这一步开头' }}</em>
          </button>
          <button type="button" role="menuitem" @click="redoLevel">
            <b>整关从头再来</b>
            <em>草稿、判题记录、尝试次数一起清掉</em>
          </button>
        </div>
        <span v-if="resetOpen" class="reset-veil" @click="resetOpen = false" />
      </span>

      <!-- 这一格只放「此刻最该按的那一颗」：没通过是通电，通过后是下一步 -->
      <button v-if="curDone && hasAfter" type="button" class="ignite next" @click="goNext">
        <span>下一步</span>
        <Icon name="arrowRight" :size="13" />
      </button>
      <button v-else-if="curDone" type="button" class="ignite next" @click="backToMap">
        <span>这一关通了</span>
        <Icon name="check" :size="13" />
      </button>
      <button
        v-else type="button" class="ignite" :disabled="running || !level"
        @click="ignite()"
      >
        <span class="bolt">⚡</span>
        <span>{{ running ? '通电中…' : '通电' }}</span>
        <kbd>Ctrl ↵</kbd>
      </button>
    </header>

    <div v-if="loadError" class="fatal">
      <p>{{ loadError }}</p>
      <button type="button" class="btn" @click="backToMap">回关卡地图</button>
    </div>

    <main v-else class="stage">
      <!-- 这一段要做什么 + 要过哪几条。判据是目标，不是判决：
           通电前只有中性小灯，跑完才分对错 -->
      <div class="head">
        <template v-if="level && curStage">
          <div class="head-line">
            <span class="head-step">第 {{ curIdx + 1 }} / {{ stages.length }} 步</span>
            <h2>{{ curStage.title }}</h2>
            <!-- 这一步的补充说明：鼠标停上去才浮出卡片。入口不能是底部一颗常驻按钮——
                 那会把「读注解」变成和「通电」平级的第二个动作 -->
            <button
              type="button" class="head-info" aria-label="这一步的补充说明"
              :aria-expanded="noteOpen"
              @mouseenter="noteEnter" @mouseleave="noteLeave"
              @focus="noteEnter" @blur="noteLeave" @click="noteOpen = true"
            ><Icon name="info" :size="15" /></button>
            <span v-if="curDone" class="head-ok">✓ 这一步过了</span>
          </div>
          <!-- 这一步要回答的问题：不点任何东西就能知道现在在解决什么 -->
          <p v-if="!curDone && curStage.aim" class="head-aim">{{ curStage.aim }}</p>

          <!-- 起点是上一关通过时写的那份代码：必须把来源说出来。
               人一进来看到代码不是骨架，只会怀疑「我的代码被换了」或者「系统给了答案」；
               说清「这就是你第 1 关写的那份」，他才知道要改的是自己的实现 -->
          <p v-if="startFrom" class="head-start">
            <Icon name="check" :size="12" />
            <span>起点是你第 {{ startFrom.index + 1 }} 关通过时写的那份代码 —— 这关要改的就是它</span>
          </p>

          <!-- 检查点：通电前只说「有几条要过」，跑完才染成对/错。
               名字要跑一次才回来（测试源码不进渲染进程），所以通电前不摊名字 -->
          <div v-if="ports.length" class="checks">
            <span class="checks-k"><Icon name="target" :size="12" /> 要过 {{ ports.length }} 条</span>
            <button
              v-for="(p, i) in ports" :key="i" type="button"
              class="chk" :class="chipOf(p)" :title="p.name"
              :disabled="!knownNames || curDone"
              @click="p.line && jumpLine(p.line)"
            >
              <Icon v-if="chipOf(p) === 'ok'" name="check" :size="10" />
              <span v-else class="chk-dot" />
            </button>
          </div>
          <!-- 代码整体没跑起来：这一关的判据一条都没跑。
               这句话必须说出来——否则「要过 3 条 ○○○」在通电前后一模一样，
               看起来就是按钮坏了，而不是代码里有语法错。 -->
          <p v-else-if="runError" class="checks-dead">
            <Icon name="alert" :size="12" />
            <template v-if="errIsAuthorSide">这一关的内容有点问题，判据这次没跑</template>
            <template v-else>代码没跑起来，这一关的判据这次一条都没跑</template>
          </p>

          <!-- 这次改动把前面某步弄红了：判定是串行的，停在那一步，你现在看的这一步没跑。
               不说这句，页面就完全没有反应——那是最让人困惑的一种状态 -->
          <div v-if="earlierFail" class="head-earlier">
            <span class="he-tag">改坏了第 {{ earlierFail.n }} 步</span>
            <span class="he-text">
              这次改动把「{{ earlierFail.step.title }}」弄红了，所以第 {{ curN }} 步这次没跑
            </span>
            <button type="button" class="he-go" @click="gotoStep(earlierFail.n)">
              去看第 {{ earlierFail.n }} 步
            </button>
          </div>

          <div
            v-if="noteOpen" class="note-card"
            @mouseenter="noteStay" @mouseleave="noteLeave"
          >
            <div class="note-sec">
              <div class="note-h">这一步为什么这么写</div>
              <div class="note-md" v-html="markdown(curStage.think)" />
            </div>
            <div v-if="curStage.vocab?.length" class="note-sec">
              <div class="note-h">会碰到的词</div>
              <div v-for="v in curStage.vocab" :key="v.term" class="note-vocab">
                <b>{{ v.term }}</b>
                <div class="note-md" v-html="markdown(v.md)" />
              </div>
            </div>
            <div v-if="curStage.hint" class="note-sec">
              <div class="note-h">还是写不出来</div>
              <div class="note-md" v-html="markdown(curStage.hint)" />
            </div>
          </div>
        </template>
        <h2 v-else class="goal-loading">{{ loading ? '载入这一关…' : '这一关没有分步' }}</h2>
      </div>

      <!-- 编辑器：唯一的图层。判据结论从右下角浮上来，不占它的宽度 -->
      <div class="canvas">
        <CodeEditor
          ref="editorRef"
          v-model="code"
          :min-height="editorMin"
          :marks="marks"
          :block="block"
          @run="ignite()"
          @hover-flag="onHoverFlag"
        >
          <template #aside="{ top }">
            <!-- 气泡的位置见 bubbleStyle：问题行在上半屏时贴行，否则贴右下角。
                 现在的气泡装的是「哪一条 / 期望实际 / 病因 / 改法 / 嫌疑」五段，
                 贴着文件后半段的问题行往下长，编辑器下沿会把「怎么改」裁掉。 -->
            <div v-if="bubbleOn" class="bubble" :style="bubbleStyle(top)">
              <button type="button" class="bubble-x" aria-label="收起" @click="bubbleOff = true">×</button>

              <!-- 一、代码本身跑不起来：语法错 / 运行时抛错 / 超时。
                   位置（行列）、原文、为什么、怎么改，一次给齐。
                   这一支和「要求没满足」是两回事，不能混着说 -->
              <template v-if="runError">
                <div class="bubble-head">{{ errTitle }}</div>
                <div class="bubble-name">{{ errReason }}</div>
                <p v-if="errLine" class="bubble-at">
                  第 {{ errLine }} 行<span v-if="runError.diag?.col">第 {{ runError.diag.col }} 列</span>
                  <button type="button" @click="jumpLine(errLine)">跳到这一行</button>
                </p>
                <pre v-if="runError.diag?.snippet" class="bubble-code">{{ runError.diag.snippet }}</pre>
                <div v-if="errFix" class="bubble-fix">
                  <b>怎么改</b>
                  <span>{{ errFix }}</span>
                </div>
                <details v-if="!runError.diag" class="bubble-rest">
                  <summary>V8 的原话</summary>
                  <p class="bubble-msg">{{ runError.message }}</p>
                </details>
              </template>

              <!-- 二、这次改动把前面某步弄红了。
                   讲的是那一步的判据，不是拿当前步的空壳糊过去（当前步这次压根没跑） -->
              <template v-else-if="earlierFail">
                <div class="bubble-head">改坏了第 {{ earlierFail.n }} 步</div>
                <p class="bubble-sub">
                  判定串行：第 {{ earlierFail.n }} 步没过，第 {{ curN }} 步这次没跑。
                  要改的仍是下面这份代码。
                </p>
                <div v-if="firstEarlier" class="bubble-case">
                  <div class="bubble-name">{{ firstEarlier.name }}</div>
                  <p v-if="firstEarlier.codeDiag" class="bubble-cause">{{ firstEarlier.codeDiag.title }}</p>
                  <p v-if="factOf(firstEarlier)" class="bubble-fact">{{ factOf(firstEarlier) }}</p>
                  <!-- 有「嫌疑行」时不再摆作者预设的病因：作者写的是「这一步最常错在哪」，
                       而这里已经有引擎的事实和一行精确的可疑代码，三句话互相打架反而没人知道信谁 -->
                  <p v-if="firstEarlier.diag && !traps.length" class="bubble-cause">{{ firstEarlier.diag }}</p>
                  <div v-if="firstEarlier.codeDiag?.fix" class="bubble-fix">
                    <b>怎么改</b>
                    <span>{{ firstEarlier.codeDiag.fix }}</span>
                  </div>
                  <p v-if="firstEarlier.line" class="bubble-at">
                    <button type="button" @click="jumpLine(firstEarlier.line)">第 {{ firstEarlier.line }} 行</button>
                  </p>
                </div>
                <details v-if="restEarlier.length" class="bubble-rest">
                  <summary>另外 {{ restEarlier.length }} 条也没过</summary>
                  <ul>
                    <li v-for="(p, i) in restEarlier" :key="i">
                      <span>{{ p.name }}</span>
                      <button v-if="p.line" type="button" class="bubble-line" @click="jumpLine(p.line)">
                        第 {{ p.line }} 行
                      </button>
                    </li>
                  </ul>
                </details>
                <!-- 故意不放「第 N 步本来要做什么」：这一步的 hint 讲的是「怎么写」，
                     而这条气泡要回答的是「哪一行把前面弄红了」。两件事混在一起，
                     气泡会长到要滚动才看得到底下的「嫌疑」——那才是这一屏的答案。 -->
              </template>

              <!-- 三、题目要求还差几条。
                   名字是规格（这一条要求什么），message 是事实（期望/实际），diag 是病因 -->
              <template v-else>
                <div class="bubble-head">
                  {{ pendingPorts.length ? `要求还差 ${pendingPorts.length} 条` : '这一段过了' }}
                </div>
                <template v-if="firstPending">
                  <div class="bubble-name">{{ firstPending.name }}</div>
                  <!-- 先说引擎的事实，再说作者的判断，最后给改法：三件事各一行，谁也不盖住谁 -->
                  <p v-if="firstPending.codeDiag" class="bubble-cause">{{ firstPending.codeDiag.title }}</p>
                  <p v-if="factOf(firstPending)" class="bubble-fact">{{ factOf(firstPending) }}</p>
                  <p v-if="firstPending.diag" class="bubble-cause">{{ firstPending.diag }}</p>
                  <div v-if="firstPending.codeDiag?.fix" class="bubble-fix">
                    <b>怎么改</b>
                    <span>{{ firstPending.codeDiag.fix }}</span>
                  </div>
                  <p v-if="firstPending.line" class="bubble-at">
                    <button type="button" @click="jumpLine(firstPending.line)">
                      第 {{ firstPending.line }} 行
                    </button>
                  </p>
                  <div v-if="curStage?.hint" class="bubble-tabs">
                    <button
                      type="button"
                      :class="{ on: bubbleLayer === 'how' }"
                      @click="bubbleLayer = bubbleLayer === 'how' ? '' : 'how'"
                    >怎么写</button>
                  </div>
                  <div v-if="bubbleLayer === 'how' && curStage?.hint" class="bubble-how" v-html="markdown(curStage.hint)" />

                  <!-- 其余没过的：点开才有名字，不默认摊开 -->
                  <details v-if="restPending.length" class="bubble-rest">
                    <summary>另外 {{ restPending.length }} 条还没过</summary>
                    <ul>
                      <li v-for="(p, i) in restPending" :key="i">
                        <span>{{ p.name }}</span>
                        <button v-if="p.line" type="button" class="bubble-line" @click="jumpLine(p.line)">
                          第 {{ p.line }} 行
                        </button>
                      </li>
                    </ul>
                  </details>
                </template>
              </template>

              <!-- 写法陷阱：语法没错，V8 永远不会报它，所以不冒充「错误」。
                   只在判据跑红时作为嫌疑给出，编辑器里也用黄而不是红 -->
              <div v-if="traps.length" class="bubble-trap">
                <div class="bubble-trap-h">有一处写法很可能就是原因</div>
                <div v-for="t in traps" :key="t.line" class="bubble-trap-i">
                  <b>{{ t.title }}</b>
                  <div class="bubble-trap-why">{{ t.reason }}</div>
                  <div class="bubble-fix">
                    <b>改法</b>
                    <span>{{ t.fix }}</span>
                  </div>
                  <p class="bubble-at">
                    <button type="button" @click="jumpLine(t.line)">跳到第 {{ t.line }} 行</button>
                  </p>
                </div>
              </div>
            </div>
          </template>
        </CodeEditor>
      </div>
    </main>
  </div>
</template>

<style scoped>
/* ---------- 整页：只有一层 ---------- */
.bench {
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--bg);
  min-height: 0;
}

/* ---------- 顶栏：导航 + 通电 ---------- */
.top {
  height: 52px;
  flex: none;
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 0 16px;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
}
.back {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 11px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--surface);
  color: var(--text-dim);
  font: inherit;
  font-size: var(--fs-sm);
  cursor: pointer;
  transition: transform .14s ease, border-color .14s ease, color .14s ease;
}
.back:hover { color: var(--text); border-color: var(--border-2); }
.back:active { transform: translateY(1px); }
.back-arrow { font-size: 13px; }

.crumb { display: flex; align-items: baseline; gap: 10px; min-width: 0; }
.crumb-src { font-size: var(--fs-sm); color: var(--text-faint); white-space: nowrap; }
.crumb-h1 {
  font-size: var(--fs-md);
  font-weight: 600;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 步骤点：第几步属于「我在哪」，放在导航里而不是内容里 */
.steps { display: flex; gap: 4px; margin-left: auto; }
.step-dot {
  width: 21px; height: 21px;
  border-radius: 50%;
  border: 1px solid var(--border-2);
  background: var(--surface);
  color: var(--text-faint);
  font: inherit;
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  padding: 0;
  transition: border-color .14s ease, color .14s ease, background-color .14s ease;
}
.step-dot.done { border-color: color-mix(in oklab, var(--ok) 45%, var(--border-2)); color: var(--ok); }
.step-dot.on { background: var(--accent); border-color: var(--accent); color: var(--on-accent); font-weight: 700; }
.step-dot:hover:not(.on) { border-color: var(--accent); color: var(--accent); }

.ignite {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 32px;
  padding: 0 13px;
  border: 0;
  border-radius: var(--r-md);
  background: var(--accent);
  color: var(--on-accent);
  font: inherit;
  font-size: var(--fs-sm);
  font-weight: 600;
  cursor: pointer;
  transition: background-color .14s ease, transform .14s ease;
}
.steps + .ignite, .crumb + .ignite { margin-left: 0; }
.steps:last-child { margin-left: auto; }
.ignite:hover:not(:disabled) { background: var(--accent-2); }
.ignite:active:not(:disabled) { transform: translateY(1px); }
/* 第一屏还没有代码可跑：按钮留着（说明后面有这个动作），但必须一眼看出是死的 */
.ignite:disabled { opacity: .5; cursor: default; filter: grayscale(.85); }
/* 过关之后同一格换成「下一步」：颜色也跟着换一档，不用读字就知道此刻该按这个而不是再通电 */
.ignite.next { background: var(--ok); }
.ignite.next:hover:not(:disabled) { background: color-mix(in oklab, var(--ok) 86%, #000); }
.bolt { font-size: 12px; }
.ignite kbd {
  font-family: var(--mono);
  font-size: 10px;
  background: rgba(255, 255, 255, .18);
  border-radius: 4px;
  padding: 1px 4px;
  opacity: .85;
}
/* 顶栏里步骤点自己吃掉左侧空白，通电就贴右 */
.top > .steps { margin-left: auto }
.top > .ignite { margin-left: 4px; flex: none }

/* ---------- 重置：一颗按钮 + 两档下拉 ---------- */
.reset-wrap { position: relative; display: flex; align-items: center; flex: none; }
.reset {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--surface);
  color: var(--text-dim);
  font: inherit;
  font-size: var(--fs-sm);
  cursor: pointer;
  transition: border-color .14s ease, color .14s ease, transform .14s ease;
}
.reset:hover:not(:disabled) { color: var(--text); border-color: var(--border-2); }
.reset:active:not(:disabled) { transform: translateY(1px); }
.reset:disabled { opacity: .5; cursor: default; }
.reset[aria-expanded="true"] { color: var(--text); border-color: var(--accent); }
/* 浮层要挂在按钮下面，不能被顶栏裁掉：顶栏本身不设 overflow，这一层只负责定位 */
.reset-pop {
  position: absolute;
  top: calc(100% + 7px);
  right: 0;
  z-index: 60;
  width: 252px;
  padding: 5px;
  border: 1px solid var(--border-2);
  border-radius: var(--r-md);
  background: var(--surface);
  box-shadow: var(--shadow-lg);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.reset-pop button {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 8px 10px;
  border: 0;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.reset-pop button:hover:not(:disabled) { background: var(--surface-2); }
.reset-pop button:disabled { opacity: .45; cursor: default; }
.reset-pop b { font-size: var(--fs-sm); font-weight: 600; }
.reset-pop em { font-style: normal; font-size: var(--fs-xs); color: var(--text-faint); line-height: 1.5; }
/* 点空白处收起：一层看不见的垫片，比监听全局 click 更省事，也不会漏掉 Esc 之外的边角 */
.reset-veil { position: fixed; inset: 0; z-index: 50; }

/* ---------- 舞台 ---------- */
.stage {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

/* 这一步要做什么：整屏唯一常驻的文字，一行 */
.goal {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 13px 20px 10px;
  min-width: 0;
}
.goal-line { display: flex; align-items: baseline; gap: 10px; min-width: 0; }
.goal-step {
  font-size: var(--fs-xs);
  color: var(--text-faint);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.goal h2 {
  margin: 0;
  font-size: var(--fs-lg);
  font-weight: 650;
  letter-spacing: -.2px;
  line-height: var(--lh-snug);
  color: var(--text);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.goal-loading { color: var(--text-faint); font-weight: 500; }
/* 一句「现在要回答什么」：主语是问题本身，不是解释，所以压暗、不抢标题 */
.goal-aim {
  margin: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fs-sm);
  line-height: var(--lh-snug);
  color: var(--text-dim);
}
.goal-ok {
  font-size: var(--fs-xs);
  font-weight: 600;
  color: var(--ok);
  background: color-mix(in oklab, var(--ok) 12%, transparent);
  border-radius: var(--r-pill);
  padding: 1px 9px;
  white-space: nowrap;
}

/* 编辑器撑满剩下的全部高度；边上留一点气口，别贴着窗口 */
.canvas {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 0 20px 12px;
}
.canvas :deep(.ce) { flex: 1 1 auto; min-height: 0; width: 100%; }
.canvas :deep(.ce-edit) { min-height: 0 }
/* 高度已经由外层撑满，右下角那个拖拽手柄只会把编辑器拖出容器，关掉 */
.canvas :deep(.ce-ta) { resize: none }
/* 整块框选的两条边在这里加粗：它要替「框选」说话，边框太淡就只剩一片粉底 */
.canvas :deep(.ce-block) {
  box-shadow: inset 3px 0 0 color-mix(in oklab, var(--bad) 52%, transparent),
    inset 0 0 0 1px color-mix(in oklab, var(--bad) 26%, transparent);
}

/* ---------- 贴着问题行的气泡 ---------- */
.bubble {
  position: absolute;
  right: 12px;
  /* 气泡本体要收鼠标（里面有点得动的东西），外层坐标系是 pointer-events:none */
  pointer-events: auto;
  width: min(400px, calc(100% - 40px));
  /* 气泡里现在装的是「哪一条 / 期望实际 / 病因 / 改法 / 嫌疑」五段，40vh 装不下，
     每次都要滚才看得到改法。放宽到 56vh：常见内容一屏读完，极端长文再滚。 */
  max-height: min(56vh, 520px);
  overflow: auto;
  padding: 12px 14px 11px;
  border: 1px solid color-mix(in oklab, var(--bad) 34%, var(--border));
  border-radius: 12px;
  background: var(--surface);
  box-shadow: 0 16px 40px -14px rgb(0 0 0 / .45), 0 2px 8px -4px rgb(0 0 0 / .2);
  font-size: var(--fs-sm);
  animation: bubble-in .16s ease-out;
}
@keyframes bubble-in {
  from { opacity: 0; transform: translateY(6px) scale(.985); }
  to { opacity: 1; transform: none; }
}
.bubble-x {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 22px;
  height: 22px;
  display: grid;
  place-items: center;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--text-faint);
  font: inherit;
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
}
.bubble-x:hover { background: var(--surface-2); color: var(--text); }
.bubble-head {
  padding-right: 22px;
  font-size: var(--fs-xs);
  font-weight: 700;
  letter-spacing: .2px;
  color: var(--bad);
}
.bubble-name {
  margin-top: 4px;
  font-size: var(--fs-base);
  font-weight: 600;
  line-height: var(--lh-snug);
  color: var(--text);
}
.bubble-at { margin: 5px 0 0; }
.bubble-at button {
  border: 0;
  background: none;
  padding: 0;
  margin-left: 8px;
  font: inherit;
  font-size: var(--fs-xs);
  color: var(--accent);
  cursor: pointer;
  text-decoration: underline dotted;
}
.bubble-diag {
  margin: 6px 0 0;
  font-size: var(--fs-sm);
  line-height: var(--lh-snug);
  color: color-mix(in oklab, var(--bad) 55%, var(--text-dim));
}
.bubble-msg {
  margin: 6px 0 0;
  font-family: var(--mono);
  font-size: var(--fs-xs);
  line-height: var(--lh-snug);
  color: var(--text-faint);
  word-break: break-word;
}
/* 第三层：怎么写。用的是正文色，别让人误以为这又是一条报错 */
.bubble-how {
  margin: 8px 0 0;
  font-size: var(--fs-sm);
  line-height: var(--lh-loose);
  color: var(--text-dim);
}
/* 这两层内的 markdown 只是一段话，别让 <p> 的默认边距把气泡撑散 */
.bubble-diag :deep(p), .bubble-how :deep(p) { margin: 0; }
.bubble-diag :deep(p + p), .bubble-how :deep(p + p) { margin-top: 6px; }
.bubble-diag :deep(code), .bubble-how :deep(code) {
  font-family: var(--mono);
  font-size: .92em;
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--surface-2);
  color: var(--text);
}
.bubble-rest { margin-top: 8px; border-top: 1px dashed var(--border); padding-top: 7px; }
.bubble-rest > summary {
  cursor: pointer;
  list-style: none;
  font-size: var(--fs-xs);
  color: var(--text-faint);
}
.bubble-rest > summary::-webkit-details-marker { display: none; }
.bubble-rest > summary::before { content: '＋ '; }
.bubble-rest[open] > summary::before { content: '－ '; }
.bubble-rest ul { list-style: none; margin: 6px 0 0; padding: 0; display: flex; flex-direction: column; gap: 5px; }
.bubble-rest li {
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-size: var(--fs-xs);
  color: var(--text-dim);
  line-height: var(--lh-snug);
}
.bubble-line {
  margin-left: auto;
  flex: none;
  border: 0;
  background: none;
  padding: 0;
  font: inherit;
  font-size: 11px;
  color: var(--text-faint);
  cursor: pointer;
  text-decoration: underline dotted;
  white-space: nowrap;
}
.bubble-line:hover { color: var(--accent); }
/* 气泡里那排「为什么 / 怎么写」：不展开时只是两个小字，展开后原地长出第三层 */
.bubble-tabs { display: flex; gap: 12px; margin-top: 9px; }
.bubble-tabs button {
  border: 0;
  background: none;
  padding: 0;
  font: inherit;
  font-size: var(--fs-xs);
  color: var(--accent);
  cursor: pointer;
  text-decoration: underline dotted;
}
.bubble-tabs button.on { color: var(--text); text-decoration-style: solid; }

/* ---------- 气泡里的三层信息 ---------- */
/* 事实层：期望 X，实际 Y。等宽字体——这是机器给的证据，不是我的话 */
.bubble-fact {
  margin: 5px 0 0;
  font-family: var(--mono);
  font-size: var(--fs-xs);
  line-height: var(--lh-snug);
  color: var(--text-dim);
  word-break: break-word;
}
/* 病因层：「最可能少了什么」——内容作者为这条判据写的，默认摊开 */
.bubble-cause {
  margin: 5px 0 0;
  font-size: var(--fs-sm);
  line-height: var(--lh-snug);
  color: color-mix(in oklab, var(--bad) 52%, var(--text-dim));
}
/* 「前面某步被改红了」那一段的说明：说清为什么当前步没跑 */
.bubble-sub {
  margin: 5px 0 9px;
  font-size: var(--fs-sm);
  line-height: 1.7;
  color: var(--text-dim);
}
.bubble-case + .bubble-case {
  margin-top: 9px;
  padding-top: 8px;
  border-top: 1px dashed var(--border);
}
/* 出错那一行的原文：对着这一行改，不用回头数行号 */
.bubble-code {
  margin: 6px 0 0;
  padding: 7px 9px;
  border-radius: 7px;
  background: var(--surface-2);
  font-family: var(--mono);
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--text);
  white-space: pre-wrap;
  word-break: break-word;
}
/* 改法：整条气泡最该被读到的一段，用左边一道竖线把它和「描述」分开 */
.bubble-fix {
  display: flex;
  gap: 7px;
  align-items: baseline;
  margin: 8px 0 0;
  padding: 6px 0 6px 9px;
  border-left: 2px solid color-mix(in oklab, var(--accent) 55%, transparent);
  font-size: var(--fs-sm);
  line-height: 1.7;
  color: var(--text);
}
.bubble-fix b {
  flex: none;
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: .04em;
  color: var(--accent);
}
.bubble-fix span { min-width: 0 }

/* 写法陷阱：语法没错，所以用 warn 色而不是红——不能让编辑器替人断言「这里一定错了」 */
.bubble-trap {
  margin-top: 10px;
  padding-top: 9px;
  border-top: 1px dashed var(--border);
}
.bubble-trap-h {
  font-size: var(--fs-xs);
  font-weight: 700;
  letter-spacing: .02em;
  color: color-mix(in oklab, var(--warn, #d08700) 78%, var(--text));
}
.bubble-trap-i { margin-top: 7px }
.bubble-trap-i b { font-size: var(--fs-sm); font-weight: 600; color: var(--text) }
.bubble-trap-why {
  margin-top: 3px;
  font-size: var(--fs-xs);
  line-height: 1.65;
  color: var(--text-dim);
}

/* ---------- 这一步的说明卡片（标题行尾那颗 ⓘ） ---------- */
.goal { position: relative; }
.goal-info {
  flex: none;
  width: 24px;
  height: 24px;
  display: grid;
  place-items: center;
  align-self: center;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--text-faint);
  cursor: pointer;
  transition: color .12s ease, background-color .12s ease;
}
.goal-info:hover, .goal-info[aria-expanded="true"] { color: var(--accent); background: color-mix(in oklab, var(--accent) 10%, var(--surface)); }
.note-card {
  position: absolute;
  top: calc(100% + 8px);
  /* 贴右：代码是从左边写的，覆盖层该压在右侧的空白上，而不是压住人正在看的第一列 */
  right: 0;
  z-index: 45;
  width: min(560px, calc(100% - 8px));
  max-height: min(52vh, 460px);
  overflow-y: auto;
  padding: 14px 16px 16px;
  border: 1px solid var(--border-2);
  border-radius: var(--r-md);
  background: var(--surface);
  box-shadow: var(--shadow-lg);
  /* 卡片自己接住鼠标，从图标移进来不会把它关掉（VSCode hover widget 的做法） */
  animation: note-in .14s ease-out;
}
@keyframes note-in { from { opacity: 0; transform: translateY(-4px) } to { opacity: 1; transform: none } }
.note-sec + .note-sec { margin-top: 14px; padding-top: 12px; border-top: 1px dashed var(--border); }
.note-h {
  font-size: var(--fs-xs);
  font-weight: 600;
  letter-spacing: .02em;
  color: var(--text-faint);
  margin-bottom: 6px;
}
.note-md { font-size: var(--fs-sm); line-height: var(--lh-loose); color: var(--text-dim); }
.note-md :deep(p) { margin: 0 0 8px; }
.note-md :deep(p:last-child) { margin-bottom: 0; }
.note-md :deep(strong) { color: var(--text); font-weight: 600; }
.note-md :deep(code) {
  font-family: var(--mono);
  font-size: .92em;
  background: var(--surface-2);
  border-radius: 4px;
  padding: 1px 5px;
}
.note-md :deep(ul) { margin: 6px 0; padding-left: 18px; }
.note-vocab + .note-vocab { margin-top: 10px; }
.note-vocab b { display: block; color: var(--text); font-family: var(--mono); font-size: var(--fs-xs); margin-bottom: 2px; }

/* ---------- 错误页 ---------- */
.fatal {
  margin: auto;
  padding: 40px;
  text-align: center;
  color: var(--text-dim);
  font-size: var(--fs-base);
}
.btn {
  margin-top: 14px;
  height: 32px;
  padding: 0 16px;
  border: 1px solid var(--border-2);
  border-radius: var(--r-md);
  background: var(--surface);
  font: inherit;
  cursor: pointer;
}

/* ---------- 这一步的抬头 ---------- */
/* 抬头只回答三件事：第几步、这一步做什么、要过几条。解释在 hover 卡片里，不常驻 */
.head {
  flex: none;
  position: relative;
  display: flex; flex-direction: column; gap: 7px;
  padding: 12px 20px 11px;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
}
.head-line { display: flex; align-items: center; gap: 8px; flex-wrap: wrap }
.head-step {
  font-size: 10.5px; font-weight: 600; letter-spacing: .06em;
  color: var(--text-faint);
}
.head-line h2 { margin: 0; font-size: var(--fs-lg); font-weight: 650; letter-spacing: -.01em; line-height: 1.35 }
.head-ok { font-size: 11.5px; font-weight: 600; color: var(--ok) }
.head-aim { margin: 0; max-width: 920px; font-size: var(--fs-sm); line-height: 1.7; color: var(--text-dim) }
/* 起点来自上一关：比 aim 更轻，但要一眼看见——它回答的是「我写的代码去哪了」 */
.head-start {
  display: flex; align-items: center; gap: 6px;
  margin: 0; max-width: 920px;
  font-size: 12px; line-height: 1.6;
  color: var(--text-dim);
}
.head-start :deep(svg) { color: var(--ok); flex: none }
.head-info {
  display: grid; place-items: center;
  width: 22px; height: 22px; padding: 0;
  border: 1px solid var(--border); border-radius: 50%;
  background: var(--surface); color: var(--text-faint);
  cursor: help;
  transition: color .12s ease, border-color .12s ease;
}
.head-info:hover, .head-info[aria-expanded="true"] {
  color: var(--accent); border-color: color-mix(in oklab, var(--accent) 42%, transparent);
}
.goal-loading { margin: 0; font-size: var(--fs-sm); color: var(--text-faint) }

/* 检查点：跑之前只是几个空壳，跑完才染对错 */
.checks { display: flex; align-items: center; gap: 6px; flex-wrap: wrap }
.checks-k {
  display: inline-flex; align-items: center; gap: 4px;
  margin-right: 2px; font-size: 11px; color: var(--text-faint);
}
.chk {
  display: grid; place-items: center;
  width: 17px; height: 17px; padding: 0;
  border: 1px solid var(--border); border-radius: 50%;
  background: var(--surface); color: var(--text-faint);
  cursor: default;
}
.chk.ok { border-color: color-mix(in oklab, var(--ok) 52%, transparent); color: var(--ok) }
.chk.bad { border-color: color-mix(in oklab, var(--bad) 55%, transparent); color: var(--bad) }
.chk-dot { width: 4px; height: 4px; border-radius: 50%; background: var(--text-faint) }
.chk.bad .chk-dot { background: var(--bad) }
.chk:disabled { opacity: 1 }

/* 代码没跑起来时，芯片区换成一句话：不能还摆着「要过 N 条」的空壳 */
.checks-dead {
  display: inline-flex; align-items: center; gap: 5px;
  margin: 0; font-size: 11.5px; color: var(--text-faint);
}

/* 「这次改动把前面某步弄红了」：只在判定停在更早的步时出现。
   它是一条线索，不是判决——给一个入口，但不把人从正在写的地方拽走 */
.head-earlier { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.he-tag {
  flex: none;
  padding: 1px 7px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--bad) 12%, transparent);
  color: var(--bad);
  font-size: 10.5px;
  font-weight: 700;
}
.he-text { font-size: var(--fs-sm); color: var(--text-dim); line-height: 1.6 }
.he-go {
  border: 0; background: none; padding: 0;
  font: inherit; font-size: var(--fs-sm);
  color: var(--accent); cursor: pointer;
  text-decoration: underline dotted;
}
.he-go:hover { text-decoration-style: solid; }

/* 关卡导览：次要入口，别和通电抢重量 */
.tour {
  display: inline-flex; align-items: center; gap: 5px; flex: none;
  height: 28px; padding: 0 10px;
  border: 1px solid var(--border); border-radius: var(--r-md);
  background: var(--surface); color: var(--text-dim);
  font: inherit; font-size: 11.5px; cursor: pointer;
  transition: color .12s ease, border-color .12s ease, background-color .12s ease;
}
.tour:hover { color: var(--text); border-color: var(--border-2); background: var(--surface-2) }
</style>