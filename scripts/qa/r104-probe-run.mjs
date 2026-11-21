/**
 * 直接问引擎：当前这份代码 + 当前这个场景，到底抛了什么。
 * UI 上兜底诊断只说「代码跑出了一处异常」，原话被折叠在 details 里；
 * 这里绕过界面读完整结果，确认是代码的问题还是场景的问题。
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav('/handwrite/fe-deep-clone')
await sleep(2200)

const out = await cdp.evaluate(`
  const code = document.querySelector('.ed-scroll textarea')?.value ?? ''
  const drv = document.querySelector('.drv pre')?.textContent ?? ''
  const r = await window.forge.handwrite.coachRun('fe-deep-clone', code, drv)
  return { code, drv, error: r.error, cases: r.cases, logs: r.logs, ms: r.ms }
`)
console.log(JSON.stringify(out, null, 2).slice(0, 4000))
await cdp.close()