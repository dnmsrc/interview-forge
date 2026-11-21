// R76 窄窗：1024 宽下第一屏还看不看得清（右栏挤不挤、代码会不会横向溢出）
import { join } from 'node:path'
import { Cdp, sleep } from './cdp.mjs'
const root = join(import.meta.dirname, '..', '..')
const cdp = await Cdp.connect(30)
const shot = (n) => cdp.shot(join(root, 'data', 'qa', n))

await cdp.metrics(1024, 720)
await cdp.nav('/handwrite')
await sleep(1400)
await cdp.evaluate(`try { for (const k of Object.keys(localStorage)) if (k.startsWith('forge.hw.prelude.')) localStorage.removeItem(k) } catch {}; return 1`)
await cdp.evaluate("document.querySelector('.hcard')?.click(); await new Promise(r => setTimeout(r, 900)); return 1")
await cdp.evaluate("document.querySelectorAll('.lv')[0]?.click(); await new Promise(r => setTimeout(r, 600)); return 1")
await cdp.evaluate("document.querySelector('.enter')?.click(); await new Promise(r => setTimeout(r, 1600)); return 1")
await sleep(800)
await shot('r76-f-narrow.png')
console.log(JSON.stringify(await cdp.evaluate(`return (() => {
  const code = document.querySelector('.pre-code')
  const p = document.querySelector('.prelude')
  return {
    prelude: !!p, codeOverflowX: code ? code.scrollWidth > code.clientWidth + 1 : null,
    codeW: code?.clientWidth, sideW: document.querySelector('.pre-side')?.clientWidth,
    footBottom: document.querySelector('.pre-foot')?.getBoundingClientRect().bottom,
    winH: innerHeight
  }
})()`), null, 1))
await cdp.close()