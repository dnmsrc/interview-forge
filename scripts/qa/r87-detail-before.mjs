// r87：改造前的关卡地图页基线
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav('/handwrite/fe-deep-clone')
await sleep(2400)
const info = await cdp.evaluate(`return {
  w: innerWidth, h: innerHeight,
  sidebar: document.querySelector('.side')?.getBoundingClientRect().width,
  body: document.querySelector('.hwp-body')?.getBoundingClientRect().width,
  map: document.querySelector('.map')?.getBoundingClientRect().width,
  intel: document.querySelector('.intel')?.getBoundingClientRect().width,
  scrollH: document.querySelector('.hwp')?.scrollHeight,
  clientH: document.querySelector('.hwp')?.clientHeight
}`)
console.log(JSON.stringify(info))
await cdp.shot('data/qa/r87-before-1444.png')

await cdp.metrics(1204, 783)
await sleep(600)
await cdp.shot('data/qa/r87-before-1204.png')
await cdp.close()