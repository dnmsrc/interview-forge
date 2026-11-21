// probe：入口箭头的 class / 样式匹配
import { Cdp, sleep } from './cdp.mjs'
const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav('/handwrite/fe-deep-clone')
await sleep(2200)
const before = await cdp.evaluate(`return {
  cls: document.querySelector('.pre-open-ar')?.className?.baseVal ?? document.querySelector('.pre-open-ar')?.getAttribute('class'),
  attrs: [...(document.querySelector('.pre-open-ar')?.attributes ?? [])].map(a => a.name).join(',')
}`)
console.log('before', JSON.stringify(before))
await cdp.evaluate(`document.querySelector('.pre-open').click(); return 1`)
await sleep(500)
const after = await cdp.evaluate(`return {
  cls: document.querySelector('.pre-open-ar')?.getAttribute('class'),
  tr: getComputedStyle(document.querySelector('.pre-open-ar')).transform,
  all: [...document.querySelectorAll('.pre-open-ar')].length
}`)
console.log('after', JSON.stringify(after))
await cdp.close()