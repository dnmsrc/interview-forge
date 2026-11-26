/**
 * 富文档用的标记语言高亮（HTML / CSS）
 * ----------------------------------------------------------------------------
 * 为什么不复用 lib/highlight.ts：那里是给编辑器叠层用的「C 系词法」扫描器，
 * 要求切出来的 HTML 与源码逐字符对齐；把 HTML 塞进去会把 `<div class="x">`
 * 当变量名与字符串染，标签名、属性名、属性值全是一个颜色，读 HTML 示例反而更费劲。
 *
 * 这里只服务讲解正文（一次性渲染，不做对齐），所以可以按标记语言自身结构切 token：
 * 标签名、属性名、属性值、注释、DOCTYPE 各占一色。
 *
 * 输出仍是转义后的 HTML；扫描失败就退回纯转义文本，绝不抛错。
 */

const escapeHtml = (s: string): string =>
  s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)

const span = (cls: string, text: string): string => `<span class="tk-${cls}">${escapeHtml(text)}</span>`

/** HTML：注释 / DOCTYPE / 标签 / 属性 / 文本 */
function highlightHtml(src: string): string {
  const out: string[] = []
  let i = 0
  const n = src.length
  let text = ''

  const flushText = (): void => {
    if (text) {
      out.push(escapeHtml(text))
      text = ''
    }
  }

  while (i < n) {
    const rest = src.slice(i)

    // 注释：<!-- ... -->
    if (rest.startsWith('<!--')) {
      flushText()
      const end = src.indexOf('-->', i + 4)
      const stop = end === -1 ? n : end + 3
      out.push(span('com', src.slice(i, stop)))
      i = stop
      continue
    }

    // DOCTYPE 或其他 <! 声明
    if (rest.startsWith('<!')) {
      flushText()
      const end = src.indexOf('>', i)
      const stop = end === -1 ? n : end + 1
      out.push(span('kw', src.slice(i, stop)))
      i = stop
      continue
    }

    if (src[i] === '<') {
      flushText()
      const end = src.indexOf('>', i)
      const stop = end === -1 ? n : end + 1
      const tag = src.slice(i, stop)
      out.push(highlightTag(tag))
      i = stop
      continue
    }

    text += src[i]
    i++
  }
  flushText()
  return out.join('')
}

/** 单个标签：`</div>`、`<meta charset="UTF-8">`、`<br/>` */
function highlightTag(tag: string): string {
  // 结尾的 > 与开头的 < / </ 原样输出，只染中间的名字与属性
  const m = /^(<\/?)([\w:-]*)([\s\S]*?)(\/?>)$/.exec(tag)
  if (!m) return escapeHtml(tag)
  const [, open, name, attrs, close] = m
  const parts: string[] = [escapeHtml(open)]
  if (name) parts.push(span('fn', name))

  // 属性区：属性名 + 等号 + 值（带引号或不带）
  let i = 0
  while (i < attrs.length) {
    const c = attrs[i]
    if (c === ' ' || c === '\t' || c === '\n') {
      parts.push(escapeHtml(c))
      i++
      continue
    }
    if (c === '=') {
      parts.push(escapeHtml(c))
      i++
      const q = attrs[i]
      if (q === '"' || q === "'") {
        let j = i + 1
        while (j < attrs.length && attrs[j] !== q) j++
        parts.push(span('str', attrs.slice(i, Math.min(j + 1, attrs.length))))
        i = Math.min(j + 1, attrs.length)
      } else {
        let j = i
        while (j < attrs.length && !/\s/.test(attrs[j])) j++
        parts.push(span('str', attrs.slice(i, j)))
        i = j
      }
      continue
    }
    // 属性名（也覆盖 <input disabled> 这种裸属性）
    let j = i
    while (j < attrs.length && !/[\s=]/.test(attrs[j])) j++
    parts.push(span('bi', attrs.slice(i, j)))
    i = j
  }
  parts.push(escapeHtml(close))
  return parts.join('')
}

/** CSS：注释 / 字符串 / 数字 / 属性名 / 选择器与 at-rule */
function highlightCss(src: string): string {
  const out: string[] = []
  let i = 0
  const n = src.length
  let depth = 0
  let plain = ''

  const flush = (): void => {
    if (plain) {
      out.push(escapeHtml(plain))
      plain = ''
    }
  }

  while (i < n) {
    const rest = src.slice(i)

    if (rest.startsWith('/*')) {
      flush()
      const end = src.indexOf('*/', i + 2)
      const stop = end === -1 ? n : end + 2
      out.push(span('com', src.slice(i, stop)))
      i = stop
      continue
    }

    const c = src[i]
    if (c === '"' || c === "'") {
      flush()
      let j = i + 1
      while (j < n && src[j] !== c && src[j] !== '\n') {
        if (src[j] === '\\') j++
        j++
      }
      out.push(span('str', src.slice(i, Math.min(j + 1, n))))
      i = Math.min(j + 1, n)
      continue
    }

    if (c === '{') { depth++; plain += c; i++; continue }
    if (c === '}') { depth = Math.max(0, depth - 1); plain += c; i++; continue }

    // 数字与单位
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      flush()
      let j = i
      while (j < n && /[0-9a-z%.]/.test(src[j])) j++
      out.push(span('num', src.slice(i, j)))
      i = j
      continue
    }

    // 标识符：块外是选择器/at-rule，块内是属性名
    if (/[A-Za-z_-]/.test(c)) {
      flush()
      let j = i
      while (j < n && /[\w-]/.test(src[j])) j++
      const word = src.slice(i, j)
      // 块内后面紧跟冒号的，是属性名
      let k = j
      while (k < n && src[k] === ' ') k++
      const isProp = depth > 0 && src[k] === ':'
      out.push(span(isProp ? 'bi' : 'fn', word))
      i = j
      continue
    }

    plain += c
    i++
  }
  flush()
  return out.join('')
}

export function highlightMarkup(code: string, lang: string): string {
  const src = String(code ?? '')
  try {
    return lang === 'css' ? highlightCss(src) : highlightHtml(src)
  } catch {
    return escapeHtml(src)
  }
}