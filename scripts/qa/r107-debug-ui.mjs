/**
 * r107：验证「断点 + 单步」这条链。
 *
 * 跑法：QA_PORT=9223 QA_QUIET=1 node scripts/qa/r107-debug-ui.mjs
 * 用的是隔离实例（--own-data），不会碰用户正在用的那份数据。
 *
 * 只做两件事：
 *  A. 设断点 → 点调试 → 应该停在第 5 行，变量里有 v / out；单步后变量要变；
 *  B. 死循环代码 → 继续 → 3 秒后应该被「强行按住」，并且能停下来（窗口被回收）。
 */
import { Cdp, sleep } from './cdp.mjs'

const CODE = `function deepClone(v) {
  if (v === null || typeof v !== 'object') return v
  const out = Array.isArray(v) ? [] : {}
  for (const k in v) {
    out[k] = deepClone(v[k])
  }
  return out
}

const src = { a: { b: 1 }, list: [1, 2] }
const copy = deepClone(src)
copy.a.b = 99
console.log('src.a.b =', src.a.b, 'copy.a.b =', copy.a.b)
`

const LOOP = `function spin() {
  let n = 0
  while (true) { n = n + 1 }
}
spin()
`

const log = (...a) => console.log('[r107]', ...a)
const cdp = await Cdp.connect()

async function domClick(expr) {
  await cdp.evaluate(`${expr}; return 1;`)
  await sleep(120)
}
async function clickButton(text) {
  const ok = await cdp.evaluate(`
    const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').trim().includes(${JSON.stringify(text)}));
    if (!b) return 'no-button';
    b.click();
    return 'ok';
  `)
  if (ok !== 'ok') throw new Error(`找不到按钮「${text}」`)
  await sleep(150)
}
const readDbg = () => cdp.evaluate(`
  const q = (s) => document.querySelector(s);
  return {
    bar: !!q('.dbg-bar'),
    status: q('.dbg-status')?.textContent?.trim() ?? '',
    note: q('.dbg-note')?.textContent?.trim() ?? '',
    err: q('.dbg-err .err-t')?.textContent?.trim() ?? '',
    vars: [...document.querySelectorAll('.var-row')].map((r) => ({
      n: r.querySelector('.v-name')?.textContent?.trim(),
      v: r.querySelector('.v-val')?.textContent?.trim()
    })),
    frames: [...document.querySelectorAll('.frame-row')].map((r) => r.textContent.trim()),
    logs: [...document.querySelectorAll('.dbg-logs .logline .tx')].map((x) => x.textContent.trim()),
    active: !!q('.ce-ln.act'),
    bp: document.querySelectorAll('.ce-ln.bp').length
  };
`)

try {
  await cdp.metrics(1444, 881)
  await cdp.nav('/handwrite/fe-deep-clone')
  await cdp.waitFor("document.querySelector('.ce-ta')", 15000, '编辑器')
  await sleep(600)

  /* ---------- A. 断点 + 单步 ---------- */
  await cdp.fill('.ce-ta', CODE)
  await sleep(700)
  await domClick("document.querySelectorAll('.ce-ln')[4].click()")
  await sleep(300)
  const afterBp = await cdp.evaluate("return { bp: document.querySelectorAll('.ce-ln.bp').length, text: document.querySelector('.ce-ln.bp')?.textContent?.trim() }")
  log('设断点后：', afterBp)
  await cdp.shot('data/qa/r107-1-bp.png')

  await clickButton('调试')
  await cdp.waitFor("document.querySelector('.dbg-bar')", 15000, '调试条')
  await sleep(500)
  const p1 = await readDbg()
  log('暂停后：', JSON.stringify(p1, null, 1))
  await cdp.shot('data/qa/r107-2-paused.png')

  await clickButton('单步跳过')
  await sleep(500)
  const p2 = await readDbg()
  log('单步 1 次：', p2.status, '| 变量 =', JSON.stringify(p2.vars), '| act =', p2.active)
  await cdp.shot('data/qa/r107-3-step.png')

  await clickButton('单步跳过')
  await sleep(500)
  const p3 = await readDbg()
  log('单步 2 次：', p3.status, '| 变量 =', JSON.stringify(p3.vars))

  await clickButton('继续')
  await sleep(900)
  const p4 = await readDbg()
  log('继续后：', p4.status, '| err =', p4.err, '| 日志 =', JSON.stringify(p4.logs))
  await cdp.shot('data/qa/r107-4-resume.png')

  await clickButton('停止')
  await sleep(400)
  log('停止后调试条还在吗 =', await cdp.evaluate("return !!document.querySelector('.dbg-bar')"))

  /* ---------- B. 死循环看门狗 ---------- */
  await cdp.fill('.ce-ta', LOOP)
  await sleep(600)
  // 清掉上一轮的断点：代码换过，行号已经没意义
  await cdp.evaluate(`document.querySelectorAll('.ce-ln.bp').forEach((el) => el.click()); return 1;`)
  await sleep(200)
  await clickButton('调试')
  await cdp.waitFor("document.querySelector('.dbg-bar')", 15000, '调试条2')
  await sleep(500)
  const l1 = await readDbg()
  log('死循环 · 刚开始：', l1.status)
  await clickButton('继续')
  await sleep(4500)
  const l2 = await readDbg()
  log('死循环 · 继续后 4.5s：', l2.status, '| note =', l2.note.slice(0, 80))
  await cdp.shot('data/qa/r107-5-watchdog.png')
  await clickButton('停止')
  await sleep(600)
  const portAlive = await cdp.evaluate('return 1').catch(() => null)
  log('停止后页面还活着 =', portAlive === 1)

  const errors = cdp.errors()
  log('渲染层报错：', errors.length ? JSON.stringify(errors.slice(0, 3)) : '无')
  log('RESULT: OK')
} catch (e) {
  log('FAIL:', e.message)
  process.exitCode = 1
} finally {
  await cdp.close()
}