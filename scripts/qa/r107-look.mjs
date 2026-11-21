/**
 * r107 视觉 + 路径检查：断点暂停 / 单步 / 暂停到场景脚本 / 异常暂停 / 停止。
 * QA_PORT=9223 QA_QUIET=1 node scripts/qa/r107-look.mjs
 */
import { Cdp, sleep } from './cdp.mjs'

const CODE_FN = `function deepClone(v) {
  if (v === null || typeof v !== 'object') return v
  const out = Array.isArray(v) ? [] : {}
  for (const k in v) {
    out[k] = deepClone(v[k])
  }
  return out
}
`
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
const THROWER = `function lookup(o, k) {
  const v = o[k]
  const name = v.name
  return name
}
lookup({}, 'a')
`
const log = (...a) => console.log('[look]', ...a)
const cdp = await Cdp.connect()

const click = (text) => cdp.evaluate(`
  const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === ${JSON.stringify(text)});
  if (!b) return 'no';
  b.click(); return 'ok';
`)
const read = () => cdp.evaluate(`
  const q = (s) => document.querySelector(s);
  return {
    status: q('.dbg-status')?.textContent?.trim() ?? '',
    note: q('.dbg-note')?.textContent?.trim() ?? '',
    driver: q('.dbg-driver-head')?.textContent?.trim() ?? '',
    driverLine: q('.drv-line.act')?.textContent?.trim() ?? '',
    err: q('.dbg-err .err-t')?.textContent?.trim() ?? '',
    vars: [...document.querySelectorAll('.var-row')].map((r) => r.innerText.replace(/\\n/g, '=')),
    frames: [...document.querySelectorAll('.frame-row')].map((r) => r.innerText.replace(/\\n/g, ' '))
  };
`)

try {
  await cdp.metrics(1444, 881)
  await cdp.nav('/handwrite/fe-deep-clone')
  await cdp.waitFor("document.querySelector('.ce-ta')", 15000, '编辑器')
  await sleep(600)

  /* ---------- A. 断点 → 单步 → 单步退出（落回场景脚本） ---------- */
  await cdp.fill('.ce-ta', CODE_FN)
  await sleep(700)
  await cdp.evaluate("document.querySelectorAll('.ce-ln')[4].click()")
  await sleep(250)
  await click('调试')
  await cdp.waitFor("document.querySelector('.dbg-bar')", 15000, '调试条')
  await sleep(500)
  await cdp.shot('data/qa/r107-b-paused.png')
  log('A 暂停：', await read())

  for (let i = 0; i < 2; i++) { await click('单步跳过'); await sleep(500) }
  await cdp.shot('data/qa/r107-c-step.png')
  log('A 单步两次：', await read())

  // 一路单步退出，直到落进场景脚本（递归里要先退出几层）
  let driverPause = null
  for (let i = 0; i < 6; i++) {
    await click('单步退出')
    await sleep(500)
    const st = await read()
    if (st.status.includes('场景')) { driverPause = st; break }
  }
  log('A 单步退出到场景脚本：', driverPause)
  await cdp.shot('data/qa/r107-d-driver.png')

  await click('停止')
  await sleep(400)
  log('A 停止后还有调试条吗 =', await cdp.evaluate("return !!document.querySelector('.dbg-bar')"))

  /* ---------- B. 异常暂停 ---------- */
  await cdp.evaluate("document.querySelector('.ce-ta').value = ''; ")
  await cdp.fill('.ce-ta', THROWER)
  await sleep(700)
  await cdp.evaluate(`document.querySelectorAll('.ce-ln.bp').forEach((el) => el.click()); return 1;`)
  await click('调试')
  await cdp.waitFor("document.querySelector('.dbg-bar')", 15000, '调试条')
  await sleep(400)
  log('B 刚进：', await read())
  await click('继续')
  await sleep(1200)
  const errState = await read()
  log('B 继续后（应停在抛错那一行）：', errState)
  await cdp.shot('data/qa/r107-e-exception.png')
  await click('停止')
  await sleep(300)

  log('渲染层报错：', cdp.errors().length ? JSON.stringify(cdp.errors().slice(0, 3)) : '无')
  log('RESULT: OK')
} catch (e) {
  log('FAIL:', e.message)
  process.exitCode = 1
} finally {
  await cdp.close()
}