import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()

const body = [
  'const q = (s) => document.querySelector(s);',
  'const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] };',
  'const stops = [...document.querySelectorAll(".stop")].map((el) => { const d = el.querySelector(".disc").getBoundingClientRect(); return Math.round(d.x + d.width / 2) + "," + Math.round(d.y + d.height / 2) });',
  'const stage = q(".stage");',
  'return { vw: innerWidth, vh: innerHeight, scrollW: document.documentElement.scrollWidth, scrollH: document.documentElement.scrollHeight,',
  '  intel: box(q(".intel")), map: box(q(".map")), hint: box(q(".map-hint")), act: box(q(".act")), stageJustify: stage ? getComputedStyle(stage).justifyContent : null, stages: stage ? getComputedStyle(stage).height : null, stops };'
].join('\n')

for (const [id, w, h] of [['fe-deep-clone', 1444, 600], ['fe-deep-clone', 1000, 760], ['fe-reactivity-from-scratch', 1000, 760], ['fe-deep-clone', 1180, 700]]) {
  await cdp.metrics(w, h)
  await cdp.nav('/handwrite/' + id)
  await sleep(2000)
  await cdp.evaluate('const b = document.querySelector(".pre-back"); if (b) { b.click(); return true } return false')
  await sleep(800)
  console.log(id, w + 'x' + h, JSON.stringify(await cdp.evaluate(body)))
}

await cdp.close()