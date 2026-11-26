/**
 * R164 · 讲解里的「标记已学」
 * ----------------------------------------------------------------------------
 * 断言：
 *  1) 讲解标题栏有「标记已学」，点一下状态与 localStorage 同步变化；
 *  2) 关掉面板后，详情卡读到的点亮状态跟着变（同一份数据，不是两套状态）；
 *  3) 重新打开讲解，按钮显示的是当前真实状态；
 *  4) 题库已经判定的节点不提供手动取消，只显示「已点亮（题库判定）」。
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)

const fail = []
const ok = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`)
  if (!cond) fail.push(name)
}

const NAME = '怪异模式与标准模式的差异'

await cdp.nav('/atlas')
await sleep(2800)

// 从干净状态开始：先把这个点的手动标记清掉
await cdp.evaluate(`
  const k = 'atlas.manualLit.v1'
  const s = new Set(JSON.parse(localStorage.getItem(k) || '[]'))
  s.delete(${JSON.stringify(NAME)})
  localStorage.setItem(k, JSON.stringify([...s]))
  return true
`)
await cdp.nav('/atlas')
await sleep(2600)

const open = await cdp.evaluate(`
  const n = globalThis.__atlasNodes.find((x) => x.name === ${JSON.stringify(NAME)})
  globalThis.__atlasSelect(n.id)
  await new Promise((r) => setTimeout(r, 150))
  document.querySelector('.ax-cd-actions button')?.click()
  await new Promise((r) => setTimeout(r, 500))
  const b = document.querySelector('.ax-doc-mark')
  return { hasBtn: !!b, text: b ? b.textContent.trim() : '', bankTag: !!document.querySelector('.ax-doc-lit') }
`)
ok('讲解标题栏有标记按钮', open.hasBtn, open.text)
ok('初始显示「标记已学」', open.text === '标记已学', open.text)
ok('非题库节点不显示题库判定标签', !open.bankTag)
await cdp.shot('data/qa/r164-1-mark-before.png')

const marked = await cdp.evaluate(`
  document.querySelector('.ax-doc-mark')?.click()
  await new Promise((r) => setTimeout(r, 300))
  const b = document.querySelector('.ax-doc-mark')
  const stored = JSON.parse(localStorage.getItem('atlas.manualLit.v1') || '[]')
  return { text: b.textContent.trim(), stored: stored.includes(${JSON.stringify(NAME)}) }
`)
ok('点击后按钮变「取消『已学』」', marked.text.includes('取消'), marked.text)
ok('已写入本地标记', marked.stored)
await cdp.shot('data/qa/r164-2-mark-after.png')

// 关掉面板，详情卡应读到同一份状态
const card = await cdp.evaluate(`
  document.querySelector('.ax-doc-wrap')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await new Promise((r) => setTimeout(r, 400))
  const lit = document.querySelector('.ax-cd-lit span')
  return { lit: lit ? lit.textContent.trim() : '' }
`)
ok('详情卡同步显示「已点亮（自己标记）」', card.lit.includes('自己标记'), card.lit)

// 重新打开讲解：按钮反映的是当前状态，而不是重置成默认
const reopen = await cdp.evaluate(`
  document.querySelector('.ax-cd-actions button')?.click()
  await new Promise((r) => setTimeout(r, 450))
  const b = document.querySelector('.ax-doc-mark')
  return { text: b ? b.textContent.trim() : '', on: b ? b.classList.contains('on') : false }
`)
ok('重开讲解仍是已标记状态', reopen.text.includes('取消') && reopen.on, reopen.text)

// 取消，恢复原状
const unmarked = await cdp.evaluate(`
  document.querySelector('.ax-doc-mark')?.click()
  await new Promise((r) => setTimeout(r, 300))
  const b = document.querySelector('.ax-doc-mark')
  const stored = JSON.parse(localStorage.getItem('atlas.manualLit.v1') || '[]')
  return { text: b.textContent.trim(), stored: stored.includes(${JSON.stringify(NAME)}) }
`)
ok('再点一下能取消', unmarked.text === '标记已学' && !unmarked.stored, unmarked.text)

// 题库已判定的节点：不给手动取消
const bank = await cdp.evaluate(`
  document.querySelector('.ax-doc-wrap')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await new Promise((r) => setTimeout(r, 300))
  const n = globalThis.__atlasNodes.find((x) => x.name === '语义化地标与标题层级')
  globalThis.__atlasSelect(n.id)
  await new Promise((r) => setTimeout(r, 150))
  document.querySelector('.ax-cd-actions button')?.click()
  await new Promise((r) => setTimeout(r, 450))
  return {
    hasBtn: !!document.querySelector('.ax-doc-mark'),
    tag: document.querySelector('.ax-doc-lit')?.textContent.trim() || ''
  }
`)
// 该节点不一定已被题库点亮（取决于本地掌握度），点亮了才检验标签
if (bank.tag) {
  ok('题库判定节点只显示状态标签、不给按钮', !bank.hasBtn && bank.tag.includes('题库'), bank.tag)
} else {
  ok('题库判定节点（未点亮）仍可手动标记', bank.hasBtn, '未点亮，按钮可用')
}

console.log(fail.length ? `\n${fail.length} 项未通过：${fail.join(' / ')}` : '\n全部通过')
await cdp.close()
process.exit(fail.length ? 1 : 0)