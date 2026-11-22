/**
 * R122e：验证单步修复 —— 真实代码逐行单步，看状态是否推进。
 * 跑法：QA_PORT=9223 QA_QUIET=1 node scripts/qa/r122e-step.mjs
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav('/handwrite/fe-deep-clone')
await sleep(2400)

const realCode = `function deepClone(value) {
  const copy = { ...value }
  copy.tag = 'cloned'
  return copy
}
`
await cdp.evaluate(`
  const ta = document.querySelector('.ed-scroll textarea')
  ta.value = ${JSON.stringify(realCode)}
  ta.dispatchEvent(new Event('input', { bubbles: true }))
  return 1
`)
await sleep(400)
await cdp.evaluate(`document.querySelector('.pane-head .btn.sm')?.click(); return 1`)
await sleep(6000)
for (let i = 1; i <= 4; i++) {
  const s = await cdp.evaluate(`
    return {
      status: document.querySelector('.dbg-status')?.innerText ?? null,
      vars: [...document.querySelectorAll('.var-row')].map(v => v.innerText.replace(/\\n/g, ' ')).slice(0, 5),
      done: !!document.querySelector('.dbg-bar.done')
    }
  `)
  console.log(`步 ${i} =`, JSON.stringify(s))
  await cdp.evaluate(`[...document.querySelectorAll('.dbg-bar .btn')].find(b => b.innerText.includes('单步跳过'))?.click(); return 1`)
  await sleep(2000)
}
await cdp.shot('data/qa/r122e-steps.png')
await cdp.close()
