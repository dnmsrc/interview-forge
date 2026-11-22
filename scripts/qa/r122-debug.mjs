/**
 * R122：复现「调试功能无法使用」。
 *
 * 走界面点「调试」，看 toast / 调试状态 / 截图。不碰用户库（隔离实例 9223）。
 * 跑法：QA_PORT=9223 QA_QUIET=1 node scripts/qa/r122-debug.mjs
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)

await cdp.nav('/handwrite/fe-deep-clone')
await sleep(2600)

const pre = await cdp.evaluate(`
  return {
    code: document.querySelector('.ed-scroll textarea')?.value?.slice(0, 120) ?? '(编辑器读不到)',
    btn: !!document.querySelector('.pane-head .btn.sm'),
    btnText: [...document.querySelectorAll('.pane-head button')].map(b => b.innerText.trim()).join(' | ')
  }
`)
console.log('页面状态 =', JSON.stringify(pre, null, 2))

// 捕获 toast 文本：toast 容器如果存在
await cdp.evaluate(`
  window.__toastLog = []
  const obs = new MutationObserver(() => {
    const t = document.querySelector('.toast-wrap, .toasts, [class*="toast"]')
    if (t && t.innerText) window.__toastLog.push(t.innerText.trim())
  })
  obs.observe(document.body, { childList: true, subtree: true })
  return 1
`)

await cdp.evaluate(`document.querySelector('.pane-head .btn.sm')?.click(); return 1`)
console.log('已点「调试」，等 8 秒…')
await sleep(8000)

const st = await cdp.evaluate(`
  return {
    toasts: (window.__toastLog || []).slice(-5),
    dbgBar: !!document.querySelector('.dbg-bar'),
    dbgStatus: document.querySelector('.dbg-status')?.innerText ?? null,
    dbgNote: document.querySelector('.dbg-note')?.innerText ?? null,
    dbgErr: document.querySelector('.dbg-err')?.innerText ?? null,
    tab: document.querySelector('.tiny-seg')?.innerText ?? null,
    vars: [...document.querySelectorAll('.var-row')].slice(0, 5).map(v => v.innerText.replace(/\\n/g, ' ')),
    line: document.querySelector('.ed-scroll .dbg-line') ? '有暂停行' : '无暂停行'
  }
`)
console.log('调试状态 =', JSON.stringify(st, null, 2))

await cdp.shot('data/qa/r122-debug.png')
await cdp.close()
