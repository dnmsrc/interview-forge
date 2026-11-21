// r81b：窄窗口（用户实际是 1200×825）下顶栏不挤
import { Cdp, sleep } from '../../scripts/qa/cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1200, 825)
await cdp.evaluate(`try { localStorage.setItem('forge.hw.prelude.mini-deep-clone.lv1','1') } catch {}; return 1`)
await cdp.nav('/handwrite/fe-deep-clone/lv1')
await sleep(2400)
await cdp.evaluate(`(() => {
  const ta = document.querySelector('.ce-ta')
  ta.value = ta.value.replace('if(!value) return value', 'if(!value) return value\\n  if (Array.isArray(value)) return value.slice()')
  ta.dispatchEvent(new Event('input', { bubbles: true }))
  return 1
})()`)
await sleep(300)
await cdp.evaluate(`document.querySelector('.reset')?.click(); return 1`)
await sleep(350)
const m = await cdp.evaluate(`return {
  overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
  topW: document.querySelector('.top')?.getBoundingClientRect().width,
  popRight: document.querySelector('.reset-pop')?.getBoundingClientRect().right,
  winW: window.innerWidth
}`)
await cdp.shot('data/qa/r81-e-narrow.png')
console.log(JSON.stringify(m))
await cdp.metrics(1444, 881)
await cdp.close()