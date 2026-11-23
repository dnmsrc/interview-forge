// r135b-narrow-key.mjs —— 窄窗下编辑器头不挤爆 + Ctrl+Shift+F 快捷键真的落到格式化
//
// ⚠️ 只在空题上打字：真实在写的题（fe-deep-clone / fe-browser-render）绝不 fill，
// 每敲一下都会触发防抖保存，覆盖掉人家正在写的东西。
import { Cdp, sleep } from './cdp.mjs'

const PORT = process.env.QA_PORT || '9222'
const OUT = 'data/qa'
const SCRATCH = 'fe-reactivity-from-scratch'

const main = await Cdp.connect()
await main.metrics(900, 620)
await main.nav('/handwrite/' + SCRATCH)
await sleep(2400)
const empty = await main.evaluate(`const s = await window.forge.handwrite.coachOpen(${JSON.stringify(SCRATCH)}); return s ? s.code : 'no-session';`)
console.log('[0] 空题检查:', empty === '' ? 'PASS' : 'SKIP（这道题上有代码，不覆盖）', JSON.stringify(empty))

const head = await main.evaluate(`
  const h = document.querySelector('.pane.ed .pane-head');
  if (!h) return null;
  const items = [...h.children].map(el => ({ t: (el.textContent || '').trim().slice(0, 12), w: Math.round(el.getBoundingClientRect().width) }));
  return { over: Math.round(h.scrollWidth - h.clientWidth), h: Math.round(h.getBoundingClientRect().height), items };
`)
console.log('[1] 窄窗编辑器头:', head && head.over <= 1 ? 'PASS' : 'FAIL', JSON.stringify(head))

if (empty === '') {
  // 快捷键：先点进代码区（keydown 挂在 textarea 上），再发 Ctrl+Shift+F
  await main.fill('.ce-ta', 'function f(){if(!x){return 1}}')
  await sleep(300)
  await main.clickSel('.ce-ta')
  await sleep(200)
  await main.cmd('Input.dispatchKeyEvent', { type: 'keyDown', key: 'F', code: 'KeyF', windowsVirtualKeyCode: 70, nativeVirtualKeyCode: 70, modifiers: 2 | 8 })
  await sleep(60)
  await main.cmd('Input.dispatchKeyEvent', { type: 'keyUp', key: 'F', code: 'KeyF', windowsVirtualKeyCode: 70, nativeVirtualKeyCode: 70, modifiers: 2 | 8 })
  await sleep(600)
  const after = await main.evaluate(`
    const ta = document.querySelector('.ce-ta');
    const v = ta ? ta.value : '';
    return { v: v.split('\\n').slice(0, 5), changed: v.includes('\\n') };
  `)
  console.log('[2] Ctrl+Shift+F:', after.changed ? 'PASS' : 'FAIL', JSON.stringify(after))
  await main.shot(`${OUT}/r135-4-narrow.png`)
  // 它本来是空的，清回去
  await main.evaluate(`await window.forge.handwrite.coachCode(${JSON.stringify(SCRATCH)}, ''); return 1;`)
}

const errs = main.consoleErrors.filter((e) => !/DevTools|Autofill|Electron Security/i.test(e.text))
console.log('[3] console 错误:', errs.length, JSON.stringify(errs.slice(0, 3)))
await main.close()