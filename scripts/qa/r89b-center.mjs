// r89b：右栏居中后 + Esc 行为复测
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav('/handwrite/fe-deep-clone')
await sleep(2600)

const info = await cdp.evaluate(`return {
  mapTop: Math.round(document.querySelector('.map').getBoundingClientRect().top),
  mapH: Math.round(document.querySelector('.map').getBoundingClientRect().height),
  hint: !!document.querySelector('.map-hint'),
  segs: document.querySelectorAll('.seg').length,
  cols: getComputedStyle(document.querySelector('.stops')).gridTemplateColumns
}`)
console.log('map', JSON.stringify(info))
await cdp.shot('data/qa/r89b-a-map.png')

// 打开讲解
await cdp.evaluate(`document.querySelector('.pre-open').click(); return 1`)
await sleep(600)
const cls = await cdp.evaluate(`return {
  pre: !!document.querySelector('.pre'),
  isPre: document.querySelector('.map-zone').classList.contains('is-pre'),
  arrow: getComputedStyle(document.querySelector('.pre-open-ar')).transform
}`)
console.log('open', JSON.stringify(cls))
await cdp.shot('data/qa/r89b-b-pre.png')

// Esc：应关讲解、留在原地
await cdp.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); return 1`)
await sleep(600)
const esc = await cdp.evaluate(`return {
  hash: location.hash,
  map: !!document.querySelector('.map'),
  pre: !!document.querySelector('.pre'),
  segs: document.querySelectorAll('.seg').length
}`)
console.log('esc', JSON.stringify(esc))
await cdp.shot('data/qa/r89b-c-esc.png')

// 再按 Esc：应回列表
await cdp.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); return 1`)
await sleep(700)
console.log('esc2 hash', await cdp.evaluate(`return location.hash`))

// 1204
await cdp.metrics(1204, 783)
await sleep(600)
await cdp.nav('/handwrite/fe-deep-clone')
await sleep(1800)
await cdp.shot('data/qa/r89b-d-1204.png')

await cdp.close()