// R50：手写代码入口验收 —— 侧栏位置（在项目闯关之上）+ 点进去标题正确、不报错。
// 页面内容本身由 r51-handwrite-filter.mjs 覆盖，这里只管「入口挂在对的地方」。
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await sleep(1500)

let bad = 0
const ok = (v, m) => { console.log(`${v ? '✓' : '✗'} ${m}`); if (!v) bad++ }

const nav = await cdp.evaluate(`return [...document.querySelectorAll('.nav .nav-item .lbl')].map(e => e.textContent.trim())`)
console.log(`侧栏：${nav.join(' / ')}`)
const iH = nav.indexOf('手写代码')
const iP = nav.indexOf('项目闯关')
ok(iH >= 0, '侧栏有「手写代码」')
ok(iH >= 0 && iP >= 0 && iH < iP, `「手写代码」排在「项目闯关」上面（第 ${iH + 1} 位 / 项目闯关 ${iP + 1} 位）`)
await cdp.shot('data/qa/r50-nav.png')

await cdp.evaluate(`return (function(){ location.hash = '#/handwrite'; return true })()`)
// 不能固定 sleep：应用启动时会停在「上次的页面」，从那一页过来要懒加载本页的 chunk，
// 1 秒内常常还没换完 DOM（曾经因此误报 3 项失败）。等 h1 真的变过去。
let h1 = ''
for (let i = 0; i < 25; i++) {
  h1 = (await cdp.evaluate(`return (document.querySelector('.page-head h1')?.textContent || '').trim()`)) || ''
  if (h1.includes('手写代码')) break
  await sleep(200)
}
const top = (await cdp.evaluate(`return (document.querySelector('.title-block h2')?.textContent || '').trim()`)) || ''
const active = await cdp.evaluate(
  `return [...document.querySelectorAll('.nav .nav-item')].filter(a => a.classList.contains('on')).map(a => (a.querySelector('.lbl').textContent || '').trim())`
)
ok(h1.includes('手写代码'), `页内标题正确（实际「${h1}」）`)
ok(top === '手写代码', `顶栏标题正确（实际「${top}」）`)
ok(active.length === 1 && active[0] === '手写代码', `侧栏高亮落在这项（实际 ${JSON.stringify(active)}）`)
await cdp.shot('data/qa/r50-page.png')

const errs = (cdp.consoleErrors || []).map(String).filter((e) => /HandWrite|handwrite/i.test(e))
ok(errs.length === 0, `控制台没有该页的报错${errs.length ? `：${errs.join(' | ')}` : ''}`)

console.log(bad ? `\n✗ ${bad} 项失败` : '\n=== 手写代码入口验收通过 ===')
process.exit(bad ? 1 : 0)