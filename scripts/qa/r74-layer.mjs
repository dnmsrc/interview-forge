// R74：手写关卡改成「单图层编辑器 + 浮现层判据」之后，走一遍四种状态。
// 只看这一屏：进关（干净）→ 通电（未动笔）→ 改一行跑红 → 改对跑绿。
import { join } from 'node:path'
import { Cdp, sleep } from './cdp.mjs'

const root = join(import.meta.dirname, '..', '..')
const cdp = await Cdp.connect(20)
const shot = (name) => cdp.shot(join(root, 'data', 'qa', name))

await cdp.metrics(1444, 881)

// 1) 从列表进第一关
await cdp.nav('/handwrite')
await sleep(1500)
await cdp.evaluate("document.querySelector('.hcard')?.click(); await new Promise(r => setTimeout(r, 1000)); return 1")
await cdp.evaluate("document.querySelectorAll('.lv')[0]?.click(); await new Promise(r => setTimeout(r, 600)); return 1")
await cdp.evaluate("document.querySelector('.enter')?.click(); await new Promise(r => setTimeout(r, 1400)); return 1")
const where = await cdp.evaluate('return location.hash')
console.log('进入：', where)
await sleep(900)

const geom = await cdp.evaluate(`
  const ce = document.querySelector('.ce');
  const ta = document.querySelector('.ce-ta');
  const stage = document.querySelector('.stage');
  const r = ce?.getBoundingClientRect();
  return {
    hasEditor: !!ce,
    editor: r ? { w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top) } : null,
    taH: ta ? Math.round(ta.getBoundingClientRect().height) : 0,
    stageH: stage ? Math.round(stage.getBoundingClientRect().height) : 0,
    goal: document.querySelector('.goal h2')?.textContent?.trim(),
    foot: document.querySelector('.foot-text')?.textContent?.trim(),
    bubble: !!document.querySelector('.bubble'),
    bands: document.querySelectorAll('.ce-band.err').length,
    block: !!document.querySelector('.ce-block'),
    hint: document.querySelector('.bubble-name')?.textContent?.trim()
  }
`)
console.log('进关：', JSON.stringify(geom))
await shot('r74-a-clean.png')

// 2) 通电但一个字没动
await cdp.evaluate("document.querySelector('.ignite').click(); await new Promise(r => setTimeout(r, 2200)); return 1")
const untouched = await cdp.evaluate(`
  return {
    bubble: !!document.querySelector('.bubble'),
    foot: document.querySelector('.foot-text')?.textContent?.trim(),
    bands: document.querySelectorAll('.ce-band.err').length,
    block: !!document.querySelector('.ce-block')
  }
`)
console.log('未动笔通电：', JSON.stringify(untouched))
await shot('r74-b-untouched.png')

// 3) 先写成「交回原对象」这个典型的错答案 → 跑红
await cdp.evaluate(`
  const ta = document.querySelector('.ce-ta');
  const lines = ta.value.split('\\n');
  const i = lines.findIndex((l) => /function\\s+reactive/.test(l));
  lines.splice(i + 1, 0, '  return target');
  ta.value = lines.join('\\n');
  ta.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'x' }));
  return 1
`)
await sleep(300)
await cdp.evaluate("document.querySelector('.ignite').click(); await new Promise(r => setTimeout(r, 2600)); return 1")
const bad = await cdp.evaluate(`
  const b = document.querySelector('.bubble');
  const blk = document.querySelector('.ce-block');
  const bare = blk?.getBoundingClientRect();
  return {
    bubble: !!b,
    head: document.querySelector('.bubble-head')?.textContent?.trim(),
    name: document.querySelector('.bubble-name')?.textContent?.trim(),
    diag: document.querySelector('.bubble-diag')?.textContent?.trim(),
    rest: document.querySelector('.bubble-rest summary')?.textContent?.trim(),
    block: bare ? { top: Math.round(bare.top), h: Math.round(bare.height) } : null,
    bands: document.querySelectorAll('.ce-band.err').length,
    foot: document.querySelector('.foot-text')?.textContent?.trim()
  }
`)
console.log('跑红：', JSON.stringify(bad, null, 1))
await shot('r74-c-fail.png')

// 3b) 语法错误：代码整个没跑起来，这时应该出现行内波浪线（唯一能精确到行的场景）
await cdp.evaluate(`
  const ta = document.querySelector('.ce-ta');
  ta.value = ta.value.replace('return target', 'return target(');
  ta.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '(' }));
  return 1
`)
await sleep(300)
await cdp.evaluate("document.querySelector('.ignite').click(); await new Promise(r => setTimeout(r, 2400)); return 1")
const syntax = await cdp.evaluate(`
  const band = document.querySelector('.ce-band.err');
  const ln = document.querySelector('.ce-ln.err');
  return {
    bubble: !!document.querySelector('.bubble'),
    head: document.querySelector('.bubble-head')?.textContent?.trim(),
    name: document.querySelector('.bubble-name')?.textContent?.replace(/\\s+/g, ' ').trim(),
    bands: document.querySelectorAll('.ce-band.err').length,
    errLineNo: ln?.textContent?.trim(),
    bandTop: band ? Math.round(band.getBoundingClientRect().top) : null,
    block: !!document.querySelector('.ce-block'),
    foot: document.querySelector('.foot-text')?.textContent?.trim()
  }
`)
console.log('语法错误：', JSON.stringify(syntax, null, 1))
await shot('r74-c2-syntax.png')

// 4) 修成真的返回替身 → 跑绿
await cdp.evaluate(`
  const ta = document.querySelector('.ce-ta');
  ta.value = ta.value.replace('return target(', 'return new Proxy(target, {})');
  ta.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'x' }));
  return 1
`)
await sleep(300)
await cdp.evaluate("document.querySelector('.ignite').click(); await new Promise(r => setTimeout(r, 2800)); return 1")
const ok = await cdp.evaluate(`
  return {
    bubble: !!document.querySelector('.bubble'),
    block: !!document.querySelector('.ce-block'),
    bands: document.querySelectorAll('.ce-band.err').length,
    goalOk: document.querySelector('.goal-ok')?.textContent?.trim() ?? null,
    foot: document.querySelector('.foot')?.textContent?.replace(/\\s+/g, ' ').trim(),
    next: !!document.querySelector('.act')
  }
`)
console.log('跑绿：', JSON.stringify(ok, null, 1))
await shot('r74-d-pass.png')

// 4b) 点「接到下一步」：新的一步必须是干净的——不能沿用上一步的判定结果
await cdp.evaluate("document.querySelector('.act')?.click(); return 1")
await sleep(900)
const next = await cdp.evaluate(`
  return {
    goal: document.querySelector('.goal h2')?.textContent?.trim(),
    step: document.querySelector('.goal-step')?.textContent?.trim(),
    bubble: !!document.querySelector('.bubble'),
    block: !!document.querySelector('.ce-block'),
    bands: document.querySelectorAll('.ce-band.err').length,
    foot: document.querySelector('.foot-text')?.textContent?.trim(),
    okBadge: document.querySelector('.goal-ok')?.textContent?.trim() ?? null
  }
`)
console.log('接到下一步：', JSON.stringify(next, null, 1))
await shot('r74-h-next.png')

// 5) 讲解抽屉
await sleep(400)
await cdp.evaluate("document.querySelector('.tool')?.click(); return 1")
await sleep(700)
const drawer = await cdp.evaluate(`
  const v = document.querySelector('.veil');
  const b = v?.getBoundingClientRect();
  return {
    open: !!document.querySelector('.drawer'),
    fullscreen: b ? (Math.round(b.width) >= innerWidth && Math.round(b.height) >= innerHeight) : false,
    title: document.querySelector('.drawer-head span')?.textContent?.trim(),
    chars: (document.querySelector('.drawer-body')?.textContent ?? '').replace(/\\s+/g, '').length
  }
`)
console.log('抽屉：', JSON.stringify(drawer))
await shot('r74-e-drawer.png')
await cdp.evaluate("document.querySelector('.drawer-x')?.click(); return 1")
await sleep(400)

// 6) 窄窗 / 矮窗：编辑器是否还撑得住
await cdp.metrics(1120, 760)
await sleep(700)
const narrow = await cdp.evaluate(`
  const ce = document.querySelector('.ce');
  const r = ce?.getBoundingClientRect();
  const foot = document.querySelector('.foot')?.getBoundingClientRect();
  return {
    editor: r ? { w: Math.round(r.width), h: Math.round(r.height) } : null,
    footBottom: foot ? Math.round(foot.bottom) : 0,
    docScroll: document.documentElement.scrollHeight,
    winH: innerHeight
  }
`)
console.log('窄窗 1120x760：', JSON.stringify(narrow))
await shot('r74-f-narrow.png')

await cdp.metrics(1444, 881)
await cdp.evaluate("document.documentElement.dataset.theme = 'dark'; return 1")
await sleep(600)
await shot('r74-g-dark.png')
await cdp.evaluate("document.documentElement.dataset.theme = 'light'; return 1")

await cdp.clearMetrics()
await cdp.close()

// 走查会改草稿、记失败次数：跑完把自己弄脏的东西清掉，下次进来还是干净的第 1 步
try {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(join(root, 'data', 'app.db'))
  const r = db.prepare("DELETE FROM project_progress WHERE project_id IN ('mini-vue-reactivity','fe-reactivity-from-scratch')").run()
  db.close()
  console.log('清理草稿：', r.changes, '行')
} catch (e) {
  console.log('清理失败（实例可能占着库）：', String(e?.message ?? e))
}
console.log('完成')