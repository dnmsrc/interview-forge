/**
 * 用户代码的诊断层：把「跑不起来」翻译成「哪一行、为什么、怎么改」。
 *
 * 为什么要有这一层，而不是把 V8 的原话直接摆给用户：
 * V8 的报错是写给引擎作者看的——`Invalid or unexpected token`、`level-code.js:3`。
 * 它只说「这里有个字符我不认」，说不出「那是中文逗号，换成半角」；
 * 只说「missing ) after argument list」，说不出「第 12 行那个 console.log 少了个右括号」。
 * 手写关卡的代码只有几十行，错也集中在少数几类，所以值得把每一类都讲成人话：
 * 位置精确到行列、原因讲到「为什么引擎会这么理解」、修法具体到「把 A 换成 B」。
 *
 * 两类提示刻意分开，不混在一句里（混着说的后果是人分不清「我写错了」和「我没写到」）：
 *   - 这一层只管「代码本身有问题」：语法错、运行时抛错、以及「语法没错但写法不是你想的」；
 *   - 「还不满足题目要求」由判据负责：check 的名字（规格）+ 断言的期望/实际（事实）+ 作者写的 diag（病因）。
 *
 * 纯 ESM、零依赖：主进程要 import 它（判题在主进程），scripts/qa 的关卡自检也要，
 * 后者不能碰 electron。
 */

/** 中文输入法/复制粘贴带过来的全角标点：代码里出现就一定编译不过 */
const FULLWIDTH = new Map([
  ['，', [',', '逗号']],
  ['、', [',', '顿号']],
  ['；', [';', '分号']],
  ['：', [':', '冒号']],
  ['（', ['(', '左圆括号']],
  ['）', [')', '右圆括号']],
  ['［', ['[', '左方括号']],
  ['］', [']', '右方括号']],
  ['｛', ['{', '左花括号']],
  ['｝', ['}', '右花括号']],
  ['【', ['[', '左方括号']],
  ['】', [']', '右方括号']],
  ['“', ['"', '双引号']],
  ['”', ['"', '双引号']],
  ['‘', ["'", '单引号']],
  ['’', ["'", '单引号']],
  ['！', ['!', '感叹号']],
  ['？', ['?', '问号']],
  ['＝', ['=', '等号']],
  ['＋', ['+', '加号']],
  ['－', ['-', '减号']],
  ['＊', ['*', '乘号']],
  ['／', ['/', '斜杠']],
  ['＜', ['<', '小于号']],
  ['＞', ['>', '大于号']],
  ['．', ['.', '句点']],
  ['　', [' ', '全角空格']]
])

const PAIR = { '(': ')', '[': ']', '{': '}' }
const CLOSE = { ')': '(', ']': '[', '}': '{' }

/** 允许后面出现正则字面量的前一个 token（否则 `/` 一律按除号理解） */
const REGEX_AFTER = new Set(['(', '[', '{', ',', ';', '=', ':', '!', '&', '|', '?', '+', '-', '*', '%', '<', '>', '~', '^', '}', ''])
const REGEX_AFTER_WORD = new Set(['return', 'case', 'typeof', 'in', 'of', 'delete', 'void', 'throw', 'else'])

const isIdentStart = (ch) => /[A-Za-z_$]/.test(ch)
const isIdentPart = (ch) => /[\w$]/.test(ch)

function linesOf(code) {
  return String(code ?? '').split('\n')
}

/** 出错那一行的原文；超长截断，气泡里放不下整行 */
function snippetOf(code, line) {
  if (!line || line < 1) return ''
  const text = linesOf(code)[line - 1] ?? ''
  const trimmed = text.replace(/[ \t]+$/g, '')
  return trimmed.length > 140 ? trimmed.slice(0, 140) + '…' : trimmed
}

/**
 * 从错误栈里取「第一帧属于哪个文件、第几行第几列」。
 *
 * 栈顶帧是真正抛错的地方：用户代码里抛的（含语法错误）第一帧是 level-code.js，
 * 测试文件里抛的第一帧是 level-tests.js。两者必须分开——后者是内容作者写坏了，
 * 不能反过来教用户改自己的代码。
 */
function firstFrame(stack) {
  for (const text of String(stack ?? '').split('\n')) {
    // 帧有两种形状：`    at level-code.js:10:10` 和语法错误的 `level-code.js:3`（没有 at）
    const m = /((?:[\w.-]+\/)*[\w.-]+\.js):(\d+)(?::(\d+))?/.exec(text)
    if (!m) continue
    return {
      file: m[1],
      line: Number(m[2]),
      col: m[3] ? Number(m[3]) : undefined
    }
  }
  return null
}

/**
 * 扫一遍源码，找出「编译不过」但 V8 说不清的原因。
 *
 * 不引解析器：手写关卡只有几十行，需要稳住的是「括号配平 + 引号闭合 + 中文标点」
 * 这三类，它们占了真实错误的绝大多数。字符串、模板、注释、正则都跳过——
 * 里面的中文和括号是合法的，把它们当错报出来比不报更糟。
 */
export function scanSyntax(code) {
  const src = String(code ?? '')
  const issues = []
  const open = []
  let fnPending = false
  let i = 0
  let line = 1
  let col = 1
  let prev = ''
  let prevWord = ''

  const consume = (end) => {
    for (let k = i; k < end; k++) {
      if (src[k] === '\n') { line++; col = 1 } else col++
    }
    i = end
  }

  /** 引号从哪里开始、到哪里结束；-1 表示直到末尾都没闭合 */
  const readQuoted = (start, quote) => {
    let k = start + 1
    while (k < src.length) {
      const c = src[k]
      if (c === '\\') { k += 2; continue }
      if (quote !== '`' && c === '\n') return -1
      if (c === quote) return k + 1
      k++
    }
    return -1
  }

  const readRegex = (start) => {
    let k = start + 1
    let inClass = false
    while (k < src.length) {
      const c = src[k]
      if (c === '\\') { k += 2; continue }
      if (c === '\n') return -1
      if (c === '[') inClass = true
      else if (c === ']') inClass = false
      else if (c === '/' && !inClass) return k + 1
      k++
    }
    return -1
  }

  const handleWord = (word, wLine, wCol) => {
    if (word === 'function') { fnPending = true; return }
    // 只在「连一层块都没进」时报 return：块里的 return 有可能是类方法/对象方法，
    // 那种情况误报的代价（教人去改一行本来对的代码）比漏报大得多，交给 V8 的消息兜底。
    if (word === 'return' && open.length === 0) {
      issues.push({ kind: 'illegal-return', line: wLine, col: wCol })
      return
    }
    if (word === 'export' || word === 'import') {
      issues.push({ kind: 'module-syntax', word, line: wLine, col: wCol })
    }
  }

  while (i < src.length) {
    const ch = src[i]

    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2)
      if (end < 0) { issues.push({ kind: 'unclosed-comment', line, col }); break }
      consume(end + 2)
      prev = ''
      prevWord = ''
      continue
    }
    if (ch === '/' && src[i + 1] === '/') {
      const end = src.indexOf('\n', i + 2)
      consume(end < 0 ? src.length : end)
      prev = ''
      prevWord = ''
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const end = readQuoted(i, ch)
      if (end < 0) { issues.push({ kind: 'unterminated-string', line, col, quote: ch }); break }
      consume(end)
      prev = 'x'
      prevWord = ''
      continue
    }
    if (ch === '/' && (REGEX_AFTER.has(prev) || REGEX_AFTER_WORD.has(prevWord))) {
      const end = readRegex(i)
      if (end > 0) { consume(end); prev = 'x'; prevWord = ''; continue }
    }

    if (isIdentStart(ch)) {
      const wLine = line
      const wCol = col
      const start = i
      while (i < src.length && isIdentPart(src[i])) { i++; col++ }
      const word = src.slice(start, i)
      handleWord(word, wLine, wCol)
      prev = 'x'
      prevWord = word
      continue
    }

    if (ch === '(' || ch === '[' || ch === '{') {
      open.push({ ch, line, col, fn: ch === '{' ? fnPending : undefined })
      if (ch === '{') fnPending = false
      i++; col++
      prev = ch
      prevWord = ''
      continue
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      const want = CLOSE[ch]
      let k = open.length - 1
      while (k >= 0 && open[k].ch !== want) k--
      if (k < 0) issues.push({ kind: 'unmatched-close', ch, line, col, expect: want })
      else open.length = k
      i++; col++
      prev = ch
      prevWord = ''
      continue
    }
    if (ch === '=' && src[i + 1] === '>') {
      fnPending = true
      i += 2; col += 2
      prev = '>'
      prevWord = ''
      continue
    }

    const fw = FULLWIDTH.get(ch)
    if (fw) issues.push({ kind: 'fullwidth', ch, ascii: fw[0], name: fw[1], line, col })

    if (ch === '\n') { line++; col = 1; i++ } else { i++; col++ }
    if (ch !== ' ' && ch !== '\t' && ch !== '\n' && ch !== '\r') { prev = ch; prevWord = '' }
  }

  // 没闭合的开括号：从最内层往外报，最内层才是「这次漏写的那个」
  for (let k = open.length - 1; k >= 0; k--) {
    const o = open[k]
    issues.push({ kind: 'unclosed', ch: o.ch, expect: PAIR[o.ch], line: o.line, col: o.col })
  }

  return issues
}

/** 顶层重复声明：函数、const、class 同名两次，V8 只会在第二处说「已声明」（不说第一处在哪） */
function scanDecls(code) {
  const seen = new Map()
  const out = []
  linesOf(code).forEach((text, idx) => {
    const m = /^(?:export\s+)?(const|let|var|class|function)\s+([A-Za-z_$][\w$]*)/.exec(text)
    if (!m) return
    const name = m[2]
    if (seen.has(name)) out.push({ kind: 'dup-decl', line: idx + 1, name, first: seen.get(name) })
    else seen.set(name, idx + 1)
  })
  return out
}

/**
 * 扫出来的问题按「谁会先炸」排序：中文标点、未闭合引号、多出来的括号最先，
 * 然后是漏写的括号，最后才是重复声明这种「编译能过、跑起来才知道」的问题。
 */
const SCAN_RANK = {
  'module-syntax': 0,
  fullwidth: 0,
  'unterminated-string': 1,
  'unmatched-close': 1,
  'unclosed-comment': 1,
  unclosed: 2,
  'illegal-return': 3,
  'dup-decl': 3
}

function pickScan(issues) {
  if (!issues.length) return null
  return [...issues].sort((a, b) => {
    const ra = SCAN_RANK[a.kind] ?? 9
    const rb = SCAN_RANK[b.kind] ?? 9
    if (ra !== rb) return ra - rb
    // 同类里：未闭合的括号取最靠后的（最内层），其余取最靠前的（最先出错的地方）
    if (a.kind === 'unclosed') return b.line - a.line
    return a.line - b.line
  })[0]
}

/** 把扫出来的问题讲成「哪一行、为什么、怎么改」 */
function fromScan(issue, code) {
  const line = issue.line
  const col = issue.col
  const snippet = snippetOf(code, line)
  const at = `第 ${line} 行${col ? `第 ${col} 列` : ''}`

  switch (issue.kind) {
    case 'fullwidth':
      return {
        kind: 'syntax',
        title: `这里写的是中文标点「${issue.ch}」，JS 不认`,
        reason: `这里有一个全角${issue.name}「${issue.ch}」。JS 只把半角的「${issue.ascii}」当语法符号，中文输入法状态下打出来的会被当成非法字符（V8 会说 Invalid or unexpected token）。`,
        fix: `把「${issue.ch}」换成「${issue.ascii}」。这一行里通常不止一个——中文标点多半是整段复制过来的，一并检查后面的逗号、分号、括号、引号。`,
        line, col, snippet
      }
    case 'unterminated-string':
      return {
        kind: 'syntax',
        title: `第 ${line} 行的引号一直没闭合`,
        reason: `从这里开始的 ${issue.quote}，到文件末尾都没再出现一个没被转义的 ${issue.quote}。后面的代码全被当成字符串内容了，所以 V8 的报错位置常常在很后面，甚至说「代码没写完」。`,
        fix: `在这串文字结束的地方补上 ${issue.quote}。如果字符串本身包含 ${issue.quote}，要写成 \\${issue.quote} 转义。`,
        line, col, snippet
      }
    case 'unmatched-close':
      return {
        kind: 'syntax',
        title: `${at} 多了一个「${issue.ch}」`,
        reason: `这个「${issue.ch}」找不到与它配对的「${issue.expect}」：要么它本身是多余的，要么前面某个「${issue.expect}」被删掉/漏写了。`,
        fix: `把这一行的「${issue.ch}」删掉；如果删掉后上一层的括号对不上，说明真正的问题是前面漏了「${issue.expect}」。`,
        line, col, snippet
      }
    case 'unclosed':
      return {
        kind: 'syntax',
        title: `${at} 的「${issue.ch}」没有收尾`,
        reason: `这里开了一个「${issue.ch}」，但一直到文件末尾都没有对应的「${issue.expect}」。所以 V8 往往等到最后一行才报错（Unexpected end of input）——真正漏写的位置就是这里。`,
        fix: `在这一块结束的地方补上「${issue.expect}」。函数/对象/数组都要成套出现，数一下这一层里面的括号有没有一一对上。`,
        line, col, snippet
      }
    case 'unclosed-comment':
      return {
        kind: 'syntax',
        title: `${at} 开始的注释没有收尾`,
        reason: `/* 开了头，但没有 */，它后面的整段代码都被吞进注释里了。`,
        fix: `在这一段注释结束的地方补上 */，或者干脆用 // 一行一行地注。`,
        line, col, snippet
      }
    case 'illegal-return':
      return {
        kind: 'syntax',
        title: `${at} 的 return 写在了函数外面`,
        reason: 'return 只能写在函数体里。顶层直接 return，V8 会报 Illegal return statement（这段代码是当普通脚本跑的，不是模块）。',
        fix: '把这段逻辑放进一个函数里，return 写在函数体内；或者把 return 删掉，让赋值的语句留在顶层。',
        line, col, snippet
      }
    case 'module-syntax':
      return {
        kind: 'syntax',
        title: `${at} 用了 ${issue.word}，这里不支持模块语法`,
        reason: `关卡的代码是当普通脚本执行的，没有 import/export 这一套。V8 会报 Unexpected token '${issue.word}'。`,
        fix: `去掉 ${issue.word}，直接写 function/const 就行——测试代码跟你的代码在同一个作用域里，本来就能看见。`,
        line, col, snippet
      }
    case 'dup-decl':
      return {
        kind: 'syntax',
        title: `${at} 的「${issue.name}」重复声明了`,
        reason: `第 ${issue.first} 行已经声明过 ${issue.name}，这一行又声明一次。同一个作用域里 const/let 不允许重名（V8 报 Identifier '${issue.name}' has already been declared）。`,
        fix: `给其中一个改个名字；如果本来是想「重新赋值」，把第二处的 const/let 去掉，直接写 ${issue.name} = …。`,
        line, col, snippet
      }
    default:
      return null
  }
}

/**
 * V8 原文 → 人话。只覆盖真实出现过的那些；没覆盖的返回 null，由调用方退回原文。
 *
 * 每一条都写三样：它到底在说什么（title）、为什么引擎会这么理解（reason）、
 * 下一步该动哪里（fix）。修法必须能直接照做，不能是「检查一下语法」这种空话。
 */
const MESSAGE_RULES = [
  {
    re: /^Unexpected end of input/,
    kind: 'syntax',
    title: '代码没写完：有括号或引号还没收尾',
    reason: 'JS 一直读到文件末尾，仍然在等一个收尾的 } / ) / 引号。报错行往往是最后一行，而不是真正漏写的那一行。',
    fix: '从最后一行往上数：函数体、if 块、对象字面量，每个 { 都要有一个 }。数不清就先整体缩进对齐，缺的那一层会一眼看出来。'
  },
  {
    re: /^Invalid or unexpected token/,
    kind: 'syntax',
    title: '这一行有一个字符 JS 认不出来',
    reason: '最常见的是三种：中文标点（，；（）：""）、全角空格，或者字符串的引号没闭合把后面的代码吞进去了。',
    fix: '先看这一行有没有中文标点，换成半角的；这一行看着没问题，就往上一行找没闭合的引号。'
  },
  {
    re: /^missing \) after argument list/,
    kind: 'syntax',
    title: '函数调用的参数列表少一个「)」',
    reason: '调用写成了 fn(a, b; 这种样子——开了一个 ( 但没关，V8 读到分号/换行才发现还没结束。',
    fix: '在这一行调用的最后一个参数后面补上 )。如果参数里有嵌套调用，从最内层往外数括号。'
  },
  {
    re: /^missing \) after condition/,
    kind: 'syntax',
    title: 'if / while / for 的条件少一个「)」',
    reason: '条件表达式那里开了一个 ( 没关，后面的 { 被当成条件的一部分。',
    fix: '在条件表达式结束的位置补上 )，让它刚好在 { 前面。'
  },
  {
    re: /^missing ; before statement/,
    kind: 'syntax',
    title: '两条语句之间少一个分号或换行',
    reason: '上一行没有正常结束，引擎把下一行当成了它的延续。',
    fix: '在上一行末尾补分号；如果是 return 后面直接换行写了值，把值挪到 return 同一行。'
  },
  {
    re: /^Unexpected token '?(.+?)'?$/,
    kind: 'syntax',
    title: '这里多了一个符号，或者前面漏了配对',
    reason: 'V8 在这个符号上发现语法走不下去了。多数情况是括号/花括号多写了一个，或者前面某个 ( [ { 没关。',
    fix: '先删掉这个符号试试；删掉后如果报「代码没写完」，说明真正的问题是前面漏了收尾的括号，去补那一处。'
  },
  {
    re: /^Identifier '([^']+)' has already been declared/,
    kind: 'syntax',
    title: '同一个名字声明了两次',
    reason: `「$1」在同一个作用域里被 const/let/class/function 声明了不止一次。`,
    fix: '给其中一个改名；如果本来是想重新赋值，把第二处的 const/let 去掉。'
  },
  {
    re: /^Illegal return statement/,
    kind: 'syntax',
    title: 'return 写在了函数外面',
    reason: 'return 只能在函数体里出现。顶层或 if 块里直接 return，这段代码是当普通脚本跑的，不允许。',
    fix: '把这段逻辑包进一个函数，return 放函数体里。'
  },
  {
    re: /^await is only valid in async functions/,
    kind: 'syntax',
    title: 'await 只能写在 async 函数里',
    reason: '这段代码不是模块，顶层不能直接 await；普通函数里也不行。',
    fix: '把所在函数改成 async function，或者确认这里真的需要 await（不需要就当普通同步代码写）。'
  },
  {
    re: /^Missing initializer in const declaration/,
    kind: 'syntax',
    title: 'const 声明没有给初始值',
    reason: 'const 必须在声明的同时赋值，不能先声明后赋值。',
    fix: '写成 const x = …；确实要先声明后赋值，就用 let。'
  },
  {
    re: /^Invalid left-hand side in assignment/,
    kind: 'syntax',
    title: '等号左边不是可以赋值的东西',
    reason: '赋值号的左边必须是变量或属性（a、obj.a、arr[0]）。写成了函数调用或字面量就会报这个。',
    fix: '把左边改成变量或对象属性；如果本来想比较，用 === 而不是 =。'
  },
  {
    re: /^Unterminated template literal/,
    kind: 'syntax',
    title: '模板字符串没有收尾',
    reason: '用 ` 开了头，但没找到结束的 `。后面的代码都被当成模板内容了。',
    fix: '在模板内容结束的地方补上 `。模板里如果要用 ${} 插值，花括号也要成对。'
  },
  {
    re: /^Duplicate parameter name/,
    kind: 'syntax',
    title: '函数参数重名了',
    reason: '同一个函数的参数列表里出现了两个同名参数。',
    fix: '给其中一个参数改名。'
  },
  {
    re: /^Cannot read properties of (undefined|null) \(reading '([^']+)'\)/,
    kind: 'runtime',
    title: '在一个 $1 上读了属性「$2」',
    reason: '点号左边那一坨算出来是 $1，不是对象，所以取「$2」的时候就炸了。',
    fix: '不要先改这一行——先往前找「它为什么是 $1」：函数是不是漏了 return、循环是不是一次都没进、上一步的赋值是不是被跳过了。'
  },
  {
    re: /^Cannot set properties of (undefined|null) \(setting '([^']+)'\)/,
    kind: 'runtime',
    title: '往一个 $1 上写属性「$2」',
    reason: '要给某个对象的属性赋值，但那个对象本身还不存在（$1）。',
    fix: '先把对象建出来再写属性：const o = {}; o.x = 1。如果是深层路径，逐层确认每一层都建过。'
  },
  {
    re: /^Cannot convert (undefined|null) or null to object/,
    kind: 'runtime',
    title: '把一个 $1 当对象用了',
    reason: 'Object.keys / Object.entries / for...in 这类操作需要一个对象，但传进去的是 $1。',
    fix: '先判断空值再操作；如果这一步本来就不该拿到 $1，回头查它的来源。'
  },
  {
    re: /^([\w$.]+) is not a function/,
    kind: 'runtime',
    title: '「$1」不是函数',
    reason: '调用了一个名字，但它在运行时不是函数——常见是拼错、被同名变量覆盖，或者它压根是对象/undefined。',
    fix: '确认这个名字在你的代码里声明成了 function 或箭头函数；检查有没有别的地方用同名变量把它覆盖了。'
  },
  {
    re: /^([\w$]+) is not defined/,
    kind: 'runtime',
    title: '「$1」没有定义',
    reason: '这个名字从来没有声明过，或者声明在别的块里/拼错了。',
    fix: '检查拼写大小写；要在函数里用它，就先在能看到的地方声明（const $1 = …）。'
  },
  {
    re: /^Assignment to constant variable/,
    kind: 'runtime',
    title: '给 const 变量重新赋值了',
    reason: 'const 声明的变量不能再指向别的值（对象内部的属性可以改，变量本身不行）。',
    fix: '把声明处的 const 改成 let；如果只是改对象属性，那本来就不算重新赋值——看看是不是写成了 x = 整个新对象。'
  },
  {
    re: /^Maximum call stack size exceeded/,
    kind: 'runtime',
    title: '递归没有停下来（栈溢出）',
    reason: '函数一直调自己，没有命中能返回的分支。要么终止条件漏了，要么数据里有环——环让那个分支永远等不到。',
    fix: '先确认原始值/空值那一支有没有 return；如果没问题，那就是数据里有环：加一张「这个对象我拷过了」的表（WeakMap），递归才有终点。'
  },
  {
    re: /^Cannot access '([^']+)' before initialization/,
    kind: 'runtime',
    title: '「$1」在声明之前就被用了',
    reason: '用 let/const 声明的变量，在轮到它那一行之前是取不到的。',
    fix: '把声明挪到使用之前；或者它是函数里声明的，检查是不是把调用写在了定义前面。'
  },
  {
    re: /^(.+?) is not iterable/,
    kind: 'runtime',
    title: '「$1」不是可遍历的东西',
    reason: 'for...of / 展开运算符需要一个数组或可迭代对象，拿到的是普通对象或 undefined。',
    fix: '要遍历对象用 Object.keys/values/entries；要遍历数组确认它真的是数组。'
  },
  {
    re: /^Invalid destructuring assignment target/,
    kind: 'syntax',
    title: '解构赋值的左边写得不对',
    reason: 'const [a, b] = … 或 const { a } = … 的左边必须是一个合法的模式，不能是表达式。',
    fix: '检查解构的花括号/方括号里是不是混进了等号或函数调用。'
  }
]

/**
 * 把「一段 V8 的原话」翻成中文诊断。判据失败时也用它：
 * 断言里的用户代码如果自己抛了错，case.message 就是这句英文原文，
 * 界面不该把 `Cannot read properties of undefined (reading 'b')` 直接甩给人。
 *
 * @param {string} message
 * @returns {null | {kind:'syntax'|'runtime', title:string, reason:string, fix:string}}
 */
export function explainRuntimeMessage(message) {
  return explainMessage(String(message ?? ''))
}

function explainMessage(message) {
  for (const rule of MESSAGE_RULES) {
    const m = rule.re.exec(message)
    if (!m) continue
    const fill = (text) => String(text).replace(/\$(\d)/g, (_, k) => m[Number(k)] ?? '')
    return {
      kind: rule.kind,
      title: fill(rule.title),
      reason: fill(rule.reason),
      fix: fill(rule.fix)
    }
  }
  return null
}

/**
 * 诊断一次失败。
 *
 * @param {string} code 用户代码（出错的那一份）
 * @param {{message?:string, stack?:string, line?:number, name?:string}} error 判题内核带回来的错误
 * @returns {null | {
 *   source: 'code'|'tests', kind: 'syntax'|'runtime',
 *   title: string, reason?: string, fix?: string,
 *   line?: number, col?: number, snippet?: string
 * }}
 */
export function diagnoseError(code, error) {
  const src = String(code ?? '')
  const message = String(error?.message ?? error ?? '')
  const stack = String(error?.stack ?? '')
  const frame = firstFrame(stack)
  const nameMatch = /(\w*Error):/.exec(String(stack ?? '').split('\n')[0] ?? '')
  const name = String(error?.name ?? nameMatch?.[1] ?? '')
  const isSyntax = name === 'SyntaxError'

  // 关卡内容自己写坏了（测试文件编译不过 / 测试代码里抛错）：这是作者侧的问题。
  // 说成「你怎么改」会把作者的错误算到学习者头上，比不给诊断更糟。
  if (frame?.file && /level-tests\.js$/.test(frame.file)) {
    return {
      source: 'tests',
      kind: 'syntax',
      title: '关卡自己的测试文件没编译过',
      reason: `这不是你的代码的问题：这一关的测试脚本在第 ${frame.line} 行出错（${message}）。`,
      fix: '把这句话带给关卡作者：这一关的测试文件要修。你的编辑器内容不用动。'
    }
  }

  const scan = scanSyntax(src)
  const decls = scanDecls(src)
  const best = pickScan([...scan, ...decls])

  // 语法错：先信自己扫出来的位置。V8 给的行号是「它发现问题的地方」，
  // 常常已经跳到文件末尾（缺一个 } 时），照着它标红会标到一行无关的代码上。
  if (isSyntax) {
    if (best) return { source: 'code', ...fromScan(best, src) }
    const explained = explainMessage(message)
    if (explained) {
      const line = frame?.line ?? error?.line
      return {
        source: 'code',
        ...explained,
        line,
        col: frame?.col,
        snippet: snippetOf(src, line)
      }
    }
    const line = frame?.line ?? error?.line
    return {
      source: 'code',
      kind: 'syntax',
      title: '这段代码没编译过',
      reason: `V8 的原话：${message}。`,
      fix: '按报错行检查那一行附近有没有漏写括号、引号，或者混进了中文标点。',
      line,
      col: frame?.col,
      snippet: snippetOf(src, line)
    }
  }

  // 运行时错：位置是确定的（栈里有 :行:列），主要工作是把那句话讲成人话
  const line = frame?.line ?? error?.line
  const explained = explainMessage(message)
  if (explained) {
    return {
      source: 'code',
      ...explained,
      line,
      col: frame?.col,
      snippet: snippetOf(src, line)
    }
  }
  return {
    source: 'code',
    kind: 'runtime',
    title: '代码跑出了一处异常',
    reason: `V8 的原话：${message}。`,
    fix: '看报错行这一行在做什么：哪一步拿到了不该拿的值，就往它的来源追。',
    line,
    col: frame?.col,
    snippet: snippetOf(src, line)
  }
}

/**
 * 只跑扫描、不跑代码：返回一条中文语法诊断，没有问题时返回 null。
 *
 * 给「边打字边标红」用。渲染进程里不能起 vm，也不需要——这里要的只是
 * 括号配平、引号闭合、中文标点这几类，纯文本扫描几十微秒就出结果。
 * 它和 diagnoseError 共用同一套扫描与选优（pickScan），
 * 所以编辑器里标出的行号和跑一次之后标出的行号是同一个说法，不会自相矛盾。
 */
export function diagnoseSyntax(code) {
  const src = String(code ?? '')
  const best = pickScan([...scanSyntax(src), ...scanDecls(src)])
  return best ? { source: 'code', ...fromScan(best, src) } : null
}

/**
 * 「语法没错，但这一行不是你想的写法」。
 *
 * 这类问题编译能过、甚至测试也能跑，只是结果不对——V8 永远不会报它，
 * 而人（尤其刚写完）会一直以为自己的循环是对的。所以单独一层，只在判据跑红时
 * 作为嫌疑提出来，不冒充「确定的错」。
 *
 * 每条都带 line：能直接标到编辑器里那一行，而不是泛泛地说「检查你的循环」。
 */
/**
 * 从 `for (… in X)` 里把 X 完整取出来。
 *
 * 不能用一个懒惰正则 `(.+?)`：X 自己常带括号（`Object.keys(value)`），
 * 懒惰匹配会在第一个 `)` 处收尾，把「Object.keys(value」当成 X 报给用户——
 * 连编译都过不去的那份代码，提示里还少了半个括号。所以按括号配平手工走一遍。
 */
function parenTarget(text, start) {
  let depth = 1
  let out = ''
  for (let k = start; k < text.length; k++) {
    const ch = text[k]
    if (ch === '(') { depth++; out += ch; continue }
    if (ch === ')') { depth--; if (depth === 0) return out; out += ch; continue }
    out += ch
  }
  return null
}

export function detectTraps(code) {
  const out = []
  const all = linesOf(code)
  all.forEach((text, idx) => {
    // 「已经过滤了」通常写在循环体里（下一行），所以看这一行往后 5 行，不是只看这一行
    const near = all.slice(idx, idx + 5).join('\n')
    // for (const key in Object.keys(x)) —— 遍历的是下标 "0","1"，不是 key。
    // 这是最常见的一种：写法看着像遍历键，实际 value[key] 全是 undefined。
    const head = /for\s*\(\s*(?:const|let|var)\s+([\w$]+)\s+in\s+/.exec(text)
    if (head) {
      const key = head[1]
      const target = parenTarget(text, head.index + head[0].length)
      const t = (target ?? '').trim()
      const isKeyList = /^(Object|Array)\s*\.\s*(keys|values|entries)\s*\(/.test(t)
      if (isKeyList) {
        out.push({
          kind: 'for-in-array',
          line: idx + 1,
          title: `第 ${idx + 1} 行遍历的不是键，是下标`,
          reason: `for...in 对数组给出的是 "0"、"1"… 这些下标的字符串；${t} 返回的正是数组，于是 ${key} 拿到的是下标，不是对象里的键。拿它去取值只会得到 undefined。`,
          fix: `把 in 换成 of：for (const ${key} of ${t})。要遍历键用 for...of Object.keys(x)，要遍历值用 Object.values(x)。`
        })
      } else if (t && !/hasOwnProperty/.test(near)) {
        // for...in 遍历对象时，原型链上的可枚举属性也会被列出来。
        // 「只拷自己的属性」这类要求下，这是最隐蔽的一种错：第一层能过，嵌套层才漏。
        out.push({
          kind: 'for-in-proto',
          line: idx + 1,
          title: `第 ${idx + 1} 行的 for...in 会把原型链上的属性一起遍历`,
          reason: `for...in 列的是「${t} 自己和它原型链上所有可枚举属性」。在没有 hasOwnProperty 过滤的情况下，继承来的属性也会被拷进副本——第一层对象看不出来，嵌套层才漏。`,
          fix: `换成 for (const ${key} of Object.keys(${t}))；如果一定要用 for...in，循环里先判断 Object.prototype.hasOwnProperty.call(${t}, ${key})。`
        })
      }
    }

    if (/JSON\s*\.\s*parse\s*\(\s*JSON\s*\.\s*stringify\s*\(/.test(text)) {
      out.push({
        kind: 'json-clone',
        line: idx + 1,
        title: `第 ${idx + 1} 行用 JSON 往返做拷贝`,
        reason: 'JSON.stringify 会把 undefined 丢掉、把 Date 变成字符串、把 RegExp 变成空对象、遇到循环引用直接抛错。',
        fix: '题目要求保留这些类型时，必须自己递归：按 Array / Date / RegExp / 普通对象分支处理。'
      })
    }

    if (/\bObject\s*\.\s*assign\s*\(\s*\{\s*\}\s*,\s*\w+\s*\)/.test(text) && !/deepClone|deepCopy/i.test(text)) {
      out.push({
        kind: 'object-assign',
        line: idx + 1,
        title: `第 ${idx + 1} 行只拷了第一层`,
        reason: 'Object.assign 是浅拷贝：第一层的属性搬过去了，但嵌套对象还是和原对象共用同一个引用。',
        fix: '嵌套层也要递归调用同一个拷贝函数，而不是再 assign 一次。'
      })
    }
  })
  return out
}