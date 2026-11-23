/**
 * r131: chat panel states — scenario card, active send button, dark theme.
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1480, 940)
await cdp.nav('/handwrite/fe-browser-events')
await sleep(2400)

// jump to a message that carries a scenario card
const hasScenario = await cdp.evaluate(`return (() => {
  const box = [...document.querySelectorAll('.msg.scenario, .msg .scenario')]
  const node = document.querySelector('.scenario')
  if (node) node.scrollIntoView({ block: 'center' })
  return box.length
})()`)
await sleep(600)
console.log('scenario cards:', hasScenario)
await cdp.shot('data/qa/r131-1-scenario.png')

// type into composer -> send button becomes active
await cdp.evaluate(`return (() => {
  const t = document.querySelector('.composer textarea')
  t.focus(); t.value = 'shift 取头部的意思'
  t.dispatchEvent(new Event('input', { bubbles: true }))
  return t.value
})()`)
await sleep(500)
const btn = await cdp.evaluate(`return (() => {
  const b = document.querySelector('.send-btn')
  const cs = getComputedStyle(b)
  return { disabled: b.disabled, bg: cs.backgroundColor, h: Math.round(b.getBoundingClientRect().height) }
})()`)
console.log('send button:', JSON.stringify(btn))
await cdp.shot('data/qa/r131-2-typing.png')

// dark theme
await cdp.evaluate(`return (() => { document.documentElement.setAttribute('data-theme', 'dark'); return document.documentElement.getAttribute('data-theme') })()`)
await sleep(500)
await cdp.shot('data/qa/r131-3-dark.png')

await cdp.close()