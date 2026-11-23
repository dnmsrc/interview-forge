/**
 * r130: bot chat panel redesign check.
 *  - screenshot the chat panel
 *  - hover a message and prove the layout does NOT move (no jitter)
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1480, 940)
await cdp.nav('/handwrite/fe-browser-events')
await sleep(2400)
await cdp.shot('data/qa/r130-1-chat.png')

const probe = `(() => {
  const msgs = [...document.querySelectorAll('.msg')]
  const r = (el) => { const b = el.getBoundingClientRect(); return [Math.round(b.top), Math.round(b.height)] }
  const acts = document.querySelector('.msg .msg-acts')
  const cs = acts ? getComputedStyle(acts) : null
  return {
    n: msgs.length,
    boxes: msgs.map(r),
    acts: cs ? cs.visibility + '/' + cs.opacity : 'none',
    actsH: acts ? Math.round(acts.getBoundingClientRect().height) : 0,
    metaH: (() => { const m = document.querySelector('.m-meta'); return m ? Math.round(m.getBoundingClientRect().height) : -1 })(),
  }
})()`

const before = await cdp.evaluate(`return ${probe}`)
const box = await cdp.evaluate(`return (() => {
  const msgs = [...document.querySelectorAll('.msg')]
  const vis = msgs.find((m) => {
    const b = m.getBoundingClientRect()
    return b.top > 120 && b.bottom < window.innerHeight - 140
  }) || msgs[msgs.length - 1]
  if (!vis) return null
  const b = vis.getBoundingClientRect()
  return { x: Math.round(b.left + 30), y: Math.round(b.top + 16), i: msgs.indexOf(vis) }
})()`)
if (box) {
  await cdp.mouse(box.x, box.y)
  await sleep(400)
}
const after = await cdp.evaluate(`return ${probe}`)
const same = JSON.stringify(before.boxes) === JSON.stringify(after.boxes)
console.log('msgs:', before.n, 'meta height:', before.metaH, 'hovered #', box && box.i)
console.log('acts before hover:', before.acts, '| after hover:', after.acts, '| acts box h:', after.actsH)
console.log('layout identical:', same)
if (!same) {
  const diff = before.boxes.map((b, i) => (JSON.stringify(b) === JSON.stringify(after.boxes[i]) ? null : { i, before: b, after: after.boxes[i] })).filter(Boolean)
  console.log('DIFF:', JSON.stringify(diff))
}
await cdp.shot('data/qa/r130-2-hover.png')

// empty state + composer focus look
await cdp.evaluate(`(() => { const t = document.querySelector('.composer textarea'); t && t.focus(); })()`)
await sleep(300)
await cdp.shot('data/qa/r130-3-composer.png')

await cdp.close()