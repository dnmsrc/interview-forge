/**
 * r157：知识星海的旋转轴心（pivot）——「绕我按下的那颗星转」
 *
 *   1 按在节点上 → 绕它转，它自己的屏幕位置必须一动不动（这是「圆心」的硬定义，
 *     不是「看起来差不多」；旧实现绕树心转，这个点会被甩出几百像素）
 *   2 换轴心那一刻画面不跳（按下前后所有节点位移 < 1px）
 *   3 按在空白处 → 绕光标附近这片内容的加权重心转，圆心同样钉住
 *   4 单击点中节点后轴心跟着它，下次拖动不用重新按
 *   5 复位把轴心交还树心
 *
 * 三个坑：
 *   - canvas 上合成 PointerEvent 用页面坐标，__atlasPts 里是画布内坐标，必须加 rect 偏移
 *   - 隐藏窗口里 rAF 会被节流，必须手推 __atlasStep + __atlasRender 才能测到真实投影
 *   - pivotTip 是 Vue ref，同一个求值里同步读 DOM 只能读到上一帧的值，必须 await 一次
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)

const PREF_KEYS = ['atlas.mode.v1', 'atlas.solo.v1']
const prefs = await cdp.evaluate(`
  const out = {}
  for (const k of ${JSON.stringify(PREF_KEYS)}) out[k] = localStorage.getItem(k)
  return out
`)

await cdp.nav('/atlas')
await sleep(2800)

/** 进入全览、关掉专注：上一轮 QA 可能把它持久化了，否则「可见节点」测的是 solo */
const boot = await cdp.evaluate(`
  globalThis.__atlasSetSolo && globalThis.__atlasSetSolo(false)
  const b = [...document.querySelectorAll('.ax-seg button')].find((x) => x.textContent.trim() === '全览')
  b && b.click()
  for (let i = 0; i < 40; i++) globalThis.__atlasStep()
  globalThis.__atlasRender()
  return { nodes: globalThis.__atlasNodes.length, pts: globalThis.__atlasPts.size, dark: globalThis.__atlasTone().dark }
`)
console.log('启动：', JSON.stringify(boot))

const HELPERS = `
  const c = document.querySelector('.ax-stage canvas')
  const b = c.getBoundingClientRect()
  const mk = (type, x, y, button, buttons) => new PointerEvent(type, {
    bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse',
    clientX: x, clientY: y, button, buttons
  })
  const snap = () => {
    const out = {}
    let i = 0
    for (const [id, at] of globalThis.__atlasPts) if (i++ % 4 === 0) out[id] = [at.x, at.y]
    return out
  }
  const maxDelta = (a, b2) => {
    let m = 0, n = 0
    for (const k in a) {
      const q = b2[k]
      if (!q) continue
      m = Math.max(m, Math.hypot(a[k][0] - q[0], a[k][1] - q[1]))
      n++
    }
    return { max: +m.toFixed(2), n }
  }
  /** 挑一个「偏离画面中心、且按上去就该命中它」的节点 */
  const pickTarget = (minD, depthMin) => {
    const cx = b.width / 2, cy = b.height / 2
    for (const n of globalThis.__atlasNodes) {
      const at = globalThis.__atlasPts.get(n.id)
      if (!at || n.depth < depthMin) continue
      if (Math.hypot(at.x - cx, at.y - cy) < minD) continue
      if (globalThis.__atlasPick(at.x, at.y) !== n.id) continue
      return { id: n.id, name: n.name, at: { x: at.x, y: at.y } }
    }
    return null
  }
`

/* --------------------------- 1 按在节点上：圆心钉住 --------------------------- */
const t1 = await cdp.evaluate(`
  ${HELPERS}
  const target = pickTarget(260, 2)
  if (!target) return { ok: false, why: '没有既偏离中心、又能稳定命中的可见节点' }

  // 先看「换轴心」这一步本身跳不跳：只按下、不动，全场位移应该为 0
  const s0 = snap()
  const px = b.left + target.at.x, py = b.top + target.at.y
  c.dispatchEvent(mk('pointerdown', px, py, 0, 1))
  globalThis.__atlasRender()
  const s1 = snap()
  const jump = maxDelta(s0, s1)
  const pv = globalThis.__atlasPivot()

  // 再转 156px：被选为轴心的那点必须 0 位移，其余点绕着它扫过去
  const track = []
  const others = []
  for (let i = 1; i <= 6; i++) {
    c.dispatchEvent(mk('pointermove', px + i * 26, py + i * 4, 0, 1))
    globalThis.__atlasRender()
    const at = globalThis.__atlasPts.get(target.id)
    track.push(at ? +Math.hypot(at.x - target.at.x, at.y - target.at.y).toFixed(3) : null)
    const s = snap()
    let sum = 0, n = 0
    for (const k in s1) {
      const q = s[k]
      if (!q || k === target.id) continue
      sum += Math.hypot(s1[k][0] - q[0], s1[k][1] - q[1])
      n++
    }
    others.push(n ? +(sum / n).toFixed(2) : 0)
  }
  c.dispatchEvent(mk('pointerup', px + 156, py + 24, 0, 0))
  return {
    ok: true, target: target.name, id: target.id,
    pivotName: pv.name, pivotIsNode: pv.name === target.name,
    jump: jump.max, jumpN: jump.n, track, others
  }
`)
console.log('① 绕节点转：', JSON.stringify(t1))

/* -------------------- 截图 A：绕某个节点转（圈落在星上） -------------------- */
const shotA = await cdp.evaluate(`
  ${HELPERS}
  const t = pickTarget(120, 1)
  if (!t) return { ok: false, why: '没有可截图的主枝节点' }
  const px = b.left + t.at.x, py = b.top + t.at.y
  c.dispatchEvent(mk('pointerdown', px, py, 0, 1))
  for (let i = 1; i <= 3; i++) c.dispatchEvent(mk('pointermove', px + i * 16, py + i * 5, 0, 1))
  for (let i = 0; i < 24; i++) globalThis.__atlasStep()
  globalThis.__atlasRender()
  // Vue 的 DOM 更新是微任务，同步读 .ax-pivot 只能读到上一帧
  await new Promise((r) => setTimeout(r, 0))
  return {
    ok: true, node: t.name,
    tip: document.querySelector('.ax-pivot')?.textContent || '',
    glow: +globalThis.__atlasPivot().glow.toFixed(2)
  }
`)
console.log('截图A（绕节点）：', JSON.stringify(shotA))
await cdp.shot('data/qa/r157-pivot-node.png')
await cdp.evaluate(`
  const c = document.querySelector('.ax-stage canvas')
  c.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, pointerType: 'mouse' }))
  return true
`)
await sleep(150)

/* --------------------------- 2 空白处：绕这一片的重心 --------------------------- */
const t2 = await cdp.evaluate(`
  ${HELPERS}
  const cx = b.width / 2, cy = b.height / 2
  // 找一个节点，在它旁边「不在其命中半径内」的地方按下：pick 不中，但 240px 内有内容
  const OFFS = [[34, 26], [-38, 24], [30, -34], [-32, -30], [58, 0], [0, 62]]
  let spot = null
  for (const n of globalThis.__atlasNodes) {
    const at = globalThis.__atlasPts.get(n.id)
    if (!at || n.depth < 2) continue
    if (Math.hypot(at.x - cx, at.y - cy) < 200) continue
    for (const [ox, oy] of OFFS) {
      const x = at.x + ox, y = at.y + oy
      if (x < 60 || y < 60 || x > b.width - 60 || y > b.height - 60) continue
      if (globalThis.__atlasPick(x, y)) continue
      if (Math.hypot(x - cx, y - cy) < 180) continue
      spot = { x, y, near: n.name }
      break
    }
    if (spot) break
  }
  if (!spot) return { ok: false, why: '找不到「不命中节点但附近有内容」的按下点' }

  const px = b.left + spot.x, py = b.top + spot.y
  c.dispatchEvent(mk('pointerdown', px, py, 0, 1))
  globalThis.__atlasRender()
  const pv = globalThis.__atlasPivot()
  const p0 = globalThis.__atlasPivotScreen()
  if (!p0) return { ok: false, why: '轴心投影不可用' }

  const drift = []
  for (let i = 1; i <= 5; i++) {
    c.dispatchEvent(mk('pointermove', px + i * 24, py - i * 10, 0, 1))
    globalThis.__atlasRender()
    const p = globalThis.__atlasPivotScreen()
    drift.push(p ? +Math.hypot(p.x - p0.x, p.y - p0.y).toFixed(3) : null)
  }
  // 停在这里不松手：接着要截「正拖着」的画面
  return {
    ok: true, near: spot.near,
    pivotHasName: !!pv.name, pivot: [+pv.x.toFixed(1), +pv.y.toFixed(1), +pv.z.toFixed(1)],
    drift
  }
`)
console.log('② 绕内容重心转：', JSON.stringify(t2))

/* -------------------- 截图 B：绕一片内容的中心转 -------------------- */
const shotB = await cdp.evaluate(`
  for (let i = 0; i < 24; i++) globalThis.__atlasStep()
  globalThis.__atlasRender()
  await new Promise((r) => setTimeout(r, 0))
  return {
    tip: document.querySelector('.ax-pivot')?.textContent || '',
    glow: +globalThis.__atlasPivot().glow.toFixed(2)
  }
`)
console.log('截图B（绕重心）：', JSON.stringify(shotB))
await cdp.shot('data/qa/r157-pivot-cluster.png')
await cdp.evaluate(`
  const c = document.querySelector('.ax-stage canvas')
  c.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, pointerType: 'mouse' }))
  return true
`)
await sleep(200)

/* --------------------------- 3 点中之后轴心跟着它 --------------------------- */
const t3 = await cdp.evaluate(`
  ${HELPERS}
  const target = pickTarget(40, 2)
  if (!target) return { ok: false, why: '没有可点的节点' }
  const px = b.left + target.at.x, py = b.top + target.at.y
  c.dispatchEvent(mk('pointerdown', px, py, 0, 1))
  c.dispatchEvent(mk('pointerup', px, py, 0, 0))
  const pv = globalThis.__atlasPivot()
  return {
    ok: true, clicked: target.name, pivotName: pv.name,
    sel: globalThis.__atlasSel(), followed: pv.name === target.name
  }
`)
console.log('③ 点中后轴心跟随：', JSON.stringify(t3))

/* --------------------------- 4 复位把轴心交还树心 --------------------------- */
const t4 = await cdp.evaluate(`
  const btn = [...document.querySelectorAll('.ax-btn')].find((x) => x.textContent.trim() === '复位')
  btn && btn.click()
  for (let i = 0; i < 90; i++) globalThis.__atlasStep()
  globalThis.__atlasRender()
  const pv = globalThis.__atlasPivot()
  return { name: pv.name, pos: [+pv.x.toFixed(1), +pv.y.toFixed(1), +pv.z.toFixed(1)] }
`)
console.log('④ 复位后的轴心：', JSON.stringify(t4))

/* ------------------------------ 结论 ------------------------------ */
const ok1 = t1.ok && t1.pivotIsNode && t1.jump < 1 && (t1.track || []).every((v) => v !== null && v < 1)
const ok2 = t2.ok && !t2.pivotHasName && (t2.drift || []).every((v) => v !== null && v < 1)
const ok3 = t3.ok && t3.followed
const ok4 = t4.pos.every((v) => Math.abs(v) < 0.01)
const okTipA = shotA.ok && shotA.tip.includes(shotA.node)
const okTipB = shotB.tip.includes('重心')
console.log(
  `\n结论：换轴心不跳=${ok1} 重心圆心钉住=${ok2} 点击跟随=${ok3} 复位回树心=${ok4} ` +
  `节点提示=${okTipA} 重心提示=${okTipB}`
)

/* ------------------------------ 还原偏好 ------------------------------ */
await cdp.evaluate(`
  const p = ${JSON.stringify(prefs)}
  for (const [k, v] of Object.entries(p)) {
    if (v === null) localStorage.removeItem(k)
    else localStorage.setItem(k, v)
  }
  return true
`)
const restored = await cdp.evaluate(`
  const out = {}
  for (const k of ${JSON.stringify(PREF_KEYS)}) out[k] = localStorage.getItem(k)
  return out
`)
console.log('偏好已还原：', JSON.stringify(restored))

await cdp.close()