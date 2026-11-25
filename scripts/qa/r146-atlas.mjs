/**
 * R146 知识星海（Vue 知识树）回归
 * ----------------------------------------------------------------------------
 * 断言的是这一页自己的硬性指标，不是像素：
 *   - 数据规模与关系数（工具条上就是这两个数）
 *   - 三档缩放下标签盒两两不重叠（避让失效会让画面糊成一片）
 *   - 单击出详情卡、双击压近视距
 *   - 缩放能从最远连续放大到最近，中间不卡
 *
 * 用法：QA_QUIET=1 QA_PORT=9223 node scripts/qa/r146-atlas.mjs
 */
import { Cdp, sleep } from './cdp.mjs'

const assert = (ok, msg) => {
  if (!ok) throw new Error('断言失败: ' + msg)
}

const cdp = await Cdp.connect()
await cdp.metrics(1444, 900)
// 数据与布局在模块顶层求值，HMR 不会重建，必须硬刷新
await cdp.reloadHard(2600)
await cdp.nav('/atlas')
await sleep(1600)

// 隐藏窗口里 rAF 被节流，开 screencast 才按帧渲染
cdp.on('Page.screencastFrame', (p) => {
  cdp.cmd('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {})
})
await cdp.cmd('Page.startScreencast', { format: 'png', quality: 30, maxWidth: 1444, maxHeight: 900, everyNthFrame: 2 })
await sleep(1600)

const scale = await cdp.evaluate(`return document.querySelector('.ax-scale')?.textContent || ''`)
assert(/\d+ 节点 · 44 关系/.test(scale), `规模不对: ${scale}`)

const overlap = () => cdp.evaluate(`return (() => {
  const boxes = globalThis.__atlasBoxes || []
  let pairs = 0
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j]
      if (!(a.x2 < b.x1 || a.x1 > b.x2 || a.y2 < b.y1 || a.y1 > b.y2)) pairs++
    }
  }
  return { n: boxes.length, pairs }
})()`)

const zoom = async (dy, times) => {
  await cdp.evaluate(`return (() => {
    const el = document.querySelector('.ax-stage canvas')
    const r = el.getBoundingClientRect()
    // 瞄着主枝所在的方向缩放，验证「以光标为锚」而不是一味往中心挤
    for (let i = 0; i < ${times}; i++) el.dispatchEvent(new WheelEvent('wheel', { deltaY: ${dy}, clientX: r.width / 2, clientY: r.height * 0.34, bubbles: true, cancelable: true }))
  })()`)
  await sleep(1000)
}

// 页内状态会被 KeepAlive 记住（上次停在「学习」模式），先点回全览，保证断言针对整棵树
await cdp.evaluate(`return (() => {
  const b = [...document.querySelectorAll('.ax-seg button')].find(x => x.textContent.trim() === '全览')
  if (b) b.click()
})()`)
await sleep(700)

// 1. 首屏
let o = await overlap()
// 千级节点的树，首屏本来只能标到主干和大块；要的是「不叠」而不是「标得多」
assert(o.n >= 8 && o.pairs === 0, `首屏标签重叠: ${JSON.stringify(o)}`)
await cdp.shot('data/qa/r146-1-tree.png')

// 2. 最远：只剩八条主枝 + 主干（deltaY>0 = 滚轮向下 = 拉远）
await zoom(120, 30)
o = await overlap()
assert(o.n <= 16 && o.pairs === 0, `最远档应是概括层: ${JSON.stringify(o)}`)
await cdp.shot('data/qa/r146-2-far.png')

// 3. 复位后再连续放大到底，确认没有卡死在某处（deltaY<0 = 滚轮向上 = 推近）
await cdp.evaluate(`return (() => { document.querySelectorAll('.ax-btn')[0].click() })()`)
await sleep(1100)
await zoom(-120, 22)
o = await overlap()
assert(o.pairs === 0, `放大后标签重叠: ${JSON.stringify(o)}`)
await cdp.shot('data/qa/r146-3-leaf.png')

// 4. 单击节点出详情卡
await cdp.evaluate(`return (() => { document.querySelectorAll('.ax-btn')[0].click() })()`)
await sleep(1100)
const pt = await cdp.evaluate(`return (() => {
  const m = globalThis.__atlasPts
  const rect = document.querySelector('.ax-stage canvas').getBoundingClientRect()
  let best = null, bestD = 1e9
  for (const [id, p] of m) {
    const d = Math.hypot(p.x - rect.width / 2, p.y - rect.height / 2)
    if (d < bestD) { bestD = d; best = [p.x, p.y] }
  }
  return { pt: best, off: [rect.left, rect.top] }
})()`)
const X = pt.off[0] + pt.pt[0]
const Y = pt.off[1] + pt.pt[1]
const clickAt = (extra = {}) =>
  cdp.cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: X, y: Y, button: 'left', clickCount: 1, ...extra })
    .then(() => cdp.cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: X, y: Y, button: 'left', clickCount: 1, ...extra }))
await clickAt()
await sleep(600)
const card = await cdp.evaluate(`return (() => {
  const c = document.querySelector('.ax-card')
  if (!c) return null
  return { name: c.querySelector('b')?.textContent, path: c.querySelector('.ax-cd-path')?.textContent,
           lit: c.querySelectorAll('.ax-cd-diff i.lit').length }
})()`)
assert(card && card.name, '单击没有出详情卡')
assert(card.path && card.path.includes('/'), `详情卡路径不对: ${JSON.stringify(card)}`)
await cdp.shot('data/qa/r146-4-card.png')

// 5. 双击压近
const before = await cdp.evaluate(`return globalThis.__atlasBoxes.length`)
await cdp.evaluate(`return (() => {
  const el = document.querySelector('.ax-stage canvas')
  el.dispatchEvent(new MouseEvent('dblclick', { clientX: ${X}, clientY: ${Y}, bubbles: true }))
})()`)
await sleep(1100)
const afterBoxes = await cdp.evaluate(`return globalThis.__atlasBoxes.length`)
assert(afterBoxes !== before, `双击后视图没有变化: ${before} -> ${afterBoxes}`)
await cdp.shot('data/qa/r146-5-focus.png')

const errs = cdp.errors()
assert(errs.length === 0, `控制台报错: ${JSON.stringify(errs.slice(0, 3))}`)

await cdp.cmd('Page.stopScreencast').catch(() => {})
await cdp.close()
console.log(`R146 通过：${scale}，三档缩放零重叠，点选与聚焦可用`)