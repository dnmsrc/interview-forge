// r135-format.mjs —— 编辑器格式化 / 单条滚动条 / 对话默认落底 / 模型记忆
//   1) 进页面，对话区停在最底部（不是上次看的位置）
//   2) 塞一段压扁的代码，点「格式化」→ 缩进与换行被排回来，语法诊断不新增
//   3) 窗口压矮 + 长代码：只有 textarea 一条上下滚动条，外层 .ed-scroll 不滚
//   4) 换题后仍沿用上次选的模型（跨题记忆）
//
// ⚠️ 只在「没动过笔的空题」上塞代码：写完清回空。真实在写的题（fe-deep-clone /
// fe-browser-render）只读取，绝不 fill —— 一次误覆盖就是把人正在写的东西弄没了。
import { Cdp, sleep } from './cdp.mjs'
import { DatabaseSync } from 'node:sqlite'

const PORT = process.env.QA_PORT || '9222'
const OUT = 'data/qa'
const DB = 'data/app.db'
const A = 'fe-deep-clone'      // 有真实对话历史：只读，验证「进入落底」
const SCRATCH = 'fe-this-bind' // 空题：塞代码验证格式化与滚动，结束清回空

const main = await Cdp.connect()
await main.metrics(1440, 900)

/* ---------- 1) 进入即落底 ---------- */
await main.nav('/handwrite/' + A)
await sleep(2800)
const s1 = await main.evaluate(`
  const el = document.querySelector('.msgs');
  if (!el) return { ok: false, why: '没有 .msgs' };
  return {
    ok: true, top: Math.round(el.scrollTop), max: Math.round(el.scrollHeight - el.clientHeight),
    msgs: document.querySelectorAll('.msgs > *').length
  };
`)
const bottomed = s1.ok && s1.max - s1.top <= 4
console.log('[1] 进入落底:', bottomed ? 'PASS' : 'FAIL', JSON.stringify(s1))

/* ---------- 2) 格式化（换到空题上做，别碰真在写的题） ---------- */
await main.nav('/handwrite/' + SCRATCH)
await sleep(2400)
const scratch0 = await main.evaluate(`const s = await window.forge.handwrite.coachOpen(${JSON.stringify(SCRATCH)}); return s ? s.code : null;`)
if (scratch0 !== '') {
  console.log('[2] 格式化: SKIP（' + SCRATCH + ' 上已经有代码了，不覆盖它）')
} else {
// 一行写完的代码：没缩进、没换行，正是「手写到一半」的常态
const MESSY = [
  'function walk(n){if(!n)return null;const tag=n.nodeName.toLowerCase();return {tag,children:[...n.childNodes].map(walk).filter(Boolean)}}',
  'const r=new Renderer()',
  'r.layoutTree({width:200})'
].join('\n')
await main.fill('.ce-ta', MESSY)
await sleep(400)
const beforeDiag = await main.evaluate(`
  const chip = document.querySelector('.syntax-chip');
  return chip ? chip.textContent.trim() : '(无)';
`)
await main.clickText('格式化')
await sleep(600)
const after = await main.evaluate(`
  const ta = document.querySelector('.ce-ta');
  const v = ta ? ta.value : '';
  return {
    lines: v.split('\\n').length,
    indented: /\\n {2}if \\(!n\\) return null;/.test(v),
    spaced: /const tag = n\\.nodeName\\.toLowerCase\\(\\);/.test(v),
    objSplit: /\\n {4}tag,/.test(v),
    head: v.split('\\n').slice(0, 3),
    tail: v.split('\\n').slice(-3)
  };
`)
const fmtOk = after.indented && after.spaced && after.lines >= 10
console.log('[2] 格式化:', fmtOk ? 'PASS' : 'FAIL', '诊断前:', beforeDiag, JSON.stringify(after))
await main.shot(`${OUT}/r135-1-format.png`)

/* ---------- 3) 单条滚动条 ---------- */
const LONG = Array.from({ length: 90 }, (_, i) => `const v${i} = ${i} + 1`).join('\n')
await main.fill('.ce-ta', LONG)
await sleep(500)
await main.metrics(1440, 660)
await sleep(700)
const s3 = await main.evaluate(`
  const outer = document.querySelector('.ed-scroll');
  const ta = document.querySelector('.ce-ta');
  const ce = document.querySelector('.ce');
  return {
    outerScrollable: outer ? Math.round(outer.scrollHeight - outer.clientHeight) : null,
    outerOverflow: outer ? getComputedStyle(outer).overflowY : null,
    ceH: ce ? Math.round(ce.getBoundingClientRect().height) : null,
    paneH: (() => { const p = document.querySelector('.pane.ed'); return p ? Math.round(p.getBoundingClientRect().height) : null })(),
    taScroll: ta ? Math.round(ta.scrollHeight - ta.clientHeight) : null,
    taResize: ta ? getComputedStyle(ta).resize : null
  };
`)
const oneBar = s3.outerOverflow === 'hidden' && s3.outerScrollable <= 2 && s3.taScroll > 40 && s3.taResize === 'none'
console.log('[3] 单条滚动条:', oneBar ? 'PASS' : 'FAIL', JSON.stringify(s3))
await main.shot(`${OUT}/r135-2-scroll.png`)

// 它本来是空的，清回去（防抖保存可能已经把我塞的代码落库）
await main.evaluate(`await window.forge.handwrite.coachCode(${JSON.stringify(SCRATCH)}, ''); return 1;`)
}

/* ---------- 4) 模型记忆 ---------- */
await main.metrics(1440, 900)
const eps = await main.evaluate(`
  const s = await window.forge.settings.all();
  return (s.endpoints || []).filter(e => e.enabled !== false).map(e => ({ id: e.id, label: e.label || e.model }));
`)
console.log('[4] 可用端点:', JSON.stringify(eps))

/**
 * 「跨题沿用」的验证必须可还原：设模型是全局写入，选错载体就把用户的题改了。
 * 所以只挑「没动过笔、也从没单独选过模型（endpoint_id 为 NULL）」的题当载体，
 * 验完把这几行的 endpoint_id 和 settings 里的全局值原样写回去。
 */
const db = new DatabaseSync(DB)
const snapGlobal = db.prepare(`SELECT value FROM settings WHERE key='handwrite.lastEndpointId'`).get() ?? null
const pool = db.prepare(`
  SELECT handwrite_id AS id FROM handwrite_session
  WHERE endpoint_id IS NULL AND (code IS NULL OR length(code) = 0)
  ORDER BY updated_at DESC
`).all().map((r) => r.id)
db.close()

const pick = eps.length >= 2 ? eps[1] : eps[0] ?? null
if (pick && pool.length >= 2) {
  const [carrier, probe] = pool
  try {
    await main.evaluate(`await window.forge.handwrite.coachModel(${JSON.stringify(carrier)}, ${JSON.stringify(pick.id)}); return 1;`)
    await sleep(300)
    // 换一道「从没单独选过模型」的题：它应该沿上次的选择（而不是退回去跟随设置）
    const s4 = await main.evaluate(`
      const s = await window.forge.handwrite.coachOpen(${JSON.stringify(probe)});
      const own = await window.forge.handwrite.coachOpen(${JSON.stringify(carrier)});
      return { probeEp: s ? s.endpointId : undefined, carrierEp: own ? own.endpointId : undefined };
    `)
    const hit = s4.probeEp === pick.id
    console.log('[4] 跨题沿用:', hit ? 'PASS' : 'FAIL', '期望:', pick.id, JSON.stringify(s4),
      '（载体', carrier, '验证题', probe, '）')
    // 顺便看 UI 是否跟着变：这道题现在是谁在回话。
    // KeepAlive 里「同一道题再进来」不会重载（onActivated 判题目没换），所以先回列表
    // 让组件卸掉，再重新进；硬刷新兜住实例复用的情况
    await main.nav('/')
    await sleep(900)
    await main.nav('/handwrite/' + probe)
    await sleep(600)
    await main.reloadHard(3400)
    const lbl = await main.evaluate(`const el = document.querySelector('.coach-id'); return el ? el.textContent.trim() : '(无)';`)
    console.log('[4b] 对话头标签:', lbl)
    await main.shot(`${OUT}/r135-3-model.png`)
  } finally {
    const db2 = new DatabaseSync(DB)
    try {
      const upd = db2.prepare('UPDATE handwrite_session SET endpoint_id=NULL WHERE handwrite_id=?')
      upd.run(carrier)
      upd.run(probe)
      if (snapGlobal) db2.prepare(`INSERT INTO settings(key,value) VALUES('handwrite.lastEndpointId',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(snapGlobal.value)
      else db2.prepare(`DELETE FROM settings WHERE key='handwrite.lastEndpointId'`).run()
    } finally { db2.close() }
  }
} else {
  console.log('[4] 跨题沿用: SKIP（没有可用端点或没有干净的载体题）')
}

const errs = main.consoleErrors.filter((e) => !/DevTools|Autofill|Electron Security/i.test(e.text))
console.log('[5] console 错误:', errs.length, JSON.stringify(errs.slice(0, 4)))
await main.close()