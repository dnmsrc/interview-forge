// r87：前情并入导览页之后的样子
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav('/handwrite/fe-deep-clone')
await sleep(2600)
const info = await cdp.evaluate(`return {
  w: innerWidth, h: innerHeight,
  pre: !!document.querySelector('.pre'),
  q: document.querySelector('.pre-q')?.innerText,
  rows: [...document.querySelectorAll('.pre-row')].map(n => n.innerText.replace(/\\n/g, ' ')),
  stops: [...document.querySelectorAll('.stop')].map(n => n.innerText.replace(/\\n/g, ' ')),
  cols: getComputedStyle(document.querySelector('.stops')).gridTemplateColumns,
  mapH: Math.round(document.querySelector('.map')?.getBoundingClientRect().height ?? 0),
  scrollH: document.querySelector('.hwp')?.scrollHeight,
  clientH: document.querySelector('.hwp')?.clientHeight,
  act: document.querySelector('.act')?.getBoundingClientRect().bottom,
  actGo: document.querySelector('.act-go')?.innerText
}`)
console.log(JSON.stringify(info, null, 1))
await cdp.shot('data/qa/r87-a-1444.png')

// 往下滚：前情中段 + 动作条是否还在手边
await cdp.evaluate(`document.querySelector('.hwp').scrollTo({ top: 420 }); return 1`)
await sleep(500)
const sticky = await cdp.evaluate(`return {
  actTop: Math.round(document.querySelector('.act')?.getBoundingClientRect().top ?? -1),
  h: innerHeight,
  scrollTop: document.querySelector('.hwp')?.scrollTop
}`)
console.log('sticky', JSON.stringify(sticky))
await cdp.shot('data/qa/r87-b-scroll.png')

// 展开「这条路」看答案区
await cdp.evaluate(`document.querySelectorAll('.pre-fold')[0].open = true; return 1`)
await sleep(400)
await cdp.shot('data/qa/r87-c-fold.png')

// 切到第 2 关：内容要跟着换、折叠要重新收起
await cdp.evaluate(`document.querySelectorAll('.stop')[1].click(); return 1`)
await sleep(700)
const lv2 = await cdp.evaluate(`return {
  n: document.querySelector('.brief-n')?.innerText,
  t: document.querySelector('.brief-t')?.innerText,
  q: document.querySelector('.pre-q')?.innerText,
  foldsOpen: [...document.querySelectorAll('.pre-fold')].map(d => d.open),
  actGo: document.querySelector('.act-go')?.innerText,
  actGoDisabled: document.querySelector('.act-go')?.disabled
}`)
console.log('lv2', JSON.stringify(lv2))
await cdp.evaluate(`document.querySelector('.hwp').scrollTo({ top: 0 }); return 1`)
await sleep(300)
await cdp.shot('data/qa/r87-d-lv2.png')

await cdp.metrics(1204, 783)
await sleep(600)
await cdp.nav('/handwrite/fe-deep-clone')
await sleep(1800)
await cdp.shot('data/qa/r87-e-1204.png')
await cdp.close()