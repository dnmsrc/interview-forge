import { join } from 'node:path'
import { Cdp, sleep } from './cdp.mjs'
const root = join(import.meta.dirname, '..', '..')
const cdp = await Cdp.connect(30)
await cdp.metrics(1444, 881)
await cdp.nav('/handwrite')
await sleep(1500)
await cdp.evaluate(`try { for (const k of Object.keys(localStorage)) if (k.startsWith('forge.hw.prelude.')) localStorage.removeItem(k) } catch {}; return 1`)
await cdp.evaluate("document.querySelector('.hcard')?.click(); await new Promise(r => setTimeout(r, 1000)); return 1")
await cdp.evaluate("document.querySelectorAll('.lv')[0]?.click(); await new Promise(r => setTimeout(r, 700)); return 1")
await cdp.evaluate("document.querySelector('.enter')?.click(); await new Promise(r => setTimeout(r, 1800)); return 1")
await sleep(800)
await cdp.evaluate("document.querySelectorAll('.pre-fold > summary')[0]?.click(); await new Promise(r => setTimeout(r, 700)); return 1")
await sleep(700)
console.log(JSON.stringify(await cdp.evaluate(`return (() => {
  const p = document.querySelector('.prelude')
  const f = document.querySelector('.pre-foot')
  return {
    scrollH: p.scrollHeight, clientH: p.clientHeight, scrollTop: p.scrollTop,
    foot: f.getBoundingClientRect().toJSON(),
    preBottom: p.getBoundingClientRect().bottom,
    footVisible: f.getBoundingClientRect().bottom <= p.getBoundingClientRect().bottom + 1 && f.getBoundingClientRect().top >= p.getBoundingClientRect().top
  }
})()`), null, 1))
await cdp.shot(join(root, 'data', 'qa', 'r76-e-approach2.png'))
await cdp.close()