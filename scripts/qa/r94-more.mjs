import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)

const body = [
  'const stops = [...document.querySelectorAll(".stop")].map((el) => {',
  '  const d = el.querySelector(".disc").getBoundingClientRect();',
  '  return { cx: Math.round(d.x + d.width / 2), cy: Math.round(d.y + d.height / 2), disp: getComputedStyle(el).display, h: Math.round(el.getBoundingClientRect().height) };',
  '});',
  'const map = document.querySelector(".map").getBoundingClientRect();',
  'const segs = [...document.querySelectorAll("svg.rail path.seg")].map((p) => p.getAttribute("d"));',
  'const beds = document.querySelectorAll("svg.rail path.bed").length;',
  'return { map: { x: Math.round(map.x), y: Math.round(map.y), w: Math.round(map.width), h: Math.round(map.height) }, stops, segs, beds };'
].join('\n')

for (const [id, file] of [['fe-reactivity-from-scratch', 'r94-c-9'], ['fe-this-bind', 'r94-d-bind']]) {
  await cdp.nav('/handwrite/' + id)
  await sleep(2200)
  await cdp.evaluate('const b = document.querySelector(".pre-back"); if (b) { b.click(); return true } return false')
  await sleep(900)
  console.log(id, JSON.stringify(await cdp.evaluate(body)))
  await cdp.shot('data/qa/' + file + '-map.png')
}

await cdp.close()