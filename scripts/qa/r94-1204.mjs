import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1204, 713)
await cdp.nav('/handwrite/fe-deep-clone')
await sleep(2200)
await cdp.evaluate('const b = document.querySelector(".pre-back"); if (b) { b.click(); return true } return false')
await sleep(900)
await cdp.shot('data/qa/r94-j-1204-map.png')
await cdp.evaluate('const b = document.querySelector(".pre-open"); if (b) { b.click(); return true } return false')
await sleep(800)
await cdp.shot('data/qa/r94-k-1204-pre.png')
await cdp.close()