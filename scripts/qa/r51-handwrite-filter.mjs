// R51：手写代码筛选页验收 —— 大类筛选、卡片四要素（出自/简介/标签/难度/第几关）、空分类回退。
// 只验这页新增的东西。主题配色、窄窗适配由既有页面与既有 token 保证，不在这里重复兜底。
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await sleep(1000)

let bad = 0
const ok = (v, m) => { console.log(`${v ? '✓' : '✗'} ${m}`); if (!v) bad++ }

// ---------- 1. 数据层：主进程返回的卡片长什么样 ----------
const cards = await cdp.evaluate(`return await window.forge.handwrite.list()`)
console.log(`卡片数：${cards.length}`)
ok(Array.isArray(cards) && cards.length >= 1, 'IPC handwrite.list 有数据')
const c = cards.find((x) => x.id === 'fe-reactivity-from-scratch')
ok(!!c, '前端那道「从零写一个响应式」在列表里')
if (c) {
  ok(c.domain === 'fe', `大类是前端（实际 ${c.domain}）`)
  ok(c.source === 'Vue 3 响应式系统', `出处写明是从哪来的（实际「${c.source}」）`)
  ok(!!c.tagline && c.tagline.length > 15, `简介有内容（${c.tagline.length} 字）`)
  ok(!/reactive\s*\/\s*effect|读写被|记下来/.test(c.tagline), '简介没有退化成步骤流水账')
  ok(c.difficulty === 4, `难度是 4（实际 ${c.difficulty}）`)
  ok(c.levelCount === 9, `关卡数来自内容文件（${c.levelCount} 关）`)
  // doneCount 现在来自项目闯关里真实的通关数，可能是 0..levelCount 的任何值
  ok(c.doneCount >= 0 && c.doneCount <= c.levelCount, `完成数在 0..关卡数之间（${c.doneCount}/${c.levelCount}）`)

  const stacks = c.tags.filter((t) => t.kind === 'stack')
  const topics = c.tags.filter((t) => t.kind === 'topic')
  console.log(`  栈：${stacks.map((t) => t.label).join(' / ')}　主题：${topics.map((t) => t.label).join(' / ')}`)
  ok(stacks.map((t) => t.label).join('/') === 'Vue/JavaScript', '技术栈是 Vue / JavaScript 这种宽泛类别')
  ok(topics.map((t) => t.label).join('/') === '响应式/调度', '主题是 响应式 / 调度 这种可筛选的词')
  // 按显示宽度算：中文占 2，英文数字占 1。JavaScript 这种长单词本来就该比「响应式」占得宽
  const width = (s) => [...s].reduce((n, ch) => n + (/[\u4e00-\u9fa5]/.test(ch) ? 2 : 1), 0)
  ok(c.tags.every((t) => t.label && width(t.label) <= 16), '每个标签都不超过一个词的宽度（中文 8 字以内）')
  ok(c.tags.every((t) => !/[：:（(]/.test(t.label)), '标签里没有括号或冒号（那不是标签，是句子）')
  ok(c.tags.length === 4, `标签共 4 个（实际 ${c.tags.length}）`)
}

// ---------- 2. 页面：从别的路由切进来 ----------
await cdp.evaluate(`return (function(){ location.hash = '#/handwrite'; return true })()`)
let h1 = ''
for (let i = 0; i < 25; i++) {
  h1 = (await cdp.evaluate(`return (document.querySelector('.page-head h1')?.textContent || '').trim()`)) || ''
  if (h1.includes('手写代码')) break
  await sleep(200)
}
ok(h1 === '手写代码', `页内标题只有四个字、不带图标（实际「${h1}」）`)

// 页顶那段说明是上一版留下的，已经删掉
const headP = await cdp.evaluate(`return (document.querySelector('.page-head p')?.textContent || '').trim()`)
ok(headP === '', `页顶不再有说明段落（实际「${headP}」）`)

// ---------- 3. 筛选条 ----------
const tabs = await cdp.evaluate(`return [...document.querySelectorAll('.hfilter .seg button')].map(b => b.textContent.replace(/\\s+/g,' ').trim())`)
console.log(`筛选项：${tabs.join(' | ')}`)
ok(tabs.length === 6, '筛选项 = 全部 + 5 个大类')
for (const name of ['全部', '前端', '后端', '公共基础', 'AI Agent', '工程难题']) {
  ok(tabs.some((t) => t.startsWith(name)), `筛选项里有「${name}」`)
}
ok(/^全部\s*1$/.test(tabs[0]), `「全部」计数是 1（实际「${tabs[0]}」）`)
ok(/^前端\s*1$/.test(tabs[1]), `「前端」计数是 1（实际「${tabs[1]}」）`)
ok(tabs.slice(2).every((t) => /\s0$/.test(t)), '其余大类都是 0（空分类也保留，不藏起来）')

// ---------- 4. 卡片四要素 ----------
const card = await cdp.evaluate(`return (function(){
  const el = document.querySelector('.hcard');
  if (!el) return null;
  const txt = (s) => (el.querySelector(s)?.textContent || '').replace(/\\s+/g,' ').trim();
  return {
    title: txt('.htitle'),
    src: txt('.hsrc'),
    tag: txt('.htag'),
    tags: [...el.querySelectorAll('.htags .pill')].map(p => ({ t: p.textContent.trim(), cls: p.className })),
    diff: txt('.hcard-top > .pill:last-child'),
    prog: txt('.hprog .num'),
    barW: el.querySelector('.hprog .bar > i')?.style.width || '',
    hasEmoji: !!el.querySelector('.hemoji')
  };
})()`)
console.log(`卡片：${JSON.stringify(card)}`)
ok(card?.title === '从零写一个响应式', `卡片标题（实际「${card?.title}」）`)
ok(card?.src === '出自 Vue 3 响应式系统', `卡片写明出处（实际「${card?.src}」）`)
ok(!!card?.tag && card.tag.length > 10, '卡片有一句话简介')
ok(card?.hasEmoji === false, '卡片左侧那个没意义的图标块去掉了')
ok(card?.tags.length === 4, `卡片渲染 4 个标签（实际 ${card?.tags.length}）`)
ok(card?.tags.slice(0, 2).every((t) => /purple/.test(t.cls)), '前两个是技术栈（紫）')
ok(card?.tags.slice(2).every((t) => /cyan/.test(t.cls)), '后两个是主题（青）')
ok(card?.tags.map((t) => t.t).join('/') === 'Vue/JavaScript/响应式/调度', `标签文字对（实际「${card?.tags.map((t) => t.t).join('/')}」）`)
ok(card?.diff === '较难', `难度写「较难」（实际「${card?.diff}」）`)
// 进度行现在来自项目闯关的真实通关数（手写题的关卡跑在 mini-vue-reactivity 里），
// 不再恒为「未开始」。所以这里只校验它自洽：第 N 关 → 已完成 N-1 关 → 进度条 (N-1)/9。
const pm = /^第 (\d+) 关 \/ 共 (\d+) 关$/.exec(card?.prog || '')
const levelTotal = pm ? Number(pm[2]) : 9
const levelDone = pm ? Number(pm[1]) - 1 : 0
ok(
  !!pm || card?.prog === '未开始 · 共 9 关' || card?.prog === '已完成',
  `进度行是「未开始 / 第 N 关 / 已完成」之一（实际「${card?.prog}」）`
)
ok(
  card?.barW === `${Math.round((levelDone / levelTotal) * 100)}%`,
  `进度条与进度行一致（实际 ${card?.barW}，应为 ${Math.round((levelDone / levelTotal) * 100)}%）`
)
await cdp.shot('data/qa/r51-all.png')

// ---------- 5. 点「后端」：空分类要有话说，不能白屏 ----------
await cdp.clickSel('.hfilter .seg button', 2)
await cdp.waitFor(`!!document.querySelector('.hlist') || !!document.querySelector('.empty.card')`, 5000, '切到后端')
const emptyTitle = (await cdp.evaluate(`return (document.querySelector('.empty.card .t')?.textContent || '').trim()`)) || ''
ok(emptyTitle === '后端还没有手写题', `空分类文案（实际「${emptyTitle}」）`)
await cdp.shot('data/qa/r51-empty.png')

// 回退按钮要真的能回全部
await cdp.clickText('看全部')
await cdp.waitFor(`!!document.querySelector('.hcard')`, 5000, '回到全部')
const back = (await cdp.evaluate(`return [...document.querySelectorAll('.hfilter .seg button')].map(b => b.classList.contains('on'))`))
ok(back[0] === true, '点「看全部」回到「全部」这一档')

const errs = (cdp.consoleErrors || []).map(String).filter((e) => /handwrite|HandWrite/i.test(e))
ok(errs.length === 0, `控制台没有该页的报错${errs.length ? `：${errs.join(' | ')}` : ''}`)

console.log(bad ? `\n✗ ${bad} 项失败` : '\n=== 手写代码筛选页验收通过 ===')
process.exit(bad ? 1 : 0)