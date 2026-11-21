// 关卡地图 · 轨道：线是否穿过圆心（圆环中心，不是按钮中心）、切关时地图会不会上下跳。
// ⏸ 暂停执行（2026-11-22）：项目闯关已暂时下线，手写列表卡片直接进工作台；
// 本脚本针对的是旧关卡入口（/handwrite/:id/map 的通电台/地图），等旧模式恢复或整套替换后再跑。
// 当前验收门禁见 docs/handwrite-authoring.md §6（r51 + r110 + coverage）。
// 箭头已经删掉了（用户要求），这个脚本不再查箭头。
// 用法：node scripts/qa/r56-handwrite-arrow.mjs
import { Cdp, sleep } from './cdp.mjs'
const cdp = await Cdp.connect()
cdp.clearErrors()
await cdp.metrics(1444, 881)
await sleep(700)
await cdp.nav('/handwrite/fe-reactivity-from-scratch')
await sleep(1400)
await cdp.waitFor(`document.querySelectorAll('.stop').length === 9`, 20000, '9 站')
// 站牌挂上之后还要等一轮 rAF 量完圆心：canvas 刚布局完就读 getPointAtLength，
// 会读到上一版坐标（实测差 170px），白报一次「轨道没穿过圆心」
await sleep(800)

const probe = `
  const host = document.querySelector('.map')
  const hr = host.getBoundingClientRect()
  const discs = [...document.querySelectorAll('.stop .disc')].map((d) => {
    const r = d.getBoundingClientRect()
    return { cx: +(r.left - hr.left + r.width / 2).toFixed(1), cy: +(r.top - hr.top + r.height / 2).toFixed(1) }
  })
  const segs = [...document.querySelectorAll('.seg')].map((p, i) => {
    const a = p.getPointAtLength(0)
    const b = p.getPointAtLength(p.getTotalLength())
    return { i, a: [+a.x.toFixed(1), +a.y.toFixed(1)], b: [+b.x.toFixed(1), +b.y.toFixed(1)] }
  })
  return JSON.stringify({ discs, segs })
`
const { discs, segs } = JSON.parse(await cdp.evaluate(probe))
console.log('抽样:', JSON.stringify({ d0: discs[0], d8: discs[8], s0: segs[0], sLast: segs[segs.length - 1] }))

// 线端点必须落在圆心上（容差 1px）：ref 挂错在 .stop 按钮上时会差 25px
let worst = 0
for (const s of segs) {
  const a = discs[s.i]
  const b = discs[s.i + 1]
  worst = Math.max(worst, Math.abs(s.a[1] - a.cy), Math.abs(s.a[0] - a.cx), Math.abs(b && s.b[1] - b.cy))
}
console.log('线段端点与圆心最大偏差:', worst.toFixed(1), 'px')
if (worst > 1) console.log('!! 轨道没穿过圆心，检查 setDisc 的 ref 是不是挂在 .stop 上')

// 切关不得移动地图：标题一行/两行变化会让行高变、整张图上下挪
const snap = `
  const s = document.querySelector('.stops').getBoundingClientRect()
  const m = document.querySelector('.map').getBoundingClientRect()
  return JSON.stringify({ stopsTop: +s.top.toFixed(1), stopsH: +s.height.toFixed(1), mapTop: +m.top.toFixed(1), mapH: +m.height.toFixed(1) })
`
const seen = new Set([await cdp.evaluate(snap)])
for (const idx of [6, 8, 0, 4]) {
  await cdp.evaluate(`document.querySelectorAll('.stop')[${idx}].click(); return 1`)
  await sleep(320)
  seen.add(await cdp.evaluate(snap))
}
console.log('切关前后地图几何:', JSON.stringify([...seen]), seen.size === 1 ? '（完全不动）' : '（!! 有位移）')

await cdp.evaluate(`document.querySelectorAll('.stop')[0].click(); return 1`)
await sleep(300)
await cdp.shot('data/qa/r56-arrow.png')

console.log('errors:', JSON.stringify(cdp.errors()).slice(0, 300))
await cdp.close()