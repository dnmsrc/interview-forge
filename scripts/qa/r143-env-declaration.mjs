// r143 —— 环境声明的边界（runtime 由题目决定，不靠探测）
//
//   a) runtime=node 的题：答案里用 DOMParser 判「不合题意」，且不切浏览器
//   b) 同一道题：手写扫描器照常跑绿，环境仍是纯 JS
//   c) 同一道题：场景脚本自己造 DOM → 判场景越界（adapt，该重出场景）
//   d) 没声明 runtime 的题：保持旧行为，碰 DOM 自动切浏览器
//
// 用两道具名 QA 题跑，不碰用户的 fe-browser-render。
import { Cdp, sleep } from './cdp.mjs'

const OUT = 'data/qa'
const main = await Cdp.connect()
const results = []
const rec = (name, ok, detail) => {
  results.push({ ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  · ' + detail : ''}`)
}
await main.metrics(1444, 881)

const run = (id, code, driver) => main.evaluate(`
  try {
    return await window.forge.handwrite.coachRun(${JSON.stringify(id)}, ${JSON.stringify(code)}, ${JSON.stringify(driver)})
  } catch (e) {
    return { threw: String((e && e.message) || e) }
  }
`)

// [a] 声明了纯 JS 的题，用 DOMParser
const domCode = `function parseDOM(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  return doc.body
}`
const drvA = "check('能返回节点树吗', () => { const t = parseDOM('<div>a</div>'); ok(t !== undefined) })"
const a = await run('qa-purejs-guard', domCode, drvA)
const at = String(a?.error?.diag?.title ?? '')
rec('node 题：DOMParser 判不合题意', /只收纯 JS/.test(at), at || JSON.stringify(a).slice(0, 160))
rec('node 题：没有自动切到浏览器', a?.env === 'vm', String(a?.env))
rec('node 题：文案点名 DOMParser', /DOMParser/.test(at), at)

// [b] 同一道题，手写扫描器
const scanCode = `function parseDOM(html) {
  const root = { tag: '#root', attrs: {}, children: [] }
  const stack = [root]
  let i = 0
  const pushText = (s) => {
    const text = s.trim()
    if (text) stack[stack.length - 1].children.push({ tag: '#text', text })
  }
  while (i < html.length) {
    const lt = html.indexOf('<', i)
    if (lt < 0) { pushText(html.slice(i)); break }
    if (lt > i) pushText(html.slice(i, lt))
    const gt = html.indexOf('>', lt)
    if (gt < 0) break
    let inner = html.slice(lt + 1, gt).trim()
    i = gt + 1
    if (!inner) continue
    if (inner[0] === '/') { stack.pop(); continue }
    let selfClose = false
    if (inner.endsWith('/')) { selfClose = true; inner = inner.slice(0, -1).trim() }
    const sp = inner.search(/\\s/)
    const tag = (sp < 0 ? inner : inner.slice(0, sp)).toLowerCase()
    const rest = sp < 0 ? '' : inner.slice(sp + 1)
    const attrs = {}
    const re = /([\\w-]+)\\s*=\\s*"([^"]*)"/g
    let m
    while ((m = re.exec(rest))) attrs[m[1]] = m[2]
    const node = { tag, attrs, children: [] }
    stack[stack.length - 1].children.push(node)
    if (!selfClose) stack.push(node)
  }
  return root
}`
const drvB = `check('单层 div 的 tag/attrs/文本', () => {
  const d = parseDOM('<div class="a">hi</div>').children[0]
  same(d.tag, 'div')
  same(d.attrs.class, 'a')
  same(d.children[0].tag, '#text')
  same(d.children[0].text, 'hi')
})
check('嵌套与自闭合', () => {
  const t = parseDOM('<div class="a">hi<span>x</span></div><img src="a.png"/>')
  same(t.children[0].children.length, 2)
  same(t.children[1].children.length, 0)
})`
const b = await run('qa-purejs-guard', scanCode, drvB)
const bGreen = Array.isArray(b?.cases) && b.cases.length === 2 && b.cases.every((c) => c.ok)
rec('node 题：手写扫描器全绿', bGreen, JSON.stringify((b?.cases ?? []).map((c) => c.ok)))
rec('node 题：手写版仍在纯 JS', b?.env === 'vm', String(b?.env))

// [c] 场景脚本自己造 DOM
const c = await run('qa-purejs-guard', 'function parseDOM() { return 1 }',
  "check('场景造 DOM', () => { const d = document.createElement('div'); ok(!!d) })")
const ct = String(c?.error?.diag?.title ?? '')
rec('node 题：场景用 DOM 判场景越界', c?.error?.diag?.adapt === true && /场景脚本用了/.test(ct), ct)

// [d] 没声明 runtime 的题：旧行为
const docCode = "const box = document.createElement('div')\nbox.innerHTML = '<p>hi</p>'\nfunction read() { return box.querySelector('p').textContent }"
const drvD = "check('读出文本', () => { same(read(), 'hi') })"
const d = await run('qa-browser-fallback', docCode, drvD)
rec('未声明环境的题：仍自动切浏览器', d?.env === 'browser', `${d?.env} ${d?.envNote ?? ''}`)
rec('未声明环境的题：切过去能跑绿', Array.isArray(d?.cases) && d.cases.length > 0 && d.cases.every((x) => x.ok), JSON.stringify((d?.cases ?? []).map((x) => x.ok)))

await main.shot(`${OUT}/r143-env-declaration.png`)
await main.close()
const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} PASS`)
if (failed.length) process.exit(1)