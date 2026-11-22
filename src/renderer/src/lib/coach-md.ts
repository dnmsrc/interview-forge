/**
 * 教练对话专用的 markdown 渲染器。
 *
 * 不复用 lib/ui.ts 里那个全局 md 实例：教练输出里有 ```` ```svg ```` 围栏
 * （示意图），普通讲解页没有也不该有这条规则——svg 直接转成 <img>，
 * 渲染失败或不像 svg 的就回落成普通代码块，不假装它是图。
 *
 * 安全线：html: false（模型的原始 HTML 一律转义显示），svg 里含 <script>
 * 或事件属性一律拒绝转图；外链 href 由 markdown-it 自带的 validateLink 拦
 * javascript: 等协议。
 */
import MarkdownIt from 'markdown-it'
import { highlightCode, langOf } from './highlight'

function looksSafeSvg(src: string): boolean {
  const s = src.trim()
  if (!/^<svg[\s>]/i.test(s)) return false
  if (/<script/i.test(s)) return false
  if (/\son\w+\s*=/i.test(s)) return false      // onclick / onerror …
  if (/javascript:/i.test(s)) return false
  return true
}

const coachMd = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: true,
  highlight: (str: string, lang?: string): string =>
    `<pre class="coach-code"><code class="lang-${lang || 'text'}">${highlightCode(str, langOf(lang))}</code></pre>`
})

const baseFence = coachMd.renderer.rules.fence
coachMd.renderer.rules.fence = (tokens, idx, options, env, self) => {
  const t = tokens[idx]
  if ((t.info || '').trim().toLowerCase() === 'svg') {
    const svg = t.content
    if (looksSafeSvg(svg)) {
      return `<img class="coach-svg" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}" alt="示意图" loading="lazy" />`
    }
    // 不像合法 svg（截断、写了别的标签）就按代码块原样展示，别把坏图塞给用户
  }
  return baseFence ? baseFence(tokens, idx, options, env, self) : self.renderToken(tokens, idx, options)
}

export function renderCoachMd(s: unknown): string {
  const text = String(s ?? '')
  if (!text.trim()) return ''
  return coachMd.render(text)
}
