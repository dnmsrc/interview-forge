// R53：手写代码 → 关卡地图（详情页）走查。只看这一条线，不碰其它页面。
import { join } from 'node:path'
import { Cdp, sleep } from './cdp.mjs'

const root = join(import.meta.dirname, '..', '..')
const cdp = await Cdp.connect(20)

async function goto(hash, sel, ms = 1400) {
  for (let i = 0; i < 4; i++) {
    await cdp.nav(hash)
    await sleep(ms)
    const ok = await cdp.evaluate(`return !!document.querySelector(${JSON.stringify(sel)})`)
    if (ok) return true
  }
  throw new Error(`导航失败 ${hash} → 找不到 ${sel}`)
}
async function settle() {
  await cdp.evaluate("document.querySelectorAll('.view-rise').forEach(e => { e.style.animation = 'none'; e.style.opacity = '1' }); return 1")
  await sleep(200)
}
const shot = (name) => cdp.shot(join(root, 'data', 'qa', name))

await cdp.metrics(1444, 881)

// 1) 列表页：卡片有箭头，hover 才亮
await goto('/handwrite', '.hlist')
await settle()
await shot('r53-hw-list.png')

// 2) 点第一张卡片进详情
const clicked = await cdp.evaluate(`
  const c = document.querySelector('.hcard');
  if (!c) return 'no-card';
  c.click();
  await new Promise(r => setTimeout(r, 900));
  return { hash: location.hash, cards: document.querySelectorAll('.lv').length };
`)
console.log('点击卡片：', JSON.stringify(clicked))
await settle()
await shot('r53-hw-map.png')

// 3) 结构自检：9 张卡 / 8 条线 / 返回条存在 / 是否出滚动条
const info = await cdp.evaluate(`
  const page = document.querySelector('.hwp');
  const cards = [...document.querySelectorAll('.lv')];
  const segs = [...document.querySelectorAll('.seg')];
  return {
    cards: cards.length,
    segs: segs.length,
    back: !!document.querySelector('.hud-back'),
    titles: cards.map(c => c.querySelector('.lv-title')?.textContent?.trim()),
    states: cards.map(c => c.className.replace('lv ', '') + ':' + (c.querySelector('.lv-state')?.textContent ?? '')),
    pageScroll: { sh: page.scrollHeight, ch: page.clientHeight, top: Math.round(page.scrollTop) },
    docScroll: { sh: document.documentElement.scrollHeight, wh: innerHeight },
    segPaths: segs.slice(0, 3).map(p => p.getAttribute('d'))
  };
`)
console.log('地图结构：', JSON.stringify(info, null, 1))

// 4) 返回条是否真的钉住（把窗口压矮，一定滚得动）
await cdp.metrics(1444, 620)
await sleep(500)
const sticky = await cdp.evaluate(`
  const page = document.querySelector('.hwp');
  const hud = document.querySelector('.hud');
  const before = Math.round(hud.getBoundingClientRect().top);
  page.scrollTop = 420;
  await new Promise(r => setTimeout(r, 350));
  return {
    scrollable: page.scrollHeight > page.clientHeight,
    scrollTop: Math.round(page.scrollTop),
    hudTopBefore: before,
    hudTopAfter: Math.round(hud.getBoundingClientRect().top),
    backVisible: document.querySelector('.hud-back').getBoundingClientRect().top >= 0
  };
`)
console.log('返回条（620 高）：', JSON.stringify(sticky))
await settle()
await shot('r53-hw-map-short.png')

// 5) 窄窗（两列断点）
await cdp.metrics(1120, 820)
await sleep(600)
const twoCol = await cdp.evaluate(`
  const cards = [...document.querySelectorAll('.lv')];
  const rows = new Set(cards.map(c => getComputedStyle(c).gridRowStart));
  const cols = new Set(cards.map(c => getComputedStyle(c).gridColumnStart));
  return { rows: rows.size, cols: cols.size, segs: document.querySelectorAll('.seg').length };
`)
console.log('窄窗（1120）：', JSON.stringify(twoCol))
await settle()
await shot('r53-hw-map-narrow.png')

// 6) 深色
await cdp.metrics(1444, 881)
await cdp.evaluate("document.documentElement.dataset.theme = 'dark'; return 1")
await sleep(500)
await settle()
await shot('r53-hw-map-dark.png')
await cdp.evaluate("document.documentElement.dataset.theme = 'light'; return 1")
await sleep(300)

// 7) 返回列表
await cdp.evaluate("document.querySelector('.hud-back').click(); await new Promise(r => setTimeout(r, 700)); return 1")
await settle()
const back = await cdp.evaluate("return { hash: location.hash, list: !!document.querySelector('.hlist') }")
console.log('返回列表：', JSON.stringify(back))

await cdp.clearMetrics()
await cdp.close()
console.log('截图完成')