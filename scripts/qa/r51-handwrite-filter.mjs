// R51：手写代码列表页验收。
//
// 这版脚本对应 2026-11 的「全量补题 + 工作台」之后的状态，验四件事：
//   1) 主进程返回的卡片数据完整（130 道题、五个大类都有）；
//   2) 页面上的大类计数与数据一致；
//   3) 卡片该有的信息都在（标题/出处/一句话/标签/难度/关卡进度）；
//   4) 点分类筛选真的能筛，控制台没有该页报错。
//
// 上一版脚本断言的是旧卡片（固定 4 个标签、只有 1 道题、空分类文案「看全部」），
// 那些都已经不是现状；这里不再把旧文案当契约，避免脚本自己把自己跑挂。
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await sleep(1000)

let bad = 0
const ok = (v, m) => { console.log(`${v ? '✓' : '✗'} ${m}`); if (!v) bad++ }
const DOMAIN_NAME = { fe: '前端', be: '后端', cs: '公共基础', ai: 'AI Agent', eng: '工程难题' }

// ---------- 1. 数据层 ----------
const cards = await cdp.evaluate(`return await window.forge.handwrite.list()`)
console.log(`卡片数：${cards.length}`)
ok(Array.isArray(cards) && cards.length >= 100, `IPC handwrite.list 返回全部手写题（${cards.length} 道）`)

const byDomain = {}
for (const c of cards) byDomain[c.domain] = (byDomain[c.domain] || 0) + 1
console.log(`域分布：${Object.entries(byDomain).map(([k, v]) => `${DOMAIN_NAME[k] ?? k}=${v}`).join('  ')}`)
for (const d of ['fe', 'be', 'cs', 'ai', 'eng']) ok((byDomain[d] ?? 0) > 0, `「${DOMAIN_NAME[d]}」至少有一道手写题（${byDomain[d] ?? 0}）`)

// 区单卡契约：随便抽一张，四个必备字段都不能是空串
const sample = cards.find((x) => x.id === 'cs-pattern-core') ?? cards[0]
ok(!!sample, '抽得到一张卡片')
ok(!!sample?.title && !!sample?.source && !!sample?.tagline, `卡片字段齐全（${sample?.id}）`)
ok(Array.isArray(sample?.tags) && sample.tags.length >= 1 && sample.tags.length <= 4, `标签 1~4 个（实际 ${sample?.tags?.length}）`)
ok(sample?.levelCount >= 1, `关卡数来自内容文件（${sample?.levelCount} 关）`)
ok(
  Number.isInteger(sample?.difficulty) && sample.difficulty >= 1 && sample.difficulty <= 5,
  `难度在 1-5（${sample?.difficulty}）`
)

// ---------- 2. 页面 ----------
await cdp.evaluate(`return (function(){ location.hash = '#/handwrite'; return true })()`)
let h1 = ''
for (let i = 0; i < 25; i++) {
  h1 = (await cdp.evaluate(`return (document.querySelector('.page-head h1')?.textContent || '').trim()`)) || ''
  if (h1.includes('手写代码')) break
  await sleep(200)
}
ok(h1 === '手写代码', `页内标题（实际「${h1}」）`)

const tabs = await cdp.evaluate(`return [...document.querySelectorAll('.hfilter .seg button')].map(b => b.textContent.replace(/\\s+/g,' ').trim())`)
console.log(`筛选项：${tabs.join(' | ')}`)
ok(tabs.length === 6, '筛选项 = 全部 + 5 个大类')
for (const name of ['全部', '前端', '后端', '公共基础', 'AI Agent', '工程难题']) {
  ok(tabs.some((t) => t.startsWith(name)), `筛选项里有「${name}」`)
}
// 计数必须与数据一致：写死数字的脚本在补题之后就会自己失效，这里从数据推
const countOf = (label) => {
  const hit = tabs.find((t) => t.startsWith(label))
  const m = /\s(\d+)$/.exec(hit ?? '')
  return m ? Number(m[1]) : NaN
}
ok(countOf('全部') === cards.length, `「全部」计数与数据一致（页面 ${countOf('全部')} / 数据 ${cards.length}）`)
for (const d of ['fe', 'be', 'cs', 'ai', 'eng']) {
  ok(countOf(DOMAIN_NAME[d]) === (byDomain[d] ?? 0), `「${DOMAIN_NAME[d]}」计数与数据一致（页面 ${countOf(DOMAIN_NAME[d])} / 数据 ${byDomain[d] ?? 0}）`)
}

// ---------- 3. 卡片四要素 ----------
const card = await cdp.evaluate(`return (function(){
  const el = document.querySelector('.hcard');
  if (!el) return null;
  const txt = (s) => (el.querySelector(s)?.textContent || '').replace(/\\s+/g,' ').trim();
  return {
    title: txt('.htitle'), src: txt('.hsrc'), tag: txt('.htag'),
    tags: [...el.querySelectorAll('.htags .pill')].map(p => ({ t: p.textContent.trim(), cls: p.className })),
    diff: txt('.hcard-top > .pill:last-child'),
    prog: txt('.hprog .num'),
    barW: el.querySelector('.hprog .bar > i')?.style.width || ''
  };
})()`)
console.log(`首卡：${JSON.stringify(card)}`)
ok(!!card?.title, '卡片有标题')
ok(/^出自 .+/.test(card?.src || ''), `卡片写明出处（${card?.src}）`)
ok((card?.tag?.length ?? 0) > 10, '卡片有一句话简介')
ok((card?.tags?.length ?? 0) >= 1 && (card?.tags?.length ?? 0) <= 4, `卡片标签 1~4 个（${card?.tags?.length}）`)
ok(card?.tags?.every((t) => /purple|cyan/.test(t.cls)), '标签用紫色（技术栈）/青色（主题）两种颜色')
ok(/^(送分|常规|中档|较难|压轴)$/.test(card?.diff || ''), `难度文案（${card?.diff}）`)
ok(/未开始|第 \d+ 关 \/ 共 \d+ 关|已全部完成/.test(card?.prog || ''), `进度行文案（${card?.prog}）`)
ok(/^\d+%$/.test(card?.barW || ''), `进度条宽度（${card?.barW}）`)
await cdp.shot('data/qa/r51-list.png')

// ---------- 4. 分类筛选 ----------
const clickTab = async (n) => {
  await cdp.clickSel('.hfilter .seg button', n)
  await sleep(400)
  return await cdp.evaluate(`return document.querySelectorAll('.hcard').length`)
}
const feCount = await clickTab(1)
ok(feCount === (byDomain.fe ?? 0), `点「前端」后列表只剩前端（${feCount} / ${byDomain.fe}）`)
const beCount = await clickTab(2)
ok(beCount === (byDomain.be ?? 0), `点「后端」后列表只剩后端（${beCount} / ${byDomain.be}）`)
const allCount = await clickTab(0)
ok(allCount === cards.length, `点「全部」回到全量（${allCount}）`)
await cdp.shot('data/qa/r51-filter.png')

const errs = (cdp.consoleErrors || []).map(String).filter((e) => /handwrite|HandWrite/i.test(e))
ok(errs.length === 0, `控制台没有该页的报错${errs.length ? `：${errs.join(' | ')}` : ''}`)

console.log(bad ? `\n✗ ${bad} 项失败` : '\n=== 手写代码列表页验收通过 ===')
cdp.close()
process.exit(bad ? 1 : 0)