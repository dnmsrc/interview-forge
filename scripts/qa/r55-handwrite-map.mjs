// 手写代码详情页（关卡地图）验收：站牌数量、蛇形列数、轨道长度、三档窗口不出滚动条。
// 用法：node scripts/qa/r55-handwrite-map.mjs
import { Cdp, sleep } from './cdp.mjs'
const cdp = await Cdp.connect()
cdp.clearErrors()
for (const [w, h, f] of [[1444, 881, 'r55-map.png'], [1444, 620, 'r55-short.png'], [1120, 800, 'r55-narrow.png']]) {
  await cdp.metrics(w, h)
  await sleep(700)
  await cdp.nav('/handwrite/fe-reactivity-from-scratch')
  await sleep(1400)
  await cdp.waitFor(`document.querySelectorAll('.stop').length === 9`, 20000, '9 站')
  await cdp.evaluate(`document.querySelector('.hwp').scrollTop = 0; return 1`)
  await sleep(400)
  const m = await cdp.evaluate(`
    const host=document.querySelector('.hwp'), g=document.querySelector('.stops')
    const cs=getComputedStyle(g)
    const lens=[...document.querySelectorAll('.seg')].map(p=>Math.round(p.getTotalLength()))
    return JSON.stringify({ vp: innerWidth+'x'+innerHeight, cols: cs.gridTemplateColumns.split(' ').length,
      gap: cs.rowGap, lens: { min: Math.min(...lens), max: Math.max(...lens) },
      overflow: host.scrollHeight-host.clientHeight, hScroll: document.scrollingElement.scrollWidth-innerWidth })
  `)
  console.log(`${w}x${h}`, m)
  await cdp.shot('data/qa/' + f)
}
console.log('errors:', JSON.stringify(cdp.errors()).slice(0, 400))
await cdp.close()
