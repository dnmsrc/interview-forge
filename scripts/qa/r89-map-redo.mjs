// r89：地图页「左情报 / 右内容」改造后的样子 + 动笔之前入口
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav('/handwrite/fe-deep-clone')
await sleep(2600)

const info = await cdp.evaluate(`return {
  grid: getComputedStyle(document.querySelector('.board')).gridTemplateColumns,
  intel: Math.round(document.querySelector('.intel')?.getBoundingClientRect().width ?? 0),
  intelH: Math.round(document.querySelector('.intel')?.getBoundingClientRect().height ?? 0),
  mapW: Math.round(document.querySelector('.map-zone')?.getBoundingClientRect().width ?? 0),
  mapH: Math.round(document.querySelector('.map')?.getBoundingClientRect().height ?? 0),
  preOpen: !!document.querySelector('.pre'),
  openBtn: document.querySelector('.pre-open')?.innerText.replace(/\\n/g, ' | '),
  scrollH: document.querySelector('.hwp')?.scrollHeight,
  clientH: document.querySelector('.hwp')?.clientHeight,
  segs: document.querySelectorAll('.seg').length
}`)
console.log(JSON.stringify(info, null, 1))
await cdp.shot('data/qa/r89-a-map.png')

// 点开动笔之前
await cdp.evaluate(`document.querySelector('.pre-open').click(); return 1`)
await sleep(700)
const pre = await cdp.evaluate(`return {
  open: !!document.querySelector('.pre'),
  mapGone: !document.querySelector('.map'),
  q: document.querySelector('.pre-q')?.innerText,
  bar: document.querySelector('.pre-bar')?.innerText.replace(/\\n/g, ' | '),
  h: Math.round(document.querySelector('.pre')?.getBoundingClientRect().height ?? 0),
  scrollH: document.querySelector('.hwp')?.scrollHeight
}`)
console.log('pre', JSON.stringify(pre))
await cdp.shot('data/qa/r89-b-pre.png')

// 展开「这条路」和思考链
await cdp.evaluate(`[...document.querySelectorAll('.pre-fold')].forEach(d => d.open = true); return 1`)
await sleep(400)
await cdp.shot('data/qa/r89-c-pre-open.png')

// 回地图，线要还在
await cdp.evaluate(`document.querySelector('.pre-back').click(); return 1`)
await sleep(800)
const back = await cdp.evaluate(`return {
  map: !!document.querySelector('.map'),
  segs: document.querySelectorAll('.seg').length,
  paths: [...document.querySelectorAll('.seg')].map(p => p.getAttribute('d')).slice(0,2)
}`)
console.log('back', JSON.stringify(back))
await cdp.shot('data/qa/r89-d-back.png')

// 切第 2 关：入口文案要跟着换，讲解要自动收
await cdp.evaluate(`document.querySelectorAll('.stop')[1].click(); return 1`)
await sleep(500)
await cdp.evaluate(`document.querySelector('.pre-open')?.click(); return 1`)
await sleep(500)
const lv2 = await cdp.evaluate(`return {
  t: document.querySelector('.intel-t')?.innerText,
  q: document.querySelector('.pre-q')?.innerText
}`)
console.log('lv2', JSON.stringify(lv2))
await cdp.shot('data/qa/r89-e-lv2.png')

// Esc 关讲解，再 Esc 才回列表
await cdp.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); return 1`)
await sleep(400)
console.log('esc1 map?', await cdp.evaluate(`return !!document.querySelector('.map')`))

// 窄窗口
await cdp.metrics(1204, 783)
await sleep(700)
await cdp.nav('/handwrite/fe-deep-clone')
await sleep(1600)
await cdp.shot('data/qa/r89-f-1204.png')
const narrow = await cdp.evaluate(`return {
  grid: getComputedStyle(document.querySelector('.board')).gridTemplateColumns,
  scrollH: document.querySelector('.hwp')?.scrollHeight,
  clientH: document.querySelector('.hwp')?.clientHeight
}`)
console.log('narrow', JSON.stringify(narrow))

await cdp.close()