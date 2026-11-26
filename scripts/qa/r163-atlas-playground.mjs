/**
 * R163 · 讲解里的动手块 = 手写代码那套编辑器
 * ----------------------------------------------------------------------------
 * 断言：
 *  1) 讲解里的可运行块由 CodeLab 渲染，且内部是 CodeEditor（.ce 行号槽）；
 *  2) 旧的 doc-play 实现已经不存在（不再有第二套 textarea + iframe 的 DOM）；
 *  3) 点「运行」能出预览 iframe，且 srcdoc 有内容；
 *  4) 改代码后出现「还原」。
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)

const fail = []
const ok = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`)
  if (!cond) fail.push(name)
}

await cdp.nav('/atlas')
await sleep(2800)

const opened = await cdp.evaluate(`
  const n = globalThis.__atlasNodes.find((x) => x.name === '文档骨架与渲染模式')
  if (!n) return { missing: true }
  globalThis.__atlasSelect(n.id)
  await new Promise((r) => setTimeout(r, 200))
  document.querySelector('.ax-cd-actions button')?.click()
  await new Promise((r) => setTimeout(r, 600))
  return {
    labs: document.querySelectorAll('.doc .lab').length,
    editors: document.querySelectorAll('.doc .lab .ce').length,
    gutters: document.querySelectorAll('.doc .lab .ce-gutter').length,
    oldPlay: document.querySelectorAll('.doc .doc-play').length,
    oldTextarea: document.querySelectorAll('.doc .lab-edit, .doc .doc-play-edit').length,
    runBtns: [...document.querySelectorAll('.doc .lab-run')].map((b) => b.textContent.trim())
  }
`)

ok('讲解已打开', !opened.missing)
ok('可运行块存在', opened.labs > 0, `labs=${opened.labs}`)
ok('块内是 CodeEditor（行号槽）', opened.editors === opened.labs && opened.gutters === opened.labs, `ce=${opened.editors} gutter=${opened.gutters}`)
ok('旧的 doc-play 实现已不存在', opened.oldPlay === 0, `doc-play=${opened.oldPlay}`)
ok('不再有裸 textarea', opened.oldTextarea === 0, `textarea=${opened.oldTextarea}`)
ok('工具栏有「运行」', opened.runBtns.every((t) => t === '运行' || t === '重新运行'), opened.runBtns.join(' / '))
// 把这个块滚进视口再拍：截图要能看清编辑器本身，而不是文档开头
await cdp.evaluate(`
  document.querySelector('.doc .lab')?.scrollIntoView({ block: 'center' })
  await new Promise((r) => setTimeout(r, 350))
  return true
`)
await cdp.shot('data/qa/r163-1-lab-closed.png')

const ran = await cdp.evaluate(`
  document.querySelector('.doc .lab-run')?.click()
  await new Promise((r) => setTimeout(r, 900))
  const f = document.querySelector('.doc .lab-frame')
  return { hasFrame: !!f, len: f ? (f.getAttribute('srcdoc') || '').length : 0 }
`)
ok('点运行出了预览', ran.hasFrame && ran.len > 20, `srcdoc=${ran.len} 字`)
await cdp.evaluate(`
  document.querySelector('.doc .lab')?.scrollIntoView({ block: 'center' })
  await new Promise((r) => setTimeout(r, 350))
  return true
`)
await cdp.shot('data/qa/r163-2-lab-running.png')

const edited = await cdp.evaluate(`
  const ta = document.querySelector('.doc .lab .ce-ta')
  if (!ta) return { noEditor: true }
  ta.value = ta.value + '\\n<!-- 我改的 -->'
  ta.dispatchEvent(new Event('input', { bubbles: true }))
  await new Promise((r) => setTimeout(r, 250))
  return { reset: [...document.querySelectorAll('.doc .lab-btn')].map((b) => b.textContent.trim()) }
`)
ok('改代码后出现「还原」', !edited.noEditor && edited.reset.includes('还原'), edited.reset?.join(' / '))

console.log(fail.length ? `\n${fail.length} 项未通过：${fail.join(' / ')}` : '\n全部通过')
await cdp.close()
process.exit(fail.length ? 1 : 0)