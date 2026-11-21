// r89c：硬刷新后复测（排除 HMR 残留监听器/旧样式）
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.reloadHard(3000)
await cdp.nav('/handwrite/fe-deep-clone')
await sleep(2600)

const info = await cdp.evaluate(`return {
  mapTop: Math.round(document.querySelector('.map').getBoundingClientRect().top),
  mapH: Math.round(document.querySelector('.map').getBoundingClientRect().height),
  hint: !!document.querySelector('.map-hint'),
  scrollH: document.querySelector('.hwp')?.scrollHeight,
  clientH: document.querySelector('.hwp')?.clientHeight
}`)
console.log('map', JSON.stringify(info))
await cdp.shot('data/qa/r89c-a-map.png')

await cdp.evaluate(`document.querySelector('.pre-open').click(); return 1`)
await sleep(600)
console.log('open', JSON.stringify(await cdp.evaluate(`return {
  pre: !!document.querySelector('.pre'),
  arrow: getComputedStyle(document.querySelector('.pre-open-ar')).transform
}`)))

await cdp.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); return 1`)
await sleep(700)
console.log('esc', JSON.stringify(await cdp.evaluate(`return {
  hash: location.hash,
  map: !!document.querySelector('.map'),
  pre: !!document.querySelector('.pre'),
  segs: document.querySelectorAll('.seg').length
}`)))
await cdp.shot('data/qa/r89c-b-esc.png')

await cdp.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); return 1`)
await sleep(700)
console.log('esc2 hash', await cdp.evaluate(`return location.hash`))

// 1204 与 1000
await cdp.metrics(1204, 783)
await sleep(500)
await cdp.nav('/handwrite/fe-deep-clone')
await sleep(1800)
await cdp.shot('data/qa/r89c-c-1204.png')
console.log('1204', JSON.stringify(await cdp.evaluate(`return {
  grid: getComputedStyle(document.querySelector('.board')).gridTemplateColumns,
  scrollH: document.querySelector('.hwp')?.scrollHeight,
  clientH: document.querySelector('.hwp')?.clientHeight
}`)))

await cdp.metrics(1000, 800)
await sleep(600)
await cdp.shot('data/qa/r89c-d-1000.png')

// 9 关那题：轨道折返要正常
await cdp.metrics(1444, 881)
await cdp.nav('/handwrite/fe-reactivity-from-scratch')
await sleep(2600)
console.log('9关', JSON.stringify(await cdp.evaluate(`return {
  cols: getComputedStyle(document.querySelector('.stops')).gridTemplateColumns,
  segs: document.querySelectorAll('.seg').length,
  mapH: Math.round(document.querySelector('.map').getBoundingClientRect().height),
  scrollH: document.querySelector('.hwp').scrollHeight,
  clientH: document.querySelector('.hwp').clientHeight
}`)))
await cdp.shot('data/qa/r89c-e-9.png')

await cdp.close()