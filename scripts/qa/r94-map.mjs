import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav('/handwrite/fe-deep-clone')
await sleep(2200)
await cdp.evaluate('const b = document.querySelector(".pre-back"); if (b) { b.click(); return true } return false')
await sleep(900)
await cdp.shot('data/qa/r94-a-map.png')

// 展开「动笔之前」，确认右栏换成讲解后高度分布也正常
await cdp.evaluate('const b = document.querySelector(".pre-open"); if (b) { b.click(); return true } return false')
await sleep(700)
await cdp.shot('data/qa/r94-b-pre.png')

await cdp.close()