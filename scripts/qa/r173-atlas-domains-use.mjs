/**
 * R173 · 多星云的三个真实使用场景
 * ----------------------------------------------------------------------------
 * 1. 深色主题下的全览（浅色能看≠深色能看，两套配色是独立算的）；
 * 2. 学习模式下切到后端：那片必须完整可见，不能继承前端的阶段式揭幕；
 * 3. 点开一个新域的叶子（没有 FE_NOTES 的节点），「打开讲解」不能是空白面板。
 */
import { Cdp, sleep } from './cdp.mjs'

/**
 * 等相机收敛再截图。
 * 隐藏窗口里 rAF 会被限流，固定 sleep 经常截到「镜头还在半路上」的中间帧，
 * 那种图拿去判断「这片星云取景对不对」是错的。
 */
async function settle(cdp, maxMs = 8000) {
  const t0 = Date.now()
  while (Date.now() - t0 < maxMs) {
    const d = await cdp.evaluate(`
      const g = globalThis.__atlasGoal, c = globalThis.__atlasCam
      return Math.abs(g.dist - c.dist) + Math.abs(g.panX - c.panX) + Math.abs(g.panY - c.panY)
    `)
    if (d < 3) return true
    await sleep(150)
  }
  return false
}

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav('/atlas')
await sleep(1200)

// --- 1. 深色全览 ---
await cdp.evaluate(`
  localStorage.setItem('forge.ui.theme', 'dark')
  sessionStorage.removeItem('atlas:view.v2')
  return true
`)
await cdp.reloadHard(3200)
await sleep(1400)
await cdp.clickText('全览')
await settle(cdp)
await cdp.shot('data/qa/r173-1-overview-dark.png')

// --- 2. 学习模式 + 后端星云 ---
await cdp.clickText('学习')
await sleep(1500)
await cdp.clickText('后端')
await settle(cdp)
await cdp.shot('data/qa/r173-2-learn-backend.png')

const learnInfo = await cdp.evaluate(`
  const nodes = globalThis.__atlasNodes || []
  const own = nodes.filter((n) => String(n.id).startsWith('be-'))
  let on = 0
  for (const n of own) {
    const p = globalThis.__atlasNodeScreen(n.id)
    if (p && p.f > 0 && p.x >= 0 && p.y >= 0 && p.x <= innerWidth && p.y <= innerHeight) on++
  }
  return { own: own.length, onScreen: on }
`)

// --- 3. 叶子节点 + 讲解 ---
const leaf = await cdp.evaluate(`
  const nodes = globalThis.__atlasNodes || []
  const n = nodes.find((x) => x.name === '拒绝策略')
  return n ? { id: n.id, name: n.name, desc: n.desc || '' } : null
`)
await cdp.evaluate(`
  const id = ${JSON.stringify(leaf?.id ?? '')}
  globalThis.__atlasFocus(id)
  return true
`)
await settle(cdp)
await sleep(600)
await cdp.shot('data/qa/r173-3-leaf-card.png')

await cdp.clickText('打开讲解')
await sleep(1400)
await cdp.shot('data/qa/r173-4-leaf-doc.png')

const docLen = await cdp.evaluate(`
  const el = document.querySelector('.ax-doc-panel')
  return el ? el.innerText.trim().length : -1
`)

console.log(JSON.stringify({ learnInfo, leaf, docLen }, null, 2))
await cdp.close()