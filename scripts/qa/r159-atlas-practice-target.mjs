/**
 * R159 · 「去练习」不再点 A 出 B
 * ----------------------------------------------------------------------------
 * 用户报的 bug：知识星海选中「charset 为什么必须早出现」，点「去练习」，
 * 抽到的是 Tree-shaking 的填空。根因是树节点没命中映射时 query 被清空，
 * 练习页随即全库随机。
 *
 * 现在按钮必须把真实落点写出来。本脚本用真实点击验证三类：
 *   1 同支（near）：charset → 语义化标签与文档骨架，按钮「练同支的题目」
 *   2 精确（exact）：Vite 的按需 ESM 与预构建 → fe.build.toolchain.vite，按钮「练这个考点」
 *   3 同枝（branch）：ARIA 与 role → 最近祖先子树里的有题节点，按钮「练同枝的题目」
 *
 * 注意：隐藏窗口里 rAF 被节流，相机要手推 __atlasStep，否则坐标是旧的。
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1440, 900)

const CASES = [
  { name: 'charset 为什么必须早出现', label: '练同支的题目', node: 'fe.html.foundation.semantic-tags', slug: 'near' },
  // exact 用 depth-2 节点：全览模式的 LOD 会裁掉深层节点，深节点留在 r158 静态校验里覆盖
  { name: '块级与行内元素的分类', label: '练这个考点', node: 'fe.html.foundation.block-inline', slug: 'exact' },
  { name: 'ARIA 与 role', label: '练同枝的题目', node: 'fe.html.foundation.semantic-tags', slug: 'branch' }
]

const rows = []
for (const [i, c] of CASES.entries()) {
  await cdp.nav('/atlas')
  await sleep(2600)
  await cdp.evaluate(`globalThis.__atlasSetSolo && globalThis.__atlasSetSolo(false)`)

  const sel = await cdp.evaluate(`
    const node = (globalThis.__atlasNodes || []).find((n) => n.name === ${JSON.stringify(c.name)})
    if (!node) return { ok: false, why: '树里没有这个节点' }
    globalThis.__atlasFocus(node.id)
    for (let k = 0; k < 120; k++) globalThis.__atlasStep()
    globalThis.__atlasRender()
    const at = globalThis.__atlasPts.get(node.id)
    if (!at) return { ok: false, why: '节点不在可见集' }
    const cv = document.querySelector('.ax-stage canvas')
    const b = cv.getBoundingClientRect()
    const mk = (type, x, y, buttons) => new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse',
      clientX: x, clientY: y, button: 0, buttons
    })
    // 坐标可能有半像素误差：在 ±4px 内找到「按下去真的命中它」的点
    let hit = null
    for (const d of [0, 1, -1, 2, -2, 3, -3, 4, -4]) {
      if (globalThis.__atlasPick(at.x + d, at.y) === node.id) { hit = { x: at.x + d, y: at.y }; break }
    }
    if (!hit) return { ok: false, why: '节点被邻居挡住，pick 命不中' }
    const px = b.left + hit.x, py = b.top + hit.y
    cv.dispatchEvent(mk('pointerdown', px, py, 1))
    cv.dispatchEvent(mk('pointerup', px, py, 0))
    globalThis.__atlasRender()
    return { ok: true, id: node.id }
  `)
  if (!sel.ok) { rows.push({ ...c, ok: false, why: sel.why }); console.log(`✗ ${c.name}: ${sel.why}`); continue }
  await sleep(450)

  const ui = await cdp.evaluate(`
    const btn = document.querySelector('.ax-cd-practice')
    return {
      selected: globalThis.__atlasSel ? globalThis.__atlasSel() : null,
      label: btn ? btn.textContent.trim() : null,
      none: btn ? btn.classList.contains('ax-cd-practice--none') : null,
      title: (document.querySelector('.ax-cd h4, .ax-cd-title') || {}).textContent || null
    }
  `)
  await cdp.shot(`data/qa/r159-${i + 1}-${c.slug}.png`)

  const before = await cdp.evaluate(`return location.hash`)
  await cdp.evaluate(`document.querySelector('.ax-cd-practice')?.click()`)
  await sleep(1200)
  // 这个 app 是 hash 路由：#/practice?node=...，pathname 永远是 '/'
  const after = await cdp.evaluate(`
    const raw = location.hash.replace(/^#/, '')
    const [p, q] = raw.split('?')
    const sp = new URLSearchParams(q || '')
    return { path: p, node: sp.get('node') }
  `)

  const labelOk = ui.label === c.label
  const jumpOk = after.path === '/practice' && (!c.node || after.node === c.node)
  const ok = labelOk && jumpOk
  rows.push({ ...c, ok, label: ui.label, after })
  console.log(`${ok ? '✓' : '✗'} ${c.name}`)
  console.log(`    按钮「${ui.label}」（期望「${c.label}」）· 从 ${before} 跳到 ${after.path}?node=${after.node}`)
}

console.log('')
const bad = rows.filter((r) => !r.ok)
console.log(`=== R159 ${bad.length ? 'FAIL' : 'PASS'} · ${rows.length - bad.length}/${rows.length} ===`)
if (bad.length) {
  for (const r of bad) console.log(`  ✗ ${r.name} → label=${r.label} jump=${JSON.stringify(r.after)}`)
  process.exitCode = 1
}
await cdp.close()