<script setup lang="ts">
/**
 * 轻量代码编辑器：语法高亮 + 行号槽 + Tab 缩进 + 自动继承缩进 + 当前行高亮。
 *
 * 高亮的实现方式是「叠层」：真正的输入仍然发生在 textarea 上，
 * 底下垫一层由 highlightCode 生成的 pre 节点，把 textarea 的文字设成透明。
 * 这样输入法、撤销/重做、系统复制粘贴全部保持浏览器原生行为，
 * 同时又能有 token 级着色。代价是两层必须逐像素对齐——所以字体、行高、
 * 内边距、空白处理全部走同一组 CSS 变量，滚动位置也由 textarea 单向驱动。
 *
 * 不引入 monaco / codemirror：关卡代码只有几十行，而重型编辑器会带来 worker、
 * 主题同步和首屏成本；教学场景里「一个页面立刻能打开」比自动补全更值钱。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { highlightCode } from '../lib/highlight'

const props = withDefaults(defineProps<{
  modelValue: string
  readonly?: boolean
  minHeight?: number
  /**
   * 撑满父容器，而不是按 minHeight 长出去。
   *
   * 工作台里编辑器 pane 的高度是可拉的：组件必须自己吃满这块高度、把上下滚动
   * 只交给 textarea 一条。否则外层 .ed-scroll 会因为 minHeight 撑出内容高度，
   * 与 textarea 各长一条垂直滚动条——两条并排，滚轮落在谁身上都不确定。
   */
  fill?: boolean
  /**
   * 需要标出来的行。
   *
   * kind 区分「谁说的」：
   * - `err`（默认）运行时报错真正抛在哪一行 —— 由判题内核的 V8 栈给出，确定；
   * - `warn` 私教推断「这一行可能有问题」 —— 模型的说法，可能不准，所以配色和红不一样，
   *   不能让用户以为编辑器在断言这里一定错了。
   *
   * 只有行号、没有文案：编辑器的叠层只负责「指出位置」，解释放在右下角的浮现层里，
   * 这样不会把气泡塞进代码中间挡住人改。
   */
  marks?: { line: number; kind?: 'err' | 'warn' }[]
  /**
   * 行内报错：和 marks 的区别是「带话」——marks 只指出位置，解释放在右下角；
   * diagnostics 把这句话挂到出错行的行尾，用户改错时眼睛不用在代码和角落之间来回跳。
   *
   * line 是真实文本的行号（1 基）；折叠时由编辑器自己映射到可见行，
   * 被折进块里的行不画，避免行号错位到别的代码上。
   */
  diagnostics?: { line: number; message: string; fix?: string; kind?: 'err' | 'warn' }[]
  /**
   * 整块框选：判据失败但报错位置在用户代码里没抛帧时（断言类的失败都是这样），
   * 精确到行是猜的，精确到「块」是确定的——这一块就是这一步要写的东西。
   * 于是整块描边 + 极淡底，配合右下角那条气泡说话。
   */
  block?: { from: number; to: number } | null
  /**
   * 断点行（1 基）。行号槽点一下就切换，和调试器是同一份数据。
   * 断点不是「标红」：它标的是「执行会停在这里」，所以用行号槽上的圆点而不是整行底色。
   */
  breakpoints?: number[]
  /**
   * 调试器当前暂停的那一行。
   * 和 marks 的区别：marks 是「这一行有问题」，activeLine 是「程序现在站在这里」——
   * 一个是诊断，一个是执行位置，配色也必须不一样，否则人会以为暂停行出错了。
   */
  activeLine?: number | null
  /**
   * 调试悬停取值：当前暂停帧的变量快照。
   * 悬停在一个普通变量名上时优先查这里（零延迟，不走 IPC）；
   * 查不到（属性链、快照没记的名字）才走 hoverEval 求值。
   */
  hoverVars?: { name: string; type: string; value: string }[]
  /**
   * 悬停表达式求值回调（主进程对暂停帧 evaluateOnCallFrame）。
   * 传了它悬停才生效；调试没暂停时上层传 null，悬停自动关闭。
   */
  hoverEval?: ((expr: string) => Promise<{ ok: boolean; value: string; note: string }>) | null
}>(), {
  readonly: false,
  minHeight: 320,
  fill: false,
  marks: () => [],
  diagnostics: () => [],
  block: null,
  breakpoints: () => [],
  activeLine: null,
  hoverVars: () => [],
  hoverEval: null
})

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
  (e: 'run'): void
  /** 请求格式化（Ctrl+Shift+F 或编辑器头那颗按钮）。真正的排版在上层做，编辑器只报「要整理」 */
  (e: 'format'): void
  /** 鼠标进/出「被标出来的那块地方」——收起后的解释靠它重新浮上来 */
  (e: 'hoverFlag', inside: boolean): void
  /** 点了行号槽：这一行的断点该开还是该关，由上层决定 */
  (e: 'toggleBreakpoint', line: number): void
}>()

const ta = ref<HTMLTextAreaElement | null>(null)
const gutter = ref<HTMLElement | null>(null)

/**
 * 内部真值：输入时先写这里再向外 emit。
 * 不能只依赖 props 回写——受控 textarea 每次 input 都重设 value 会打断输入法组合，
 * 也会把光标顶回末尾。只有外部值真的不同时（重置/切关）才同步进来。
 */
const text = ref(props.modelValue)
const scrollTop = ref(0)
const scrollLeft = ref(0)
const caretLine = ref(1)
/** 选区覆盖的整行范围 [首行, 末行]，用于「选中整行」的淡底高亮 */
const selRange = ref<[number, number] | null>(null)

/** 与 textarea 的 13px × 1.65 对齐；挂载后按计算值校正，避免 subpixel 累积偏移 */
const lineH = ref(13 * 1.65)
const padTop = ref(10)
/** 左内边距与等宽字符宽：悬停取值要靠它们把鼠标坐标换算成「第几行第几列」 */
const padLeft = ref(14)
const charW = ref(7.8)

const lineCount = computed(() => Math.max(1, text.value.split('\n').length))

/* ---------------- 代码折叠：块由缩进推导，显示文本与 v-model 严格隔离 ---------------- */

/** 一个可折叠块：start 是首行真实行号（1 基），end 是块末行，count 是会被藏起来的行数 */
interface FoldBlock { start: number; end: number; count: number }

function isBlankLine(line: string) { return line.trim() === '' }

/** 缩进按显示列算：tab 在 tab-size:2 下占 2 列，只数字符数会把 tab 缩进的块判错 */
function indentOf(line: string): number {
  let width = 0
  for (const ch of line) {
    if (ch === ' ') width++
    else if (ch === '\t') width += 2
    else break
  }
  return width
}

/** 一行占的显示列数（tab 展开成 2 列）——折叠标记与报错气泡的横坐标都靠它 */
function displayWidth(line: string): number {
  let width = 0
  for (const ch of line) width += ch === '\t' ? 2 : 1
  return width
}

/**
 * 从缩进推导所有可折叠块。
 *
 * 规则：某行（`class X {` / `function f() {` / `if (...) {` 之类）之后，
 * 连续「缩进比它更深」的行构成它的块；遇到第一个「非空且缩进不深于它」的行就结束，
 * 所以块末行不必是 `}`，收在任意一行都行。空行先跳过：块中间的空行算块内，
 * 末尾的空行不参与末行判定（不把块的尾巴拖进空白里）。
 * 块总行数（首行 + 被盖住的行）至少 2 才折得动；外层扫描会把嵌套块整个包进去，
 * 嵌套块自己也各有一条记录，所以嵌套是天然支持的。
 */
function buildFoldBlocks(lines: string[]): FoldBlock[] {
  const blocks: FoldBlock[] = []
  for (let i = 0; i < lines.length; i++) {
    if (isBlankLine(lines[i])) continue
    const base = indentOf(lines[i])
    let last = i
    for (let j = i + 1; j < lines.length; j++) {
      if (isBlankLine(lines[j])) continue
      if (indentOf(lines[j]) > base) { last = j; continue }
      break
    }
    if (last === i) continue
    blocks.push({ start: i + 1, end: last + 1, count: last - i })
  }
  return blocks
}

const realLines = computed(() => text.value.split('\n'))
const foldBlocks = computed(() => buildFoldBlocks(realLines.value))
const foldByHead = computed(() => {
  const map = new Map<number, FoldBlock>()
  for (const b of foldBlocks.value) map.set(b.start, b)
  return map
})

/**
 * 已经折起来的块首行（真实行号）。
 * 用真实行号而不是显示行号做键：显示行号会随别的块折叠而整体平移，
 * 拿显示行号存状态，折一处就会把另一处的把手串到别的行上。
 */
const foldedLines = ref<number[]>([])
const foldedHeads = computed(() => new Set(foldedLines.value))
/** 折叠态：只要有块折着，textarea 里铺的就不是用户代码，而是「显示文本」 */
const folding = computed(() => foldedLines.value.length > 0)

/** 被折叠块盖住的真实行号（不含首行） */
const hiddenLines = computed(() => {
  const hidden = new Set<number>()
  for (const b of foldBlocks.value) {
    if (!foldedHeads.value.has(b.start)) continue
    for (let n = b.start + 1; n <= b.end; n++) hidden.add(n)
  }
  return hidden
})

/** 显示行：真实行号 + 行文本。未折叠时它就是原文的一比一映射 */
interface DisplayLine { text: string; real: number }

const displayLines = computed<DisplayLine[]>(() => {
  const out: DisplayLine[] = []
  for (let i = 1; i <= realLines.value.length; i++) {
    if (hiddenLines.value.has(i)) continue
    out.push({ text: realLines.value[i - 1], real: i })
  }
  return out
})

/** 真正铺在 textarea 上的文本：折叠时是假文本，只用于显示，任何路径都不回写 v-model */
const shownText = computed(() => (folding.value ? displayLines.value.map((l) => l.text).join('\n') : text.value))

const realToDisplay = computed(() => {
  const map = new Map<number, number>()
  displayLines.value.forEach((l, i) => map.set(l.real, i + 1))
  return map
})
const displayToReal = computed(() => displayLines.value.map((l) => l.real))
const shownLineCount = computed(() => Math.max(1, displayLines.value.length))
const lineNumbers = computed(() => Array.from({ length: shownLineCount.value }, (_, i) => i + 1))

/** 真实行号 → 显示行号；被折起来的行返回 null，所有按行号画的叠层都经过它过滤 */
function displayOf(real: number): number | null {
  return realToDisplay.value.get(real) ?? null
}

interface FoldHandle { real: number; folded: boolean }
const hasFoldTargets = computed(() => foldBlocks.value.length > 0)
/** 每一条显示行一个把手位：有块可折的显示 ▾，折着的显示 ▸，其它留空但占住行高 */
const foldHandles = computed<(FoldHandle | null)[]>(() => displayLines.value.map((l) => {
  if (!foldByHead.value.has(l.real)) return null
  return { real: l.real, folded: foldedHeads.value.has(l.real) }
}))

/**
 * 错误行集合：叠层与行号槽共用，Set 比每行 indexOf 快，也防止重复行号叠两层。
 * 从真实行号映射到显示行号：折叠时第 18 行可能正被折在块里，绝不能按 18 画到别的行上。
 */
const visibleMarks = computed(() => (props.marks ?? []).flatMap((m) => {
  const line = displayOf(m.line)
  return line === null ? [] : [{ line, kind: m.kind }]
}))
const errLines = computed(() => new Set(visibleMarks.value.map((m) => m.line)))
/** 断点行集合：行号槽上画圆点 */
const bpLines = computed(() => new Set((props.breakpoints ?? [])
  .filter((n) => Number.isInteger(n) && n >= 1)
  .flatMap((n) => {
    const line = displayOf(n)
    return line === null ? [] : [line]
  })))
/** 调试暂停行：那一行被折进去时映射不到，就不画（不能按真实行号硬画） */
const activeLineDisplay = computed(() => (props.activeLine ? displayOf(props.activeLine) : null))

/**
 * 块级框选的归一化结果。
 * 起止行都要夹到当前行数内：代码被删短之后，上一次的块不能画到墙外去。
 * 折叠时首/末行被藏起来就整块不画——拿真实行号当显示行号会画到别人身上。
 */
const blockRange = computed(() => {
  const b = props.block
  if (!b) return null
  const max = lineCount.value
  const from = Math.max(1, Math.min(b.from, max))
  const to = Math.max(from, Math.min(b.to, max))
  const dFrom = displayOf(from)
  const dTo = displayOf(to)
  if (dFrom === null || dTo === null) return null
  return { from: dFrom, to: dTo, count: dTo - dFrom + 1, whole: dFrom === 1 && dTo === shownLineCount.value }
})

/**
 * 浮现层该贴在哪一行。
 *
 * 判据说「这里不对」时，说话的气泡最好就在那一行旁边——固定在右下角会让
 * 人还要拿行号去对屏幕。所以把「第一处问题」的行位置算出来交给 slot：
 * 优先精确行（运行时给的），退一步用整块框选的顶行。
 */
const editEl = ref<HTMLElement | null>(null)
const boxH = ref(0)
/** 可视宽度：折叠标记和行尾气泡要把自己夹在编辑器里，不能把右墙算丢 */
const boxW = ref(600)
const asideTop = computed<number | null>(() => {
  const line = visibleMarks.value.length ? Math.min(...visibleMarks.value.map((m) => m.line)) : blockRange.value?.from
  if (!line) return null
  const y = padTop.value + (line - 1) * lineH.value - scrollTop.value + lineH.value
  return Math.max(6, Math.min(y, (boxH.value || 360) - 170))
})
/** 末尾补一个换行：让「最后一行为空」也占住一行高度，否则叠层比 textarea 少一行 */
const highlighted = computed(() => `${highlightCode(shownText.value, 'js')}\n`)

/* ---------------- 折叠标记：跟着折叠块首行画「⋯ 共 N 行已折叠」 ---------------- */

interface FoldMark { line: number; count: number; left: number; top: number }

const foldMarks = computed<FoldMark[]>(() => {
  if (!folding.value) return []
  const W = boxW.value || 600
  const marks: FoldMark[] = []
  for (const b of foldBlocks.value) {
    if (!foldedHeads.value.has(b.start)) continue
    const line = displayOf(b.start)
    if (line === null) continue
    const textLine = displayLines.value[line - 1]?.text ?? ''
    // 从首行最后一个字符之后开始；首行太长时往左收，宁可轻压一点代码也要让标记留在编辑器里
    const left = Math.max(6, Math.min(
      padLeft.value + displayWidth(textLine) * charW.value - scrollLeft.value + 8,
      W - 126
    ))
    marks.push({
      line,
      count: b.count,
      left,
      top: padTop.value + (line - 1) * lineH.value - scrollTop.value
    })
  }
  return marks
})

/* ---------------- 行内报错：行底标记 + 行尾气泡 + 悬停完整说明 ---------------- */

interface DiagItem { real: number; display: number; kind: 'err' | 'warn'; message: string; fix: string; title: string }

/**
 * 可见诊断：line 说的是真实行号。
 * 折叠时只有还能对上的显示行才画——被折进去的行的诊断不画，
 * 否则行号会落到别的可见行上，等于给错的代码标红。
 * 同一行挂多条时只留第一颗气泡：一行只有二十来像素高，叠在一起就全看不清了，
 * 完整信息在 title 与悬停浮层里。
 */
const visibleDiags = computed<DiagItem[]>(() => {
  const seen = new Set<number>()
  const out: DiagItem[] = []
  for (const d of props.diagnostics ?? []) {
    if (!Number.isInteger(d.line) || d.line < 1) continue
    const display = displayOf(d.line)
    if (display === null || seen.has(display)) continue
    seen.add(display)
    const kind: 'err' | 'warn' = d.kind === 'warn' ? 'warn' : 'err'
    const message = String(d.message ?? '')
    const fix = String(d.fix ?? '')
    out.push({ real: d.line, display, kind, message, fix, title: fix ? `${message}\n怎么改：${fix}` : message })
  }
  return out
})

const diagByReal = computed(() => {
  const map = new Map<number, DiagItem>()
  for (const d of visibleDiags.value) map.set(d.real, d)
  return map
})

/** 行底淡红底 + 红色波浪线：复用现有 .ce-band.err；kind 是 warn 时换琥珀色那一套 */
const diagBands = computed(() => visibleDiags.value.map((d) => ({ key: `dg${d.real}`, line: d.display, kind: d.kind })))

interface DiagBadge { real: number; kind: 'err' | 'warn'; message: string; title: string; left: number; top: number; maxW: number }

/**
 * 行尾气泡定位：从该行最后一个字符之后开始，不压住代码；
 * 行太长（行尾已超过可见宽度的 70%）时改成贴编辑器右缘、宽度压到可见宽度的 30% 以内并省略，
 * 否则气泡会整条飘出屏外，等于没提示。完整 message 在 title 和悬停浮层里。
 */
const diagBadges = computed<DiagBadge[]>(() => {
  const W = boxW.value || 600
  const gap = 6
  return visibleDiags.value.map((d) => {
    const textLine = displayLines.value[d.display - 1]?.text ?? ''
    const endX = padLeft.value + displayWidth(textLine) * charW.value - scrollLeft.value
    let left = endX + gap
    let maxW = W - gap - left
    if (endX > W * 0.7) {
      // 长行：先给气泡 30% 的固定上限，再贴右缘；行尾已经顶到右墙时只能落在墙角那点缝里
      maxW = Math.max(48, Math.min(240, Math.floor(W * 0.3)))
      left = Math.max(gap, Math.min(endX + gap, W - gap - maxW))
      maxW = Math.max(48, W - gap - left)
    } else {
      maxW = Math.max(48, Math.min(maxW, 300))
    }
    left = Math.max(4, Math.min(left, W - 40))
    return {
      real: d.real,
      kind: d.kind,
      message: d.message,
      title: d.title,
      left,
      top: padTop.value + (d.display - 1) * lineH.value - scrollTop.value + 2,
      maxW
    }
  })
})

watch(() => props.modelValue, (v) => {
  if (v === text.value) return
  // 外部换了一整段代码（切关/重置）：折叠状态是对着旧代码折的，行号已经对不上，全部作废。
  // 注意这里先清折叠再写 text——否则 watch 回调里 text 一变，displayLines 会拿旧折叠算一帧
  foldedLines.value = []
  hideVarTip()
  hideDiagTip()
  text.value = v
  void nextTick(() => {
    syncCaret()
    // 外部换了一整段代码（切关/重置）时回到顶部，行号与高亮不会停在旧位置
    if (ta.value) {
      ta.value.scrollTop = 0
      ta.value.scrollLeft = 0
      if (!props.readonly) ta.value.setSelectionRange(0, 0)
    }
    syncScroll()
  })
})

watch(lineCount, () => { void nextTick(syncCaret) })
/** 折叠/展开会改显示行数：光标行（行号槽里的高亮）要按新文本重新算 */
watch(shownLineCount, () => { void nextTick(syncCaret) })

// 诊断换了（重新判题）就把旧说明收掉，避免浮层指向已经不存在的那一行
watch(() => props.diagnostics, () => { hideDiagTip() })

function onInput(e: Event) {
  // 折叠态 textarea 是 readonly，正常走不到这里；但这是「假文本外泄」的最近一道门：
  // 真被脚本写入了，也立刻拉回显示文本，并且绝不 emit（假文本外泄就是把用户代码写坏）
  if (folding.value) {
    const el = e.target as HTMLTextAreaElement
    if (el.value !== shownText.value) el.value = shownText.value
    return
  }
  const el = e.target as HTMLTextAreaElement
  text.value = el.value
  emit('update:modelValue', el.value)
  hideVarTip()
  hideDiagTip()
  syncCaret()
}

/** 把新全文写回内部状态，并同步 DOM 光标（Vue 的 patch 在微任务后，先手写避免闪一跳） */
function applyEdit(next: string, start: number, end = start) {
  // 折叠态一律不许改真值：Tab/Enter 的自动缩进在假文本上算出来的 offset 毫无意义
  if (folding.value) return
  const el = ta.value
  if (!el) return
  text.value = next
  emit('update:modelValue', next)
  el.value = next
  el.setSelectionRange(start, end)
  syncCaret()
}

function syncCaret() {
  const el = ta.value
  if (!el) return
  // 折叠态 textarea 里是「显示文本」，光标位置在真实代码里没有含义：
  // 行号槽不画当前行，否则高亮会落在假文本算出来的随便一行上
  if (folding.value) {
    caretLine.value = 0
    selRange.value = null
    return
  }
  const pos = el.selectionStart
  caretLine.value = el.value.slice(0, pos).split('\n').length
  if (el.selectionEnd > el.selectionStart) {
    const start = el.value.slice(0, el.selectionStart).split('\n').length
    const end = el.value.slice(0, el.selectionEnd).split('\n').length
    selRange.value = [start, end]
  } else {
    selRange.value = null
  }
}

/**
 * 把 textarea 的滚动位置同步给「行号槽 + 高亮叠层」。
 * 三者的滚动是分离的：行号和高亮都不是 textarea 的子节点，
 * 只要有一处没跟上，用户看到的行号就会和代码错位（这是叠层方案唯一的坑）。
 */
function syncScroll() {
  const el = ta.value
  if (!el) return
  scrollTop.value = el.scrollTop
  scrollLeft.value = el.scrollLeft
  if (gutter.value) gutter.value.scrollTop = el.scrollTop
  hideVarTip()
  // 报错浮层是贴在某一行的坐标上画的，滚动后坐标系变了；鼠标没动时重定位会像「它自己换了行」，
  // 直接收掉，下次 mousemove 再浮出来（和变量浮层同一套策略）
  hideDiagTip()
}

function onScroll() {
  syncScroll()
}

function onKeydown(e: KeyboardEvent) {
  if (e.isComposing) return
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault()
    emit('run')
    return
  }
  // Ctrl+Shift+F：整理排版。折叠态也放行——格式化本来就会把折叠全部展开
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
    e.preventDefault()
    if (!props.readonly) emit('format')
    return
  }
  if (props.readonly) return
  // 折叠态 textarea 上是只读的显示文本：Tab/Enter 不能在假文本里算缩进，
  // 等用户点一下编辑器（onEditorClick 会先展开再聚焦）再继续写
  if (folding.value) return
  if (e.key === 'Tab') {
    e.preventDefault()
    handleTab(e.shiftKey)
  } else if (e.key === 'Enter') {
    e.preventDefault()
    handleEnter()
  }
}

/**
 * Tab / Shift+Tab。
 * 无选区时 Tab 插两个空格；有选区时按整行缩进，退出时同样整行退格——
 * 块级缩进是写代码最常用的操作，逐字符插入会让用户放弃用 Tab。
 */
function handleTab(shift: boolean) {
  const el = ta.value
  if (!el) return
  const value = text.value
  const start = el.selectionStart
  const end = el.selectionEnd

  if (start === end && !shift) {
    applyEdit(value.slice(0, start) + '  ' + value.slice(start), start + 2)
    return
  }

  const lineStart = value.lastIndexOf('\n', start - 1) + 1
  // 选区终点恰好落在下一行行首时，不该把下一行也算进块里
  const endProbe = end > start && value[end - 1] === '\n' ? end - 1 : end
  let lineEnd = value.indexOf('\n', endProbe)
  if (lineEnd === -1) lineEnd = value.length

  const lines = value.slice(lineStart, lineEnd).split('\n')
  let firstCut = 0
  let totalCut = 0
  const next = lines.map((line, i) => {
    if (!shift) return '  ' + line
    const tabCut = line.startsWith('\t') ? 1 : 0
    const spaceCut = tabCut ? 0 : line.startsWith('  ') ? 2 : line.startsWith(' ') ? 1 : 0
    const cut = tabCut || spaceCut
    if (i === 0) firstCut = cut
    totalCut += cut
    return line.slice(cut)
  }).join('\n')

  const newStart = shift ? Math.max(lineStart, start - firstCut) : start + 2
  const newEnd = shift ? Math.max(newStart, end - totalCut) : end + 2 * lines.length
  applyEdit(value.slice(0, lineStart) + next + value.slice(lineEnd), newStart, newEnd)
}

/**
 * Enter 自动缩进。
 * 三条规则合起来就是写代码的肌肉记忆：继承当前行缩进、开括号后多缩一级、
 * 空的 {} / () / [] 直接把光标夹在中间。不做这些，用户每行都要手敲空格。
 */
function handleEnter() {
  const el = ta.value
  if (!el) return
  const value = text.value
  const start = el.selectionStart
  const end = el.selectionEnd
  const before = value.slice(0, start)
  const after = value.slice(end)
  const lineStart = before.lastIndexOf('\n') + 1
  const lineText = before.slice(lineStart)
  const indent = /^[ \t]*/.exec(lineText)?.[0] ?? ''
  const trimmed = lineText.trimEnd()
  const prevChar = value[start - 1] ?? ''
  const nextChar = value[end] ?? ''
  const closer: Record<string, string> = { '{': '}', '(': ')', '[': ']' }

  let insert = `\n${indent}`
  let caretOffset = insert.length
  if (closer[prevChar] === nextChar) {
    // 光标正夹在一对空括号中间：换行后右括号留在下一行，光标停在缩进后的空行
    insert = `\n${indent}  \n${indent}`
    caretOffset = `\n${indent}  `.length
  } else if (/[{[(]$/.test(trimmed)) {
    insert = `\n${indent}  `
  }
  applyEdit(before + insert + after, start + caretOffset)
}

function focusEditor() {
  if (props.readonly) return
  if (document.activeElement !== ta.value) ta.value?.focus()
}

/* ---------------- 折叠交互：展开/折叠只切换「显示文本」，真值永远不动 ---------------- */

/**
 * 展开全部折叠并回到真实文本。
 *
 * 为什么展开任意一块就把所有块都展开：折叠态下 textarea 里铺的是「假文本」，
 * 只要还留着一块折着，屏幕上就不是「真实文本 + 可编辑」——
 * 这和隔离要求冲突，所以任何一次展开都等于退出折叠态。滚到点击的那块首行，
 * 用户原来的阅读位置不会丢。
 */
function unfoldAll(scrollTo?: number) {
  if (!folding.value) return
  foldedLines.value = []
  hideVarTip()
  hideDiagTip()
  void nextTick(() => {
    syncCaret()
    if (scrollTo) scrollRealLineIntoView(scrollTo)
    else syncScroll()
  })
}

/** 把真实文本的某一行带进视野；已经在视野里就不动滚动，避免展开时视野乱跳 */
function scrollRealLineIntoView(line: number) {
  const el = ta.value
  if (!el) return
  const max = text.value.split('\n').length
  const n = Math.max(1, Math.min(line, max))
  const vh = el.clientHeight
  const top = padTop.value + (n - 1) * lineH.value
  if (top < el.scrollTop || top + lineH.value > el.scrollTop + vh) {
    el.scrollTop = Math.max(0, top - vh / 3)
  }
  syncScroll()
}

/** 点把手：没折的折起来，折着的展开；展开走 unfoldAll（一次性退出折叠态） */
function toggleFold(real: number) {
  hideVarTip()
  hideDiagTip()
  if (foldedHeads.value.has(real)) { unfoldAll(real); return }
  const block = foldByHead.value.get(real)
  if (!block) return
  // 折外层时把里层的折叠标记一并丢掉：里层首行马上会被盖住，
  // 留着它只会在展开外层后突然冒出一个状态不明的 ▸
  foldedLines.value = foldedLines.value
    .filter((n) => n < block.start || n > block.end)
    .concat(real)
    .sort((a, b) => a - b)
  // 折叠后 textarea 的值换成显示文本，焦点还留在里面的话光标会落在假文本上
  if (document.activeElement === ta.value) ta.value?.blur()
  void nextTick(() => {
    syncCaret()
    scrollRealLineIntoView(real)
  })
}

/** 折叠态点编辑器：先在显示文本里记下点的是哪一行，展开后把光标送回真实代码的对应位置 */
function expandAllFromClick(e: MouseEvent) {
  const el = ta.value
  let real = displayToReal.value[0] ?? 1
  let col = 0
  if (el) {
    const r = el.getBoundingClientRect()
    const y = e.clientY - r.top + el.scrollTop - padTop.value
    const display = Math.max(1, Math.min(displayLines.value.length, Math.floor(y / lineH.value) + 1))
    real = displayToReal.value[display - 1] ?? real
    const x = e.clientX - r.left + el.scrollLeft - padLeft.value
    col = Math.max(0, Math.floor(x / charW.value))
  }
  foldedLines.value = []
  hideVarTip()
  hideDiagTip()
  void nextTick(() => {
    const area = ta.value
    if (!area || props.readonly) return
    area.focus()
    setCaretAt(real, col)
  })
}

/** 按真实行号/列号放光标，并把光标行带进视野 */
function setCaretAt(line: number, col: number) {
  const el = ta.value
  if (!el) return
  const lines = text.value.split('\n')
  const n = Math.max(1, Math.min(line, lines.length))
  let offset = 0
  for (let i = 0; i < n - 1; i++) offset += lines[i].length + 1
  const pos = offset + Math.min(Math.max(0, col), lines[n - 1].length)
  el.setSelectionRange(pos, pos)
  const vh = el.clientHeight
  const top = padTop.value + (n - 1) * lineH.value
  if (top < el.scrollTop || top + lineH.value > el.scrollTop + vh) {
    el.scrollTop = Math.max(0, top - vh / 3)
  }
  syncScroll()
  syncCaret()
}

function onEditorClick(e: MouseEvent) {
  if (props.readonly) return
  // 折叠态：「点了没反应」是最不可接受的，直接展开全部再聚焦并把光标落到点击位置
  if (folding.value) { expandAllFromClick(e); return }
  focusEditor()
}

/** 行号槽点击：折叠后行号是「显示文本」的编号，换算回真实行号再交给上层 */
function toggleBreakpointAt(displayLine: number) {
  const real = displayToReal.value[displayLine - 1]
  if (!real) return
  emit('toggleBreakpoint', real)
}

/**
 * 外部要按行号定位/聚焦时，折叠态下先全部展开（显示文本里根本没有那一行），
 * 等 DOM 换回真实文本的下一个微任务再执行原动作。
 */
function withUnfolded(run: () => void) {
  if (!folding.value) { run(); return }
  foldedLines.value = []
  hideVarTip()
  hideDiagTip()
  void nextTick(run)
}

function bandStyle(line: number, count = 1) {
  return {
    top: `${padTop.value + (line - 1) * lineH.value}px`,
    height: `${Math.max(1, count) * lineH.value}px`
  }
}

/**
 * 把光标送到某个 TODO 那一行 —— 左栏「分步」卡片点一下就跳过来。
 * 找不到这个 TODO（比如用户已经把它删了或改写了）就静默不动，
 * 不能因为「讲解跟不上代码」而弹错误打断人。
 */
function focusTodo(todo: string) {
  if (!todo) return
  // 折叠态下 textarea 里是显示文本，indexOf 出来的位置在真实文本里对不上，先展开
  if (folding.value) { withUnfolded(() => focusTodo(todo)); return }
  const el = ta.value
  if (!el) return
  const needle = String(todo)
  const at = text.value.indexOf(needle)
  if (at < 0) return
  const line = text.value.slice(0, at).split('\n').length
  el.focus()
  el.setSelectionRange(at, at + needle.length)
  const viewH = el.clientHeight
  const target = Math.max(0, padTop.value + (line - 1) * lineH.value - viewH / 2)
  el.scrollTop = target
  onScroll()
  caretLine.value = line
}

/**
 * 整段替换（格式化用）。
 *
 * 折叠是按旧文本的行号记的，文本一换就得全部作废——否则「第 12 行折起来了」
 * 会盖上第 12 行新长出来的另一段代码。光标放回原来那一行（夹进新行数内），
 * 滚动位置也保下来：点一下「格式化」，视线不该被甩回文件开头。
 */
function replaceAll(next: string) {
  if (next === text.value) return
  foldedLines.value = []
  hideVarTip()
  hideDiagTip()
  const line = Math.max(1, caretLine.value)
  const oldTop = ta.value?.scrollTop ?? 0
  text.value = next
  emit('update:modelValue', next)
  void nextTick(() => {
    const el = ta.value
    if (!el) { syncCaret(); return }
    const lines = next.split('\n')
    const ln = Math.min(line, lines.length)
    let off = 0
    for (let i = 0; i < ln - 1; i++) off += lines[i].length + 1
    el.value = next
    el.setSelectionRange(off, off)
    el.scrollTop = Math.max(0, Math.min(oldTop, el.scrollHeight - el.clientHeight))
    syncScroll()
    syncCaret()
  })
}

defineExpose({ focusTodo, focusLine, scrollToLine, replaceAll })

/**
 * 只把视野滚到某一行，不抢焦点、不动光标。
 * 「标红了第 18 行」而错误行在屏幕外时，用它把那一行带进视野；
 * 抢焦点会把用户正在写的光标顶走，所以和 focusLine 分开。
 */
function scrollToLine(line: number) {
  if (!Number.isInteger(line) || line < 1) return
  // 显示文本里没有真实行号那一行，先展开全部再滚
  if (folding.value) { withUnfolded(() => scrollToLine(line)); return }
  const el = ta.value
  if (!el) return
  if (line > text.value.split('\n').length) return
  const viewH = el.clientHeight
  const target = Math.max(0, padTop.value + (line - 1) * lineH.value - viewH / 2)
  el.scrollTop = target
  onScroll()
}

/**
 * 把光标送到某个行号（结果面板点「第 6 行」就用这个）。
 * 行号越界（比如那行已经被删掉）就静默不动，不因为「标红的行没了」打断人。
 */
function focusLine(line: number) {
  if (!Number.isInteger(line) || line < 1) return
  // 折叠态下按真实行号放光标会落到假文本上，先展开全部
  if (folding.value) { withUnfolded(() => focusLine(line)); return }
  const el = ta.value
  if (!el) return
  const lines = text.value.split('\n')
  if (line > lines.length) return
  let offset = 0
  for (let i = 0; i < line - 1; i++) offset += lines[i].length + 1
  el.focus()
  el.setSelectionRange(offset, offset)
  const viewH = el.clientHeight
  const target = Math.max(0, padTop.value + (line - 1) * lineH.value - viewH / 2)
  el.scrollTop = target
  onScroll()
  caretLine.value = line
}

onMounted(() => {
  const el = ta.value
  if (el) {
    const cs = getComputedStyle(el)
    const lh = Number.parseFloat(cs.lineHeight)
    const pt = Number.parseFloat(cs.paddingTop)
    const pl = Number.parseFloat(cs.paddingLeft)
    if (Number.isFinite(lh) && lh > 0) lineH.value = lh
    if (Number.isFinite(pt) && pt >= 0) padTop.value = pt
    if (Number.isFinite(pl) && pl >= 0) padLeft.value = pl
    // 等宽字符宽实测：悬停坐标 → 列号全靠它，猜错一个像素就查错变量
    const probe = document.createElement('span')
    probe.textContent = 'MMMMMMMMMM'
    probe.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font:${cs.font}`
    document.body.appendChild(probe)
    const w = probe.getBoundingClientRect().width / 10
    probe.remove()
    if (Number.isFinite(w) && w > 0) charW.value = w
    if (!props.readonly) {
      el.focus()
      // 受控赋值会把光标落在文末，focus 时浏览器会「滚动到光标」——于是编辑器一打开
      // 就停在最后一屏，行号和高亮也跟着错位。教学页面必须从头开始读，这里强制回顶部。
      el.setSelectionRange(0, 0)
    }
    el.scrollTop = 0
    el.scrollLeft = 0
    syncScroll()
  }
  syncCaret()
  // 浮现层要按容器高度把位置夹在编辑器里面，窗口/布局一变就得重算
  if (editEl.value) {
    boxH.value = editEl.value.clientHeight
    boxW.value = editEl.value.clientWidth
    ro = new ResizeObserver(() => {
      boxH.value = editEl.value?.clientHeight ?? 0
      boxW.value = editEl.value?.clientWidth ?? 0
    })
    ro.observe(editEl.value)
  }
})

let ro: ResizeObserver | null = null
onBeforeUnmount(() => { ro?.disconnect() })

/**
 * 鼠标划过时，看它是不是落在「被标出来的那几行」上。
 *
 * 泡泡关掉之后，人可能只是想先把代码看清楚；等他回头想看，多半是把鼠标移到红框上。
 * 所以这里只报「进/出」两种状态，不在每次移动时抛事件。
 *
 * 判断不靠「行号换算」而靠实测叠层矩形：叠层本来就在屏幕上、位置由滚动同步维护，
 * 拿它的 getBoundingClientRect 去比是最不容易差一行的做法（换算要同时踩准
 * 内边距、行高、滚动和边框，任何一处差半像素就会漏掉一行）。
 */
let hoverInside = false
function onPointerMove(e: PointerEvent) {
  const box = editEl.value
  let inside = false
  if (box) {
    const hit = (el: Element) => {
      const r = el.getBoundingClientRect()
      return e.clientY >= r.top && e.clientY <= r.bottom
    }
    const blk = box.querySelector('.ce-block')
    if (blk && hit(blk)) inside = true
    if (!inside) {
      for (const band of box.querySelectorAll('.ce-band.err')) {
        if (hit(band)) { inside = true; break }
      }
    }
  }
  if (inside !== hoverInside) {
    hoverInside = inside
    emit('hoverFlag', inside)
  }
}

/* ---------------- 调试悬停取值：鼠标停在变量上，浮层直接给值 ---------------- */

/** JS 关键字不是变量：悬停在上面不该弹「取不到值」的浮层。this 除外——它有值 */
const KEYWORDS = new Set(['const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while',
  'do', 'break', 'continue', 'new', 'class', 'extends', 'super', 'import', 'export', 'from',
  'typeof', 'instanceof', 'in', 'of', 'delete', 'void', 'switch', 'case', 'default', 'try',
  'catch', 'finally', 'throw', 'await', 'async', 'yield', 'true', 'false', 'null', 'undefined'])

/** 悬停浮层：位置相对编辑器容器，title 是表达式，value 是当前帧里的值 */
const varTip = ref<{ x: number; y: number; below: boolean; title: string; value: string } | null>(null)
/** 悬停防抖 + 竞态序号：鼠标快速划过一串变量时，只有最后一次求值能上屏 */
let tipTimer: ReturnType<typeof setTimeout> | null = null
let tipSeq = 0

function hideVarTip() {
  if (tipTimer) { clearTimeout(tipTimer); tipTimer = null }
  tipSeq++
  varTip.value = null
}

/* ---------------- 行内报错的悬停说明 ---------------- */

/** 报错浮层：内容比变量浮层长（message 可能一整句，还有 fix），位置同样相对编辑器容器 */
const diagTip = ref<{ left: number; top: number; below: boolean; line: number; message: string; fix: string } | null>(null)

function hideDiagTip() {
  diagTip.value = null
}

/**
 * 浮出某一真实行的完整说明。
 * 行号先映射到显示行（折叠后真实行号不能直接用），横向贴着该行尾部收进编辑器内；
 * 太靠顶时翻到行下方，否则说明会被编辑器上沿裁掉。
 */
function showDiagTip(real: number) {
  const d = diagByReal.value.get(real)
  const display = displayOf(real)
  if (!d || display === null) return
  // 已经在显示这一行就不重复摆位，免得鼠标每动一像素都重建对象
  if (diagTip.value?.line === real) return
  hideVarTip()
  const W = boxW.value || 600
  const lineTop = padTop.value + (display - 1) * lineH.value - scrollTop.value
  const below = lineTop < 70
  const endX = padLeft.value + displayWidth(displayLines.value[display - 1]?.text ?? '') * charW.value - scrollLeft.value
  diagTip.value = {
    left: Math.max(150, Math.min(W - 150, endX + 30)),
    top: below ? lineTop + lineH.value + 6 : lineTop - 4,
    below,
    line: real,
    message: d.message,
    fix: d.fix
  }
}

/** 鼠标停在第 displayLine 个显示行上：有诊断就浮说明，返回是否命中（命中时不再弹取值浮层） */
function hoverDiagAt(displayLine: number): boolean {
  const real = displayToReal.value[displayLine - 1]
  if (!real || !diagByReal.value.has(real)) {
    hideDiagTip()
    return false
  }
  showDiagTip(real)
  return true
}

/**
 * 把「行内的显示列」换算成「字符串下标」。
 * tab 按编辑器的 tab-size:2 展开成 2 列——不处理它，含 tab 的行会查错列。
 */
function colToIndex(line: string, col: number): number {
  let width = 0
  for (let i = 0; i < line.length; i++) {
    if (width >= col) return i
    width += line[i] === '\t' ? 2 : 1
  }
  return line.length
}

/** 鼠标下是不是一个可求值的表达式：标识符或属性链（loop.macros），拒绝函数调用 */
const EXPR_RE = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/

/**
 * 鼠标下的表达式：由光标位置向两侧扩到标识符边界，再向左吃掉 `.属性` 链。
 * 等宽字体是坐标换算的前提——字体、内边距在挂载时实测，不靠猜。
 */
function tokenAt(lineNo: number, col: number): string | null {
  const line = (text.value.split('\n')[lineNo] ?? '')
  const at = colToIndex(line, col)
  const isWord = (ch: string | undefined) => !!ch && /[\w$]/.test(ch)
  if (!isWord(line[at])) return null
  let s = at
  let e = at
  while (s > 0 && isWord(line[s - 1])) s--
  while (e < line.length - 1 && isWord(line[e + 1])) e++
  // 向左扩展属性链：loop.macros → 光标在 macros 上时整个链一起求值
  while (s >= 2 && line[s - 1] === '.' && isWord(line[s - 2])) {
    s -= 2
    while (s > 0 && isWord(line[s - 1])) s--
  }
  const token = line.slice(s, e + 1)
  if (!EXPR_RE.test(token) || KEYWORDS.has(token)) return null
  return token
}

function onTaMouseMove(e: MouseEvent) {
  const el = ta.value
  // 既没有行内诊断、也没有取值悬停能力时（普通写代码的常态），连坐标都不用换算，
  // 保持原来的廉价路径；这条能力全是可选 prop 带来的，不传就不该有额外开销
  if (!el || (!visibleDiags.value.length && !props.hoverEval && !props.hoverVars.length)) return
  const r = el.getBoundingClientRect()
  const y = e.clientY - r.top + el.scrollTop - padTop.value
  // 悬停在哪一行，就把那一行的报错说明浮出来（折叠态下显示行也能映射回真实行）
  const hasDiag = hoverDiagAt(Math.floor(y / lineH.value) + 1)
  // 折叠态 textarea 里是显示文本，列号/变量名和真实代码对不上，取值悬停整段关掉；
  // 有报错说明时也优先让说明上屏，两层浮层叠在一起就都读不清了
  const enabled = !folding.value && (props.hoverEval || props.hoverVars.length)
  if (!enabled || hasDiag) { hideVarTip(); return }
  const x = e.clientX - r.left + el.scrollLeft - padLeft.value
  const lineNo = Math.floor(y / lineH.value)
  // floor 不是 round：字符正中央（n.5 个字宽）round 会跳到下一列，
  // 单字符变量（参数 n）就永远悬停不中（实测踩过）
  const col = Math.floor(x / charW.value)
  const token = tokenAt(lineNo, col)
  if (tipTimer) { clearTimeout(tipTimer); tipTimer = null }
  if (!token) { hideVarTip(); return }
  // 挪到新 token 上：旧浮层立刻收掉（DevTools 同款行为），不等新值回来再换——
  // 否则取值慢的时候，鼠标已经移走了旧值还挂在屏幕上
  if (varTip.value && varTip.value.title !== token) varTip.value = null
  const mx = e.clientX - r.left
  const my = e.clientY - r.top
  tipTimer = setTimeout(() => { void resolveTip(token, mx, my) }, 140)
}

/** 先查快照（零延迟），查不到再走主进程求值；序号防竞态，旧响应不上屏 */
async function resolveTip(token: string, mx: number, my: number) {
  const seq = ++tipSeq
  const snap = props.hoverVars.find((v) => v.name === token)
  if (snap) {
    showTip(token, snap.value, mx, my)
    return
  }
  if (!props.hoverEval) return
  try {
    const r = await props.hoverEval(token)
    if (seq !== tipSeq) return
    if (r?.ok && r.value) showTip(token, r.value, mx, my)
    else hideVarTip()
  } catch {
    if (seq === tipSeq) hideVarTip()
  }
}

function showTip(token: string, value: string, mx: number, my: number) {
  const box = editEl.value
  if (!box) return
  // 贴在鼠标上方；靠顶时翻到下面，靠右时往回收，浮层不出编辑器
  const w = box.clientWidth
  const below = my < 90
  varTip.value = {
    x: Math.max(60, Math.min(mx, w - 60)),
    y: below ? my + 18 : my - 8,
    below,
    title: token,
    value
  }
}

function onTaMouseLeave() {
  hideVarTip()
  hideDiagTip()
}

// 悬停能力没了（调试结束 / 没停在帧上）时，浮层必须跟着收——
// 否则鼠标没再动过，上一次的旧值就一直挂在屏幕上（实测踩过）
watch(() => [props.hoverEval, props.hoverVars.length], () => { hideVarTip() })
</script>

<template>
  <div class="ce" :class="{ 'is-ro': readonly, fill }" :style="{ '--ce-lh': `${lineH}px` }">
    <!-- 行号槽：独立滚动容器，滚动位置由 textarea 的 scroll 事件驱动。
         也是断点槽：点一下行号 = 在这一行设/取消断点（调试器那一侧的数据源） -->
    <div ref="gutter" class="ce-gutter">
      <div class="ce-gutinner">
        <div class="ce-lns">
          <span
            v-for="n in lineNumbers" :key="n" class="ce-ln"
            :class="{ cur: n === caretLine, err: errLines.has(n), bp: bpLines.has(n), act: n === activeLineDisplay }"
            :title="bpLines.has(n) ? '点一下取消断点' : '点一下在这一行设断点'"
            @click.stop="toggleBreakpointAt(n)"
          >{{ n }}</span>
        </div>
        <!-- 折叠把手列：和行号放在同一个滚动内容里（同一个 scrollTop、同一个行高变量），
             绝不各自滚动——两边只要差一行，把手就会指到别的代码上 -->
        <div v-if="hasFoldTargets" class="ce-folds">
          <span
            v-for="(h, i) in foldHandles" :key="'fh' + i" class="ce-fh"
            :class="{ has: !!h, folded: h?.folded }"
            :title="h ? (h.folded ? '展开这一段' : '折叠这一段') : ''"
            @click.stop="h && toggleFold(h.real)"
          >{{ h ? (h.folded ? '▸' : '▾') : '' }}</span>
        </div>
      </div>
    </div>

    <div ref="editEl" class="ce-edit" @click="onEditorClick" @pointermove="onPointerMove">
      <!-- 行高亮叠层 + 语法高亮叠层：都在 textarea 下面，纯视觉、不接管鼠标事件 -->
      <div class="ce-overlay" aria-hidden="true">
        <div class="ce-bands" :style="{ transform: `translateY(${-scrollTop}px)` }">
          <span v-if="selRange" class="ce-band sel" :style="bandStyle(selRange[0], selRange[1] - selRange[0] + 1)" />
          <!-- 整块框选画在行标记下面：它说的是「这一块还没接通」，比单行的红轻一档 -->
          <span
            v-if="blockRange"
            class="ce-block" :class="{ whole: blockRange.whole }"
            :style="bandStyle(blockRange.from, blockRange.count)"
          />
          <span v-for="m in visibleMarks" :key="'mk' + m.line + (m.kind ?? 'err')" class="ce-band" :class="m.kind === 'warn' ? 'warn' : 'err'" :style="bandStyle(m.line)" />
          <!-- 行内报错：淡红底 + 行底波浪线复用 .ce-band.err；行尾气泡另画在 marklayer 里 -->
          <span v-for="d in diagBands" :key="d.key" class="ce-band" :class="d.kind === 'warn' ? 'warn' : 'err'" :style="bandStyle(d.line)" />
          <!-- 折叠态没有「当前行」可言（光标在假文本里），不画光标行底 -->
          <span v-if="!folding" class="ce-band cur" :style="bandStyle(caretLine)" />
          <!-- 调试暂停行画在最后：它比光标行更「当下」，不能被盖住 -->
          <span v-if="activeLineDisplay" class="ce-band act" :style="bandStyle(activeLineDisplay)" />
        </div>
        <pre
          class="ce-hl"
          :style="{ transform: `translate(${-scrollLeft}px, ${-scrollTop}px)`, minHeight: fill ? undefined : `${minHeight}px` }"
          v-html="highlighted"
        />
      </div>
      <textarea
        ref="ta"
        class="ce-ta"
        :value="shownText"
        :readonly="readonly || folding"
        :style="fill ? undefined : { minHeight: `${minHeight}px` }"
        spellcheck="false"
        autocapitalize="off"
        autocomplete="off"
        wrap="off"
        aria-label="代码编辑器"
        @input="onInput"
        @scroll="onScroll"
        @keydown="onKeydown"
        @click="syncCaret"
        @keyup="syncCaret"
        @select="syncCaret"
        @focus="syncCaret"
        @mousemove="onTaMouseMove"
        @mouseleave="onTaMouseLeave"
      />
      <!-- 折叠标记与行内报错气泡：必须画在 textarea 之上（叠层在 textarea 下面会被它盖住），
           整层不接鼠标事件，只有气泡自己开 pointer-events 用来悬停出完整说明 -->
      <div class="ce-marklayer">
        <span
          v-for="m in foldMarks" :key="'fm' + m.line" class="ce-foldmark"
          :style="{ left: `${m.left}px`, top: `${m.top}px` }"
        >⋯ 共 {{ m.count }} 行已折叠</span>
        <span
          v-for="b in diagBadges" :key="'dg' + b.real" class="ce-diag"
          :class="{ warn: b.kind === 'warn' }"
          :style="{ left: `${b.left}px`, top: `${b.top}px`, maxWidth: `${b.maxW}px` }"
          :title="b.title"
          @mouseenter="showDiagTip(b.real)"
          @mouseleave="hideDiagTip()"
          @click.stop
        >{{ b.message }}</span>
      </div>
      <!-- 悬停取值浮层：调试暂停时，鼠标下的变量/属性链直接浮出当前值 -->
      <div v-if="varTip" class="ce-vartip" :class="{ below: varTip.below }" :style="{ left: `${varTip.x}px`, top: `${varTip.y}px` }">
        <span class="vt-name">{{ varTip.title }}</span>
        <span class="vt-sep">:</span>
        <span class="vt-val">{{ varTip.value }}</span>
      </div>
      <!-- 行内报错的完整说明：message + 可选的「怎么改」 -->
      <div v-if="diagTip" class="ce-vartip ce-diagtip" :class="{ below: diagTip.below }" :style="{ left: `${diagTip.left}px`, top: `${diagTip.top}px` }">
        <div class="dt-msg">{{ diagTip.message }}</div>
        <div v-if="diagTip.fix" class="dt-fix">怎么改：{{ diagTip.fix }}</div>
      </div>
      <!-- 浮现层：脱离布局流，浮在编辑器右下角。判据的结论从这里说话，不挤占代码的宽度 -->
      <div class="ce-aside"><slot name="aside" :top="asideTop" /></div>
    </div>
  </div>
</template>

<style scoped>
.ce {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: stretch;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  overflow: hidden;
  transition: border-color var(--dur-fast), box-shadow var(--dur-fast), background-color var(--dur-fast);
}
.ce:focus-within { border-color: var(--accent); box-shadow: var(--ring-soft) }
.ce.is-ro { background: var(--surface-2); border-color: var(--border) }
/* 撑满模式：由父容器定高，内部 textarea 独占滚动。
   resize 必须关掉——拖高 textarea 会让内容长出容器，外层再补一条滚动条，两条又回来了 */
.ce.fill { height: 100%; min-height: 0 }
.ce.fill .ce-ta { resize: none; min-height: 0 }
.ce.fill .ce-hl { min-height: 0 }

.ce-gutter {
  overflow: hidden;
  background: color-mix(in oklab, var(--surface-2) 82%, var(--surface));
  border-right: 1px solid var(--border);
  user-select: none;
}
.ce-gutinner { display: flex; align-items: flex-start }
.ce-lns { padding: 10px 0; min-width: 48px; flex: 0 0 auto }
/* 折叠把手列：行高和行号槽共用 --ce-lh、上内边距同为 10px，
   并且和行号放在同一个滚动内容里，所以 .ce-gutter.scrollTop 一动两边一起动，不会错行 */
.ce-folds { flex: 0 0 14px; width: 14px; padding: 10px 0 }
.ce-fh {
  display: block;
  height: var(--ce-lh);
  line-height: var(--ce-lh);
  text-align: center;
  font-size: 11px;
  color: var(--text-faint);
  cursor: default;
  transition: color var(--dur-fast), background-color var(--dur-fast);
}
.ce-fh.has { cursor: pointer; color: var(--text-dim) }
.ce-fh.has:hover { color: var(--accent-2); background: color-mix(in oklab, var(--text) 5%, transparent) }
.ce-fh.folded { color: var(--accent-2) }
.ce-ln {
  display: block;
  height: var(--ce-lh);
  line-height: var(--ce-lh);
  padding: 0 12px 0 14px;
  text-align: right;
  font-family: ui-monospace, Consolas, "Cascadia Mono", monospace;
  font-size: 12px;
  color: var(--text-faint);
  font-variant-numeric: tabular-nums;
  transition: color var(--dur-fast), background-color var(--dur-fast);
  position: relative;
  cursor: pointer;
}
.ce-ln:hover { color: var(--text-dim); background: color-mix(in oklab, var(--text) 5%, transparent) }
/* 断点：一个红点，贴在行号左边。用点不用底色，因为「会停在这里」和「这行有错」是两件事 */
.ce-ln.bp::after {
  content: '';
  position: absolute; left: 4px; top: 50%; width: 7px; height: 7px;
  margin-top: -3.5px; border-radius: 50%;
  background: var(--bad);
}
/* 暂停行：行号变琥珀色 + 底色，和光标行（淡蓝）区分得开 */
.ce-ln.act { color: var(--warn); font-weight: 700; background: color-mix(in oklab, var(--warn) 14%, transparent) }
.ce-ln.cur { color: var(--accent-2); background: color-mix(in oklab, var(--accent) 9%, transparent) }
.ce-ln.act.cur { background: color-mix(in oklab, var(--warn) 16%, transparent) }
.ce-ln.err { color: var(--bad); font-weight: 600 }
.ce.is-ro .ce-ln.cur { color: var(--text-dim); background: transparent }
.ce.is-ro .ce-band.cur { background: transparent }

.ce-edit { position: relative; min-width: 0; display: flex; flex-direction: column }
.ce-overlay { position: absolute; inset: 0; overflow: hidden; pointer-events: none }
.ce-bands { position: absolute; top: 0; left: 0; right: 0 }
.ce-band { position: absolute; left: 0; right: 0; display: block; border-radius: 2px }
.ce-band.cur { background: color-mix(in oklab, var(--accent) 7%, transparent) }
.ce-band.sel { background: color-mix(in oklab, var(--accent) 4%, transparent) }
/* 调试暂停行：琥珀色底 + 左侧实心条，把「现在站在这里」和光标行分开 */
.ce-band.act {
  background: color-mix(in oklab, var(--warn) 15%, transparent);
  box-shadow: inset 2px 0 0 var(--warn);
}
/* 出错行：淡红底 + 左缘实条。用 --bad 的半透明混合而不是纯色，
   叠在语法高亮上不盖住 token 颜色（叠层在 textarea 下面，文字仍是高亮层的） */
.ce-band.err {
  background: color-mix(in oklab, var(--bad) 12%, transparent);
  box-shadow: inset 2px 0 0 var(--bad);
  /* 行底一道红波浪：IDE 里「这里有错」最省字的说法。SVG 平铺成波浪线，
     贴在行底部 4px，不压住文字（svg 里的 stroke 只占这条带） */
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='8' height='4'%3E%3Cpath d='M0 3 Q2 0.6 4 2 T8 2' fill='none' stroke='%23e5484d' stroke-width='1.2' stroke-linecap='round'/%3E%3C/svg%3E");
  background-repeat: repeat-x;
  background-position: left bottom -1px;
  background-size: 8px 4px;
}
/* 整块框选：这一步要写的那一整块。线条比单行细一档、底色更淡，
   因为它说的是「范围」而不是「这里一定有错」 */
.ce-block {
  position: absolute;
  left: 0;
  right: 0;
  display: block;
  border-radius: 3px;
  background: color-mix(in oklab, var(--bad) 5%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--bad) 22%, transparent);
  pointer-events: none;
}
/* 整份代码都要重写时（比如整个函数就一行），框里外没区别，只留左缘一条 */
.ce-block.whole {
  background: color-mix(in oklab, var(--bad) 3%, transparent);
  box-shadow: inset 2px 0 0 color-mix(in oklab, var(--bad) 45%, transparent);
}

/* 折叠标记 / 行尾报错气泡层：必须浮在 textarea 之上（下面的叠层会被 textarea 盖住）。
   坐标里已经带了 scrollTop/scrollLeft，所以跟着 textarea 一起走，不需要再 transform */
.ce-marklayer {
  position: absolute;
  inset: 0;
  z-index: 4;
  overflow: hidden;
  pointer-events: none;
}
/* 折叠后那一行末尾的淡色标记：「⋯ 共 N 行已折叠」 */
.ce-foldmark {
  position: absolute;
  font-family: ui-monospace, Consolas, "Cascadia Mono", monospace;
  font-size: 11.5px;
  line-height: calc(var(--ce-lh) - 2px);
  padding: 0 4px;
  border-radius: 3px;
  color: color-mix(in oklab, var(--text-faint) 85%, transparent);
  background: color-mix(in oklab, var(--surface) 72%, transparent);
  white-space: nowrap;
  pointer-events: none;
}
/* 行尾气泡：单行显示，超出宽度用省略号裁掉；title 与悬停浮层给全文 */
.ce-diag {
  position: absolute;
  box-sizing: border-box;
  height: calc(var(--ce-lh) - 4px);
  line-height: calc(var(--ce-lh) - 6px);
  padding: 0 6px;
  border-radius: 4px;
  border: 1px solid color-mix(in oklab, var(--bad) 42%, transparent);
  background: color-mix(in oklab, var(--bad) 16%, var(--surface));
  color: color-mix(in oklab, var(--bad) 88%, var(--text));
  font-family: ui-monospace, Consolas, "Cascadia Mono", monospace;
  font-size: 11px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: auto;
  cursor: help;
  box-shadow: 0 1px 4px rgb(0 0 0 / 12%);
}
/* warn 类诊断用琥珀色：和「内核确认抛错」的红分开，别把猜测包装成事实 */
.ce-diag.warn {
  border-color: color-mix(in oklab, var(--warn, #d08700) 46%, transparent);
  background: color-mix(in oklab, var(--warn, #d08700) 15%, var(--surface));
  color: color-mix(in oklab, var(--warn, #d08700) 90%, var(--text));
}

.ce-aside {
  position: absolute;
  inset: 0;
  z-index: 3;
  /* 这一层只是「浮起来」的坐标系，本身不能挡住输入；里面的气泡自己收鼠标事件 */
  pointer-events: none;
}
.ce-aside:empty { display: none }
/* 私教推断的行：琥珀色 + 虚线左缘。故意和上面那条红分开——
   「内核说这里抛错了」和「模型觉得这行可能有问题」不是同一句话，
   用同一种红色等于把猜测包装成了事实。 */
.ce-band.warn {
  background: color-mix(in oklab, var(--warn, #d08700) 11%, transparent);
  box-shadow: inset 2px 0 0 color-mix(in oklab, var(--warn, #d08700) 65%, transparent);
  border-left: 1px dashed color-mix(in oklab, var(--warn, #d08700) 70%, transparent);
}

/* 高亮层：与 textarea 的字号/行高/内边距/空白完全一致，否则会错行 */
.ce-hl {
  position: absolute;
  top: 0;
  left: 0;
  margin: 0;
  padding: 10px 14px;
  font-family: ui-monospace, Consolas, "Cascadia Mono", monospace;
  font-size: 13px;
  line-height: 1.65;
  tab-size: 2;
  white-space: pre;
  color: var(--text);
  will-change: transform;
}

.ce-ta {
  position: relative;
  display: block;
  width: 100%;
  flex: 1 1 auto;
  padding: 10px 14px;
  border: 0;
  background: transparent;
  /* 文字透明、光标保留：看到的是下面那层高亮，操作的仍是 textarea */
  color: transparent;
  caret-color: var(--accent);
  font-family: ui-monospace, Consolas, "Cascadia Mono", monospace;
  font-size: 13px;
  line-height: 1.65;
  tab-size: 2;
  white-space: pre;
  resize: vertical;
  outline: none;
  overflow: auto;
}
.ce-ta::selection { background: color-mix(in oklab, var(--accent) 26%, transparent); color: transparent }
.ce.is-ro .ce-ta { caret-color: transparent; cursor: default }

/* 悬停取值浮层：贴着鼠标上方，配色跟浏览器调试器的值提示同一套语义 */
.ce-vartip {
  position: absolute;
  z-index: 5;
  transform: translate(-50%, -100%);
  max-width: min(420px, 90%);
  padding: 5px 10px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--surface);
  box-shadow: 0 6px 18px rgb(0 0 0 / 18%);
  font-family: ui-monospace, Consolas, "Cascadia Mono", monospace;
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-all;
  pointer-events: none;
}
/* 靠顶翻转：showTip 里已经把 y 翻到鼠标下方，这里去掉向上的位移 */
.ce-vartip.below { transform: translate(-50%, 0) }
.ce-vartip .vt-name { color: var(--accent-2); font-weight: 600 }
.ce-vartip .vt-sep { color: var(--text-faint); margin: 0 4px }
.ce-vartip .vt-val { color: var(--text) }

/* 行内报错的完整说明：比取值浮层宽一点、按句子换行，fix 单独起一行 */
.ce-diagtip {
  max-width: min(440px, 88%);
  font-family: inherit;
  white-space: normal;
  word-break: break-word;
}
.ce-diagtip .dt-msg { color: var(--text) }
.ce-diagtip .dt-fix { margin-top: 4px; color: var(--text-dim) }
</style>