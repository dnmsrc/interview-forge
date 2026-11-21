// r92：地图页 → 动笔之前（右栏就地讲解）最终形态
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.reloadHard(3000)
await cdp.nav('/handwrite/fe-deep-clone')
await sleep(2400)

await cdp.evaluate(`document.querySelector('.pre-open').click(); return 1`)
await sleep(700)
const open = await cdp.evaluate(`return {
  pre: !!document.querySelector('.pre'),
  map: !!document.querySelector('.map'),
  kicker: document.querySelector('.pre-kicker')?.innerText,
  q: document.querySelector('.pre-q')?.innerText,
  scrollH: document.querySelector('.hwp')?.scrollHeight,
  clientH: document.querySelector('.hwp')?.clientHeight
}`)
console.log('open', JSON.stringify(open, null, 1))
await cdp.shot('data/qa/r92-a-pre.png')

await cdp.evaluate(`[...document.querySelectorAll('.pre-fold')].forEach(d => d.open = true); return 1`)
await sleep(500)
await cdp.shot('data/qa/r92-b-pre-fold.png')

// 回地图
await cdp.evaluate(`document.querySelector('.pre-back').click(); return 1`)
await sleep(800)
console.log('back', await cdp.evaluate(`return !!document.querySelector('.map') && document.querySelectorAll('.seg').length === 1`))
await cdp.shot('data/qa/r92-c-map.png')

// 窄一点
await cdp.metrics(1204, 783)
await sleep(500)
await cdp.evaluate(`document.querySelector('.pre-open').click(); return 1`)
await sleep(600)
await cdp.shot('data/qa/r92-d-1204-pre.png')
await cdp.close()