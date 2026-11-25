// r136-own-script.mjs —— 运行脚本允许用户自己写；没有脚本点运行也必须真跑出东西
//
// 背景（用户报的）：他自己写代码点运行「一点动静都没有」。
// 根因两条：① 空 driver 直接返回 NoScenario 错误，代码根本没执行；
//          ② 旧 runNow 改走 ask()，而 bot 正在回话时 ask 被 asking 挡掉，静默 return。
//
// ⚠️ 只在这道 scratch 空题上打字；真实在写的题一律不 fill。
import { Cdp, sleep } from './cdp.mjs'

const OUT = 'data/qa'
const ID = 'fe-reactivity-from-scratch'
const main = await Cdp.connect()

const code = "const add = (a, b) => a + b\nconsole.log('sum', add(1, 2))"
const badCode = "const o = null\nconsole.log('before')\no.x = 1"
const ownScript = "check('add 能算 1+2', () => { same(add(1, 2), 3) })"
const ctrlScript = "check('add 能算 2+3', () => { same(add(2, 3), 5) })"

await main.metrics(1440, 660)
await main.nav('/handwrite/' + ID)
await sleep(2200)

// 0) 先从 IPC 清成空壳，保证这是可写的一张白纸。
// 不走 Page.reload：dev 实例在 main 变更后会整体重启，reload 撞上重启窗口就白屏。
// 走一次「列表 → 题目」的真实导航，组件会重新挂载，也就能确认 code/driver 是从库里读的。
await main.evaluate(`await window.forge.handwrite.coachCode(${JSON.stringify(ID)}, ''); await window.forge.handwrite.coachSaveScript(${JSON.stringify(ID)}, ''); return 1;`)
await main.nav('/handwrite')
await sleep(700)
await main.nav('/handwrite/' + ID)
await sleep(1800)
await main.waitFor(`!!document.querySelector('.ce-ta')`, 15000, 'editor-mounted')

// [1] 后端：没有运行脚本 → 照样跑顶层，返回 bare + 输出
const r1 = await main.evaluate(`
  return await window.forge.handwrite.coachRun(${JSON.stringify(ID)}, ${JSON.stringify(code)}, '')
`)
console.log('[1] 空脚本也执行顶层:',
  r1 && r1.bare === true && !r1.error && r1.logs.some((l) => /sum 3/.test(l.text)) ? 'PASS' : 'FAIL',
  JSON.stringify({ bare: r1?.bare, err: r1?.error?.message, logs: r1?.logs?.map((l) => l.text) }))

// [2] 后端：顶层抛错 → 带上能定位的行号（不是静默）
const r2 = await main.evaluate(`
  return await window.forge.handwrite.coachRun(${JSON.stringify(ID)}, ${JSON.stringify(badCode)}, '')
`)
console.log('[2] 顶层异常带行号:',
  r2 && r2.bare === true && r2.error && r2.error.line === 3 ? 'PASS' : 'FAIL',
  JSON.stringify({ line: r2?.error?.line, msg: r2?.error?.message, logs: r2?.logs?.map((l) => l.text) }))

// [3] UI：写了代码、没有脚本、直接点运行 → 必须出现 bare 提示 + 输出，而不是空态
const filled = await main.fill('.ce-ta', code)
await sleep(700)
const codeNow = await main.evaluate(`const t = document.querySelector('.ce-ta'); return t ? t.value.slice(0, 40) : '';`)
console.log('[3a] 代码已进编辑器:', /add/.test(codeNow) ? 'PASS' : 'FAIL', JSON.stringify({ filled, codeNow }))
await main.evaluate(`
  const b = [...document.querySelectorAll('.pane.resp .pane-head button')].find((e) => (e.textContent || '').trim() === '运行');
  if (b) b.click();
  return !!b;
`)
await main.waitFor(`!!document.querySelector('.pane.resp .bare-note')`, 8000, 'bare-note')
const ui1 = await main.evaluate(`
  const note = document.querySelector('.pane.resp .bare-note');
  const logs = [...document.querySelectorAll('.pane.resp .out .logline .tx')].map((e) => e.textContent.trim());
  const empty = !!document.querySelector('.pane.resp .resp-empty');
  return { note: note ? note.textContent.replace(/\\s+/g, ' ').trim().slice(0, 60) : '', logs, empty };
`)
console.log('[3] UI 点运行有动静:', ui1.note && !ui1.empty && ui1.logs.some((t) => /sum 3/.test(t)) ? 'PASS' : 'FAIL', JSON.stringify(ui1))
await main.shot(`${OUT}/r136-1-bare.png`)

// [4] UI：自己写运行脚本 → 跑这段 → 绿
await main.clickText('脚本', { exact: true })
await sleep(400)
await main.waitFor(`!!document.querySelector('.pane.resp .script-ta')`, 8000, 'script-editor')
const edOpen = await main.evaluate(`return !!document.querySelector('.pane.resp .script-ta');`)
await main.fill('.script-ta', ownScript)
await sleep(300)
await main.evaluate(`
  const b = [...document.querySelectorAll('.pane.resp .script-actions button')].find((e) => /跑这段/.test(e.textContent || ''));
  if (b) b.click();
  return !!b;
`)
await main.waitFor(`document.querySelectorAll('.pane.resp .cases .case').length > 0`, 10000, 'case')
const ui2 = await main.evaluate(`
  const cs = [...document.querySelectorAll('.pane.resp .cases .case')].map((e) => ({
    ok: e.classList.contains('ok'), name: (e.querySelector('.case-name')?.textContent || '').trim()
  }));
  return { edOpenBefore: ${edOpen}, cs, closed: !document.querySelector('.pane.resp .script-ta') };
`)
console.log('[4] 自己写脚本并跑:', ui2.cs.length === 1 && ui2.cs[0].ok && /add 能算/.test(ui2.cs[0].name) && ui2.closed ? 'PASS' : 'FAIL', JSON.stringify(ui2))
await main.shot(`${OUT}/r136-2-own-script.png`)

// [5] 清空脚本 → 收起（落库）→ 再运行回到只跑顶层
await main.clickText('脚本', { exact: true })
await sleep(400)
await main.waitFor(`!!document.querySelector('.pane.resp .script-ta')`, 8000, 'script-editor-5')
await main.fill('.script-ta', '')
await sleep(200)
await main.clickText('收起', { exact: true })
await sleep(500)
const persisted = await main.evaluate(`
  const s = await window.forge.handwrite.coachOpen(${JSON.stringify(ID)});
  return s ? s.driver : 'no-session';
`)
await main.evaluate(`
  const b = [...document.querySelectorAll('.pane.resp .pane-head button')].find((e) => (e.textContent || '').trim() === '运行');
  if (b) b.click();
  return !!b;
`)
await sleep(1400)
const ui3 = await main.evaluate(`
  return {
    note: !!document.querySelector('.pane.resp .bare-note'),
    cases: document.querySelectorAll('.pane.resp .cases .case').length,
    empty: !!document.querySelector('.pane.resp .resp-empty')
  };
`)
console.log('[5] 清空脚本持久化并回到顶层运行:', persisted === '' && ui3.note && ui3.cases === 0 && !ui3.empty ? 'PASS' : 'FAIL', JSON.stringify({ persisted, ...ui3 }))

// [6] Ctrl + Enter 直接跑编辑框里的脚本
await main.clickText('脚本', { exact: true })
await sleep(400)
await main.waitFor(`!!document.querySelector('.pane.resp .script-ta')`, 8000, 'script-editor-6')
await main.fill('.script-ta', ctrlScript)
await sleep(250)
await main.clickSel('.script-ta')
await sleep(150)
await main.cmd('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, modifiers: 2 })
await sleep(60)
await main.cmd('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, modifiers: 2 })
await main.waitFor(`document.querySelectorAll('.pane.resp .cases .case.ok').length > 0`, 10000, 'ctrl-enter-case')
const ui4 = await main.evaluate(`
  return { names: [...document.querySelectorAll('.pane.resp .cases .case .case-name')].map((e) => e.textContent.trim()) };
`)
console.log('[6] Ctrl+Enter 跑脚本:', ui4.names.some((n) => /2\+3/.test(n)) ? 'PASS' : 'FAIL', JSON.stringify(ui4))

// [7] 窄窗 900x620：头部不被「脚本」按钮挤爆
await main.metrics(900, 620)
await sleep(600)
const head = await main.evaluate(`
  const h = document.querySelector('.pane.resp .pane-head');
  if (!h) return null;
  return {
    over: Math.round(h.scrollWidth - h.clientWidth),
    btns: [...h.querySelectorAll('button')].map((b) => (b.textContent || '').trim().slice(0, 6))
  };
`)
console.log('[7] 窄窗头部:', head && head.over <= 1 && head.btns.includes('脚本') ? 'PASS' : 'FAIL', JSON.stringify(head))
await main.shot(`${OUT}/r136-3-narrow.png`)

// [7b] 浏览器风格代码（他截图里那种）：点运行要有明确反馈，且要说清「沙箱没有 DOM」，
//      不能套「你没定义 DOMParser」——那会教他去写一个假的全局变量。
await main.metrics(1440, 660)
await sleep(400)

// [9] 编辑框开着、内容改了但还没「跑这段」→ 点顶部「运行」必须跑草稿，不能拿旧脚本糊弄
await main.clickText('脚本', { exact: true })
await sleep(400)
await main.waitFor(`!!document.querySelector('.pane.resp .script-ta')`, 8000, 'editor-9')
await main.fill('.script-ta', "check('add 能算 4+4', () => { same(add(4, 4), 8) })")
await sleep(300)
await main.evaluate(`
  const b = [...document.querySelectorAll('.pane.resp .pane-head button')].find((e) => (e.textContent || '').trim() === '运行');
  if (b) b.click();
  return !!b;
`)
await main.waitFor(`[...document.querySelectorAll('.pane.resp .cases .case .case-name')].some((e) => e.textContent.includes('4+4'))`, 10000, 'run-draft')
const ui5 = await main.evaluate(`
  return {
    names: [...document.querySelectorAll('.pane.resp .cases .case .case-name')].map((e) => e.textContent.trim()),
    closed: !document.querySelector('.pane.resp .script-ta')
  };
`)
console.log('[9] 编辑框开着点运行跑草稿:', ui5.names.some((n) => n.includes('4+4')) && ui5.closed ? 'PASS' : 'FAIL', JSON.stringify(ui5))

const browserCode = [
  'class Browser {',
  '  parseDOM(domStr) {',
  '    return new DOMParser().parseFromString(domStr, "text/html")',
  '  }',
  '}',
  'const b = new Browser()',
  'console.log(b.parseDOM("<div>a</div>"))'
].join('\n')
const r3 = await main.evaluate(`
  return await window.forge.handwrite.coachRun(${JSON.stringify(ID)}, ${JSON.stringify(browserCode)}, '')
`)
console.log('[7b] 浏览器 API 有指向性诊断:',
  r3?.error?.diag && /DOMParser/.test(r3.error.diag.title) && /没有浏览器 API|纯 JS/.test(r3.error.diag.title) ? 'PASS' : 'FAIL',
  JSON.stringify({ title: r3?.error?.diag?.title, line: r3?.error?.line, fix: (r3?.error?.diag?.fix || '').slice(0, 60) }))

const errs = main.consoleErrors.filter((e) => !/DevTools|Autofill|Electron Security/i.test(e.text))
console.log('[8] console 错误:', errs.length, JSON.stringify(errs.slice(0, 3)))

// 收尾：把这道 scratch 题清回空壳
await main.evaluate(`await window.forge.handwrite.coachCode(${JSON.stringify(ID)}, ''); await window.forge.handwrite.coachSaveScript(${JSON.stringify(ID)}, ''); return 1;`)
await main.close()