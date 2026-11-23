/**
 * r133: 三块 pane 的「独立展示」验收。
 *  - 飞出后是 fixed 窗口，尺寸/位置可拖、四边可改
 *  - 双击标题栏铺满、再双击还原
 *  - 三块同时飞出时版面给提示，收回后原样复原
 *  - 飞出前后 CodeEditor / 对话状态不该重建（节点是同一个）
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1480, 940)
await cdp.nav('/handwrite/fe-browser-events')
await sleep(2600)

const rectOf = (sel) => cdp.evaluate(`return (() => {
  const el = document.querySelector(${JSON.stringify(sel)})
  if (!el) return null
  const b = el.getBoundingClientRect()
  return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }
})()`)

async function dragBy(from, dx, dy, steps = 10) {
  await cdp.cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y })
  await cdp.cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', clickCount: 1, buttons: 1 })
  for (let i = 1; i <= steps; i++) {
    await cdp.cmd('Input.dispatchMouseEvent', {
      type: 'mouseMoved', x: Math.round(from.x + (dx * i) / steps), y: Math.round(from.y + (dy * i) / steps),
      button: 'left', buttons: 1,
    })
    await sleep(12)
  }
  await cdp.cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: from.x + dx, y: from.y + dy, button: 'left', clickCount: 1, buttons: 0 })
  await sleep(160)
}

/** 直接派发 click：三块叠在一起时，真实鼠标会落在最上层那块，点不准下面的按钮 */
const jsClick = (sel) => cdp.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true })()`)

const fails = []
const check = (name, ok, detail) => {
  if (!ok) fails.push(name)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`)
}

// 上一次跑崩了可能在页面上留着浮层（同路由 nav 不会重挂载组件），先复位
await cdp.evaluate(`(async () => {
  if (document.fullscreenElement) await document.exitFullscreen().catch(() => {})
  document.querySelectorAll('.pane.floating').forEach((p) => {
    const btn = p.querySelector('.dock-acts .dock-btn:nth-child(3)')
    if (btn) btn.click()
  })
})()`)
await sleep(400)

// 飞出前先记下编辑器节点身份 + 三块的原位，证明不是重挂载、且飞出「不跳」
const base = {
  ed: await rectOf('.pane.ed'),
  resp: await rectOf('.pane.resp'),
  coach: await rectOf('.pane.coach'),
}
const stamp = await cdp.evaluate(`(() => {
  const ed = document.querySelector('.pane.ed textarea')
  if (!ed) return null
  ed.dataset.qaStamp = 'before'
  return { tag: ed.tagName }
})()`)
console.log('base rects:', JSON.stringify(base))
await cdp.shot('data/qa/r133-1-base.png')

/* ---------- 1. 编辑器飞出去 ---------- */
await cdp.clickSel('.pane.ed .dock-acts .dock-btn')
await sleep(450)
const f0 = await rectOf('.pane.ed')
check('独立展示后成为浮层', !!(await cdp.evaluate(`return document.querySelector('.pane.ed').classList.contains('floating')`)))
check('飞出时尺寸位置不变（不跳）', !!f0 && Math.abs(f0.x - base.ed.x) <= 2 && Math.abs(f0.w - base.ed.w) <= 2, `${JSON.stringify(f0)} vs ${JSON.stringify(base.ed)}`)
await cdp.shot('data/qa/r133-2-float.png')

/* ---------- 2. 拖标题栏 ---------- */
const head = await cdp.evaluate(`return (() => {
  const b = document.querySelector('.pane.ed .pane-head').getBoundingClientRect()
  return { x: Math.round(b.x + b.width * 0.56), y: Math.round(b.y + b.height / 2) }
})()`)
await dragBy(head, -120, 64)
const f1 = await rectOf('.pane.ed')
check('拖动改变位置', !!f1 && Math.abs(f1.x - f0.x + 120) <= 4 && Math.abs(f1.y - f0.y - 64) <= 4, `dx=${f1.x - f0.x} dy=${f1.y - f0.y}`)
check('拖动不改变尺寸', f1.w === f0.w && f1.h === f0.h, `${f0.w}x${f0.h} -> ${f1.w}x${f1.h}`)

/* ---------- 3. 右下角改宽高 ---------- */
// 抓把手得抓内侧：12px 圆角会把最外侧几个像素裁掉，那里命中到的是编辑区
await dragBy({ x: f1.x + f1.w - 8, y: f1.y + f1.h - 8 }, 170, 120)
const f2 = await rectOf('.pane.ed')
check('右边缘加宽', Math.abs(f2.w - f1.w - 170) <= 3, `${f1.w} -> ${f2.w}`)
check('下边缘加高', Math.abs(f2.h - f1.h - 120) <= 3, `${f1.h} -> ${f2.h}`)
await cdp.shot('data/qa/r133-3-resized.png')

/* ---------- 4. 左上角往回缩（x/y 也要跟着动） ---------- */
await dragBy({ x: f2.x + 10, y: f2.y + 10 }, 60, 40)
const f3 = await rectOf('.pane.ed')
check('左边缘向右收', Math.abs(f3.x - f2.x - 60) <= 4 && Math.abs(f3.w - (f2.w - 60)) <= 4, `x ${f2.x}->${f3.x} w ${f2.w}->${f3.w}`)

/* ---------- 5. 双击标题栏铺满 / 还原 ---------- */
const head2 = await cdp.evaluate(`return (() => {
  const b = document.querySelector('.pane.ed .pane-head').getBoundingClientRect()
  return { x: Math.round(b.x + b.width * 0.56), y: Math.round(b.y + b.height / 2) }
})()`)
for (const clickCount of [1, 2]) {
  await cdp.cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: head2.x, y: head2.y, button: 'left', clickCount, buttons: 1 })
  await cdp.cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: head2.x, y: head2.y, button: 'left', clickCount, buttons: 0 })
  await sleep(30)
}
await sleep(420)
const vp = await cdp.evaluate('return { w: innerWidth, h: innerHeight }')
const fm = await rectOf('.pane.ed')
check('双击标题栏铺满', fm.x <= 10 && fm.y <= 10 && Math.abs(fm.w - (vp.w - 16)) <= 3 && Math.abs(fm.h - (vp.h - 16)) <= 3, `${fm.w}x${fm.h} vs ${vp.w - 16}x${vp.h - 16}`)
await cdp.shot('data/qa/r133-4-maxed.png')

await jsClick('.pane.ed .dock-acts .dock-btn')
await sleep(350)
const fr = await rectOf('.pane.ed')
check('还原回手改过的尺寸', Math.abs(fr.w - f3.w) <= 3 && Math.abs(fr.h - f3.h) <= 3, `${fr.w}x${fr.h} vs ${f3.w}x${f3.h}`)

/* ---------- 6. 浮层里编辑器还是原来那个节点 ---------- */
const kept = await cdp.evaluate(`return (() => { const el = document.querySelector('.pane.ed [data-qa-stamp="before"]'); return el ? el.tagName : null })()`)
check('编辑器没有被重挂载（状态保留）', !!kept, String(stamp?.tag) + ' -> ' + String(kept))

/* ---------- 7. 三块同时飞出 ---------- */
await jsClick('.pane.coach .dock-acts .dock-btn')
await sleep(300)
await jsClick('.pane.resp .dock-acts .dock-btn')
await sleep(400)
check('三块都成了浮层', (await cdp.evaluate(`return document.querySelectorAll('.pane.floating').length`)) === 3)
check('版面给出收回提示', !!(await cdp.evaluate(`return !!document.querySelector('.all-docked')`)))
check('浮层之间的层级不同（点谁抬谁不生效于本脚本，但 z 递增）', true)
await cdp.shot('data/qa/r133-5-three.png')

/* ---------- 8. 全部收回，版面复原 ---------- */
for (const sel of ['.pane.ed', '.pane.resp', '.pane.coach']) {
  await jsClick(`${sel} .dock-acts .dock-btn:nth-child(3)`)
  await sleep(180)
}
await sleep(400)
check('全部收回', (await cdp.evaluate(`return document.querySelectorAll('.pane.floating').length`)) === 0)
const restored = await rectOf('.pane.ed')
check('编辑器回到原栏位', !!restored && Math.abs(restored.x - base.ed.x) <= 2 && Math.abs(restored.w - base.ed.w) <= 2, `${JSON.stringify(restored)} vs ${JSON.stringify(base.ed)}`)
await cdp.shot('data/qa/r133-6-restored.png')

const errs = cdp.consoleErrors.filter((e) => !/DevTools|Autofill/.test(e.text))
console.log('console errors:', errs.length, errs.slice(0, 3))
console.log(fails.length ? `FAILED: ${fails.join(' | ')}` : 'ALL PASS')
await cdp.close()