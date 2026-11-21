// r87f：9 关的题（折返轨道）、2 关的 this 绑定、窄窗口
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav('/handwrite/fe-reactivity-from-scratch')
await sleep(2800)
const r = await cdp.evaluate(`return {
  cols: getComputedStyle(document.querySelector('.stops')).gridTemplateColumns,
  rows: getComputedStyle(document.querySelector('.stops')).gridTemplateRows,
  mapH: Math.round(document.querySelector('.map').getBoundingClientRect().height),
  segs: document.querySelectorAll('.seg').length,
  scrollH: document.querySelector('.hwp').scrollHeight,
  t: document.querySelector('.brief-t')?.innerText
}`)
console.log('reactivity', JSON.stringify(r))
await cdp.evaluate(`document.querySelector('.hwp').scrollTo({ top: 0 }); return 1`)
await cdp.shot('data/qa/r87-f-reactivity.png')

// 第 2 行那一站：折返线 / 同列直下
await cdp.evaluate(`document.querySelectorAll('.stop')[5].click(); return 1`)
await sleep(700)
await cdp.shot('data/qa/r87-g-reactivity-lv6.png')

await cdp.nav('/handwrite/fe-this-bind')
await sleep(2000)
await cdp.shot('data/qa/r87-h-thisbind.png')

await cdp.metrics(1000, 800)
await sleep(700)
await cdp.shot('data/qa/r87-i-1000.png')

await cdp.metrics(1444, 881)
await cdp.nav('/handwrite/fe-deep-clone')
await sleep(1800)
await cdp.evaluate(`document.querySelector('.hwp').scrollTo({ top: 700 }); return 1`)
await sleep(400)
await cdp.shot('data/qa/r87-j-scroll2.png')
await cdp.close()