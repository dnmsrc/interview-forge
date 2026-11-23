/**
 * r132: chat panel responsive widths (1920 / 1180) + jitter re-check.
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1920, 1000)
await cdp.nav('/handwrite/fe-browser-events')
await sleep(2400)
await cdp.shot('data/qa/r132-1-1920.png')

const probe = `(() => {
  const msgs = [...document.querySelectorAll('.msg')]
  const r = (el) => { const b = el.getBoundingClientRect(); return [Math.round(b.top), Math.round(b.width), Math.round(b.height)] }
  const acts = document.querySelector('.msg .msg-acts')
  return { n: msgs.length, boxes: msgs.map(r), acts: acts ? getComputedStyle(acts).visibility : 'none' }
})()`
const before = await cdp.evaluate(`return ${probe}`)
const at = await cdp.evaluate(`return (() => {
  const vis = [...document.querySelectorAll('.msg')].find((m) => {
    const b = m.getBoundingClientRect()
    return b.top > 120 && b.bottom < window.innerHeight - 140
  })
  if (!vis) return null
  const b = vis.getBoundingClientRect()
  return { x: Math.round(b.left + 30), y: Math.round(b.top + 16) }
})()`)
if (at) { await cdp.mouse(at.x, at.y); await sleep(400) }
const after = await cdp.evaluate(`return ${probe}`)
console.log('1920 widths:', JSON.stringify(before.boxes.slice(0, 3)))
console.log('acts on hover:', after.acts, '| layout identical:', JSON.stringify(before.boxes) === JSON.stringify(after.boxes))

await cdp.metrics(1180, 900)
await sleep(800)
await cdp.shot('data/qa/r132-2-1180.png')
const narrow = await cdp.evaluate(`return (() => {
  const g = document.querySelector('.wbody')
  return { cols: getComputedStyle(g).gridTemplateColumns, w: Math.round(document.querySelector('.coach').getBoundingClientRect().width) }
})()`)
console.log('narrow:', JSON.stringify(narrow))

await cdp.metrics(1480, 940)
await cdp.close()