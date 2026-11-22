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
  const info = (t.info || '').trim().toLowerCase()
  if (info === 'svg') {
    const svg = t.content
    if (looksSafeSvg(svg)) {
      return `<img class="coach-svg" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}" alt="示意图" loading="lazy" />`
    }
    // 不像合法 svg（截断、写了别的标签）就按代码块原样展示，别把坏图塞给用户
  }
  // archify 交互图形：先渲染成占位槽（带 base64 的 JSON），组件挂载后异步调主进程
  // 渲染，成功换成 iframe。渲染是慢操作（可能带一次模型自动修复），不能阻塞 md 渲染。
  if (info.startsWith('archify-')) {
    const type = info.slice('archify-'.length)
    if (type === 'workflow' || type === 'sequence') {
      const b64 = b64Utf8(t.content)
      return `<div class="archify-slot" data-atype="${type}" data-json="${b64}" data-done="">`
        + `<div class="archify-head"><span>交互图形 · ${type === 'workflow' ? '流程图' : '时序图'}</span></div>`
        + `<div class="archify-body">图形生成中…</div></div>`
    }
  }
  return baseFence ? baseFence(tokens, idx, options, env, self) : self.renderToken(tokens, idx, options)
}

/** utf-8 安全的 base64（属性里存 JSON 用；直接 b64 会把中文变 latin1 乱码）。分块转换，大 JSON 不炸栈 */
function b64Utf8(s: string): string {
  const bytes = new TextEncoder().encode(s)
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(bin)
}

/** b64Utf8 的逆操作：组件扫描占位槽时还原 JSON */
export function unb64Utf8(b64: string): string {
  const bin = atob(b64)
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)))
}

export function renderCoachMd(s: unknown): string {
  const text = String(s ?? '')
  if (!text.trim()) return ''
  return coachMd.render(text)
}
