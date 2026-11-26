/**
 * 知识星海 · 富文档渲染器
 * ----------------------------------------------------------------------------
 * 树节点原来只有一段纯文本讲稿（两个 ` 之间算行内代码），读起来是「一眼望不到
 * 边的一段话」。这里换成 Markdown，并补三条普通讲解页没有的规则：
 *
 *   1. ```svg 围栏 → 直接转成 <img>。示意图用矢量画在正文里，不依赖外部图床，
 *      缩放不糊，深色主题下不用另配一套配色。
 *   2. ```html-run 围栏 → 出一个可运行的沙箱块（代码 + 编辑 + 预览）。
 *      讲解里最费解的是「这段代码跑起来到底长什么样」，光看代码永远差一步。
 *   3. ```tip / warn / pit 围栏 → 提示卡。坑要跟正文分色分开，否则会淹没在段里。
 *
 * 安全线：html: false（正文里的原始 HTML 一律转义），svg 含 <script> 或事件属性
 * 一律退回代码块展示；可运行块的 iframe 用 sandbox="allow-scripts"（不给
 * allow-same-origin），示例代码再怎么折腾也够不到宿主页面。
 */
import MarkdownIt from 'markdown-it'
import { highlightCode, langOf } from './highlight'
import { highlightMarkup } from './atlas-hl'

/** 代码块着色：标记语言走专用扫描器，其余语言仍用项目里那套 C 系词法 */
const MARKUP = new Set(['html', 'xml', 'svg', 'vue', 'css', 'scss'])
function paint(code: string, lang: string): string {
  return MARKUP.has(lang) ? highlightMarkup(code, lang === 'css' || lang === 'scss' ? 'css' : 'html')
    : highlightCode(code, langOf(lang))
}

const escapeHtml = (s: string): string =>
  s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

/** 只收「看起来是干净 svg」的块：截断的、写了别的东西的，宁可按代码展示 */
function looksSafeSvg(src: string): boolean {
  const s = src.trim()
  if (!/^<svg[\s>]/i.test(s)) return false
  if (/<script/i.test(s)) return false
  if (/\son\w+\s*=/i.test(s)) return false
  if (/javascript:/i.test(s)) return false
  return true
}

const CALL_OUTS = new Set(['tip', 'warn', 'pit', 'note', 'key'])
const RUN_FENCES = new Set(['html-run', 'run-html', 'htmlrun'])

const atlasMd = new MarkdownIt({ html: false, linkify: false, breaks: false })

/** 递归渲染卡片内容时用的深度上限，防止正文里套正文套到栈溢出 */
const MAX_DEPTH = 3

function renderCallout(
  kind: string,
  body: string,
  env: Record<string, unknown>
): string {
  const depth = Number(env.__docDepth ?? 0)
  const inner =
    depth >= MAX_DEPTH ? `<p>${escapeHtml(body.trim())}</p>` : render(body, { ...env, __docDepth: depth + 1 })
  return (
    `<aside class="doc-callout is-${kind}">` +
    `<div class="doc-callout-body">${inner}</div>` +
    `</aside>`
  )
}

const baseFence = atlasMd.renderer.rules.fence
atlasMd.renderer.rules.fence = (tokens, idx, options, env, self) => {
  const t = tokens[idx]
  const info = (t.info || '').trim().toLowerCase()
  const kind = info.split(/\s+/)[0] || ''
  const body = t.content

  if (kind === 'svg') {
    if (looksSafeSvg(body)) {
      const uri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(body.trim())}`
      // 不加 loading="lazy"：这些图是内联的几 KB 矢量，没有网络开销，
      // 而懒加载在隐藏窗口/离屏时可能迟迟不触发，表现为「图是空的」。
      return `<figure class="doc-fig"><img src="${uri}" alt="示意图" /></figure>`
    }
    // 不像合法 svg（截断、写了别的标签）就按代码块原样展示，别把坏图塞给用户
  }
  if (CALL_OUTS.has(kind)) return renderCallout(kind, body, env as Record<string, unknown>)
  if (RUN_FENCES.has(kind)) {
    // 可运行块本身交给 Vue 组件渲染（复用「手写代码」那套编辑器），
    // 这里只留一个占位槽，免得文档渲染器再维护第二套 textarea + iframe。
    const plays = (env as Record<string, unknown>).__plays as DocPlay[] | undefined
    if (plays) {
      const at = plays.push({ lang: 'html', code: body }) - 1
      return `<div class="doc-play-slot" data-play="${at}"></div>`
    }
    // 没有收集容器（老调用方）：退化成普通只读代码块，至少不丢内容
    return `<pre class="doc-code"><code class="lang-html">${paint(body, 'html')}</code></pre>`
  }

  if (kind) {
    return `<pre class="doc-code"><code class="lang-${kind}">${paint(body, kind)}</code></pre>`
  }
  return baseFence ? baseFence(tokens, idx, options, env, self) : self.renderToken(tokens, idx, options)
}

/** 标题统一带锚点 id，阅读器的左侧目录靠它跳转 */
atlasMd.renderer.rules.heading_open = (tokens, idx) => {
  const t = tokens[idx]
  const inline = tokens[idx + 1]
  const text = inline && inline.type === 'inline' ? inline.content : ''
  const id = `h-${text
    .replace(/`|\*\*/g, '')
    .trim()
    .replace(/[^\w\u4e00-\u9fa5]+/g, '-')
    .slice(0, 40)}`
  return `<${t.tag} id="${id}" class="doc-h${t.tag.slice(1)}">`
}

export function render(s: string, env: Record<string, unknown> = {}): string {
  return atlasMd.render(s, env)
}

/** 一篇正文里的一个可运行块：代码原文 + 语言标记 */
export interface DocPlay { lang: string; code: string }

/**
 * 渲染并收集可运行块。
 * 返回的 html 里每个可运行块是 `<div class="doc-play-slot" data-play="N"></div>`，
 * 由阅读器用 {@link DocPlay} 组件填进去——Vue 组件进不了 v-html，只能切段渲染。
 */
export function renderWithPlays(
  s: string,
  env: Record<string, unknown> = {}
): { html: string; plays: DocPlay[] } {
  const plays: DocPlay[] = []
  const html = atlasMd.render(s, { ...env, __plays: plays })
  return { html, plays }
}

/** 供阅读器提取目录：把标题行扫出来（渲染前，省得再解析 DOM） */
export function outlineOf(md: string): { level: number; text: string; id: string }[] {
  const out: { level: number; text: string; id: string }[] = []
  let inFence = false
  for (const raw of md.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.startsWith('```')) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const m = /^(#{1,4})\s+(.*)$/.exec(line)
    if (!m) continue
    const text = m[2].replace(/`|\*\*/g, '').trim()
    out.push({
      level: m[1].length,
      text,
      id: `h-${text.replace(/[^\w\u4e00-\u9fa5]+/g, '-').slice(0, 40)}`
    })
  }
  return out
}