import { join } from 'node:path'
import { Cdp, sleep } from './cdp.mjs'
const root = join(import.meta.dirname, '..', '..')
const cdp = await Cdp.connect(20)
await cdp.metrics(1444, 881)
await cdp.nav('/handwrite')
await sleep(1400)
await cdp.evaluate("document.querySelector('.hcard')?.click(); await new Promise(r => setTimeout(r, 1000)); return 1")
await cdp.evaluate("document.querySelectorAll('.lv')[0]?.click(); await new Promise(r => setTimeout(r, 600)); return 1")
await cdp.evaluate("document.querySelector('.enter')?.click(); await new Promise(r => setTimeout(r, 1600)); return 1")
await sleep(800)
const st = `return {
  step: document.querySelector('.goal-step')?.textContent?.trim(),
  bubble: !!document.querySelector('.bubble'),
  act: !!document.querySelector('.act'),
  foot: document.querySelector('.foot-text')?.textContent?.trim()
}`
const sk = await cdp.evaluate('return document.querySelector(".ce-ta").value')
await cdp.evaluate(`const ta=document.querySelector('.ce-ta'); ta.value=${JSON.stringify(sk.replace(/function reactive\(target\) \{[^}]*\}/, 'function reactive(target) {\n  return target\n}'))}; ta.dispatchEvent(new InputEvent('input',{bubbles:true})); return 1`)
await sleep(200)
await cdp.evaluate("document.querySelector('.ignite').click(); await new Promise(r => setTimeout(r, 2400)); return 1")
console.log('跑绿后:', JSON.stringify(await cdp.evaluate(st)))
await cdp.evaluate("document.querySelector('.act').click(); return 1")
console.log('点act即刻:', JSON.stringify(await cdp.evaluate(st)))
await sleep(150)
console.log('+150ms:', JSON.stringify(await cdp.evaluate(st)))
await sleep(1500)
console.log('+1650ms:', JSON.stringify(await cdp.evaluate(st)))
await cdp.close()
