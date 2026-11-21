/**
 * 交付前的最后一次看：工作台在两种宽度下的样子 + 列表页（确认卡片没被动过）。
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav('/handwrite/fe-deep-clone')
await sleep(2400)
await cdp.shot('data/qa/r108-a-wide.png')

// 小屏：断点 1120 之后应该变成上下堆叠
await cdp.metrics(1180, 800)
await sleep(900)
await cdp.shot('data/qa/r108-b-narrow.png')

// 列表页：卡片墙保持原样，只是点进去的目标变了
await cdp.metrics(1444, 881)
await cdp.nav('/handwrite')
await sleep(1400)
const list = await cdp.evaluate(`
  return {
    cards: [...document.querySelectorAll('.hcard')].map(e => e.querySelector('.htitle')?.textContent ?? ''),
    progress: [...document.querySelectorAll('.hprog .num')].map(e => e.textContent.trim()),
    empty: document.querySelector('.empty .t')?.textContent ?? ''
  }
`)
console.log(JSON.stringify(list, null, 2))
await cdp.shot('data/qa/r108-c-list.png')
await cdp.close()