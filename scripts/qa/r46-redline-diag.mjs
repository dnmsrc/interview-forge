// R46：同一步连错 3 次后，把「判题内核真正抛错的那一行」标到编辑器上，并给「让私教看代码」的入口。
//
// 起因是用户那道题：他觉得自己写对了，判定却说「这次改动把第 1 步弄红了、第 4 步没判」。
// 真相是 Reflect.delete 不存在，第 18 行抛 TypeError——而这行恰恰是第 1 步的 delete 透传检查点踩到的。
//
// 这类「运行时抛错」的位置，执行内核本来就知道（vm 的栈里带着 level-code.js:N），
// 只是以前被 check() 的 catch 吞掉了。这一轮把行号带到前端：
//   - 同一处连续错满 3 次（复用答案按钮的门槛）→ 编辑器标红那几行 + 面板给可点的行号；
//   - 「让私教看这段代码错在哪一行」：服务端重跑判定后交给 AI（默认本地小模型），只回行号范围内的提示。
//
// 破坏性：会 resetLevel。连隔离实例（--instance=2 --own-data / CDP 9223）。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Cdp, sleep } from './cdp.mjs'

const bad = []
const ok = (c, m) => { if (!c) bad.push(m); console.log(`  ${c ? 'OK  ' : 'FAIL'} ${m}`); if (!c) process.exitCode = 1 }

const root = join(import.meta.dirname, '..', '..')
const pid = 'mini-vue-reactivity'
const lvFile = JSON.parse(readFileSync(join(root, 'content', 'projects', `${pid}.json`), 'utf8')).levels[0]
/** 第 3 步完成态：前 3 步都过的起点 */
const STEP3 = lvFile.stages[2].code
/** 第 4 步参考实现里把 deleteProperty 换成不存在的 Reflect.delete —— 用户遇到的写法 */
const BAD4 = lvFile.stages[3].code.replace('return Reflect.deleteProperty(t, key)', 'return Reflect.delete(t, key)')
const BAD_LINE = BAD4.split('\n').findIndex((l) => l.includes('Reflect.delete(')) + 1

const cdp = await Cdp.connect()
const call = (b) => cdp.evaluate(`return await (${b})()`)
const send = (b) => cdp.evaluate(b)

const d0 = await call(`async () => window.forge.project.detail(${JSON.stringify(pid)})`)
const lid = d0.levels[0].id
const resetLevel = () => call(`async () => window.forge.project.resetLevel(${JSON.stringify(pid)}, ${JSON.stringify(lid)})`)
const saveDraft = (code) => call(`async () => window.forge.project.saveDraft(${JSON.stringify(pid)}, ${JSON.stringify(lid)}, ${JSON.stringify(code)})`)

async function typeCode(code) {
  await send(`
    const ta = document.querySelector('.ce-ta')
    ta.value = ${JSON.stringify(code)}
    ta.dispatchEvent(new Event('input', { bubbles: true }))
    return 1
  `)
  await sleep(350)
}
async function runOnce() {
  await cdp.clickText('下一步')
  await cdp.waitFor(`document.querySelectorAll('.result .fb').length > 0`, 25000, '结果面板出现')
  await cdp.waitFor(`[...document.querySelectorAll('.work-toolbar button')].some(b => /^下一步$/.test((b.textContent||'').trim()))`, 25000, '运行结束')
  await sleep(450)
}
const state = () => cdp.evaluate(`
  const txt = (el) => el ? (el.textContent || '').replace(/\\s+/g, ' ').trim() : ''
  const ta = document.querySelector('.ce-ta')
  const caretLine = ta ? ta.value.slice(0, ta.selectionStart).split('\\n').length : 0
  return {
    chip: txt(document.querySelector('.now-chip')),
    errNums: [...document.querySelectorAll('.ce-ln.err')].map(txt),
    bands: document.querySelectorAll('.ce-band.err').length,
    errLines: txt(document.querySelector('.err-lines')),
    earlierTitle: txt(document.querySelector('.result .fb.warn.earlier-panel h4')),
    earlierCases: [...document.querySelectorAll('.result .earlier-cases li')].map(txt),
    failTitle: txt(document.querySelector('.result .fb.bad.fail-panel h4')),
    caseLines: [...document.querySelectorAll('.result .case-line')].map(txt),
    aiBtn: txt(document.querySelector('.ai-diag-btn')),
    soon: txt(document.querySelector('.ai-soon')),
    aiBody: !!document.querySelector('.ai-diag-body'),
    aiErr: txt(document.querySelector('.ai-diag-err')),
    aiSum: txt(document.querySelector('.ai-diag-sum')),
    aiHints: [...document.querySelectorAll('.ai-hint')].map((el) => txt(el)).filter(Boolean),
    caretLine
  }
`)

console.log('\n— 0. 起点：前 3 步通过，推进到第 4 步 —')
await cdp.nav(`/projects/${pid}/${lid}`)
await cdp.waitFor(`!!document.querySelector('.work-toolbar')`, 30000, '关卡页')
await resetLevel()
await send(`localStorage.clear(); return 1`)
await saveDraft(STEP3)
await cdp.reloadHard(2800)
await cdp.waitFor(`!!document.querySelector('.ce-ta')`, 25000, '编辑器渲染')
await runOnce()
let s = await state()
ok(/第 4 \/ 4 步/.test(s.chip), `跑完第 3 步完成态后站在第 4 步（实际：${s.chip}）`)

console.log('\n— A. 第 1 次写错：正常试错，不标行 —')
await typeCode(BAD4)
await runOnce()
const A = await state()
ok(/弄红了/.test(A.earlierTitle), `如实说出「把第 1 步弄红了」（${A.earlierTitle}）`)
ok(A.errNums.length === 0 && !A.errLines, `第 1 次红不标行（real: ${A.errNums.join(',') || '无'}）`)
ok(!A.aiBtn, '门槛没到时不出现私教入口')
ok(/再错 2 次/.test(A.soon), `门槛没到时说清「再错几次会标红/请私教」（${A.soon}）`)
await cdp.shot('data/qa/r46-gate.png')

console.log('\n— B. 连错 3 次：编辑器标红真正抛错的行 —')
await runOnce()
const B2 = await state()
ok(B2.errNums.length === 0, '第 2 次红仍不标（门槛内）')
await runOnce()
const B3 = await state()
ok(B3.errNums.length === 1, `第 3 次红：只标 1 行（real ${B3.errNums.length}）`)
ok(B3.errNums[0] === String(BAD_LINE), `标的是第 ${BAD_LINE} 行（Reflect.delete 所在行，real ${B3.errNums[0]}）`)
ok(B3.bands === 1, `高亮叠层同步标了 1 行（real ${B3.bands}）`)
ok(B3.errLines.includes(`第 ${BAD_LINE} 行`), `横幅说明了标红位置（${B3.errLines}）`)
ok(B3.caseLines.includes(`第 ${BAD_LINE} 行`), `失败的检查点上带可点的行号（${B3.caseLines.join(' / ')}）`)
await cdp.shot('data/qa/r46-redline.png')

console.log('\n— C. 点行号：光标送到那一行 —')
await send(`document.querySelector('.err-lines .case-line').click(); return 1`)
await sleep(400)
const C = await state()
ok(C.caretLine === BAD_LINE, `点「第 ${BAD_LINE} 行」光标跳过去（real ${C.caretLine}）`)

console.log('\n— D. 让私教读这段代码 —')
const D0 = await state()
ok(/让私教看/.test(D0.aiBtn), `门槛到了才出现私教入口（${D0.aiBtn}）`)
await send(`document.querySelector('.ai-diag-btn').click(); return 1`)
try {
  await cdp.waitFor(`!!document.querySelector('.ai-diag-body') || !!document.querySelector('.ai-diag-err')`, 40000, '私教结果')
} catch { /* 超时下面的断言会给出原因 */ }
const D = await state()
await cdp.shot('data/qa/r46-ai.png')
if (D.aiBody) {
  ok(D.aiSum.length > 0 || D.aiHints.length > 0, `私教给了读法：${(D.aiSum || D.aiHints.join(' | ')).slice(0, 90)}`)
  const lines = D.aiHints.map((h) => Number((h.match(/第 (\d+) 行/) || [])[1])).filter(Boolean)
  ok(lines.every((l) => l >= 1 && l <= BAD4.split('\n').length), `提示行号都落在代码范围内（${lines.join(',') || '无行号'}）`)
  // 编辑器标红只认判题内核的行号：小模型的猜测不参与，否则会把对的行也标红
  ok(D.errNums.length === 1 && D.errNums[0] === String(BAD_LINE), `AI 的行号不参与编辑器标红（real ${D.errNums.join(',') || '无'}）`)
} else {
  ok(D.aiErr.length > 0, `私教入口通了、环境没就绪时给可读提示：${D.aiErr.slice(0, 80)}`)
}

console.log('\n— E. 服务端直调：diagnose 自己重跑判定，不信前端 —')
const dg = await call(`async () => await window.forge.project.diagnose(${JSON.stringify(pid)}, ${JSON.stringify(lid)}, ${JSON.stringify(BAD4)}, 4)`)
if (dg && 'error' in dg) {
  ok(dg.error === 'no-endpoint', `没配端点时返回结构化错误（${dg.error}）`)
} else if (dg) {
  ok(typeof dg.summary === 'string', `返回了 summary（${String(dg.summary).slice(0, 60)}）`)
  ok(Array.isArray(dg.hints) && dg.hints.every((h) => Number.isInteger(h.line)), `hints 行号都是整数（${JSON.stringify(dg.hints)}）`)
}

console.log(`\n${bad.length ? `✗ ${bad.length} 项未通过` : '✓ R46 全部通过'}`)
if (bad.length) console.log(bad.map((b) => '  - ' + b).join('\n'))
process.exit(bad.length ? 1 : 0)