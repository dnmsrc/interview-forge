/**
 * R179 · 骨架合并后的星海回归
 * ----------------------------------------------------------------------------
 * 删掉 7 条空壳 L2 后要确认三件事：
 * 1. 那 7 个名字在星海里彻底消失（不是变灰、是没了）；
 * 2. 五片星云都还在，且叶子数没掉（删的是没叶子的 L2，内容不该少）；
 * 3. 保留下来的 ai.llm（大模型原理）点进去要有明确的「待建」提示，不能是空白面板。
 */
import { Cdp, sleep } from './cdp.mjs'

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

const DEAD = ['上下文工程', '可靠性与安全', '应用框架与 Prompt', '线上故障排查', '性能调优实战', '一致性与幂等', '发布与灰度']

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav('/atlas')
await cdp.evaluate(`
  localStorage.setItem('forge.ui.theme', 'light')
  sessionStorage.removeItem('atlas:view.v2')
  return true
`)
await cdp.reloadHard(3600)
await sleep(1600)
await cdp.clickText('全览')
await settle(cdp)
await cdp.shot('data/qa/r179-1-overview-light.png')

const stats = await cdp.evaluate(`
  const nodes = globalThis.__atlasNodes || []
  const dom = {}
  for (const n of nodes) {
    const k = String(n.id).split('-')[0]
    dom[k] = (dom[k] || 0) + 1
  }
  const dead = ${JSON.stringify(DEAD)}
  const alive = nodes.filter((n) => dead.includes(n.name)).map((n) => n.name)
  return { total: nodes.length, dom, deadAlive: alive }
`)

// 工程难题星云：删了 4 条 L2，应只剩 data + 4 片 warstory
await cdp.clickText('工程难题')
await settle(cdp)
await cdp.shot('data/qa/r179-2-eng-domain.png')

// 保留的真空枝：点开要看得到「待建」说明
const llm = await cdp.evaluate(`
  const n = (globalThis.__atlasNodes || []).find((x) => x.name === '大模型原理')
  return n ? { id: n.id, desc: n.desc || '' } : null
`)
await cdp.evaluate(`
  globalThis.__atlasFocus(${JSON.stringify(llm?.id ?? '')})
  return true
`)
await settle(cdp)
await sleep(700)
await cdp.shot('data/qa/r179-3-llm-card.png')

console.log(JSON.stringify({ stats, llm }, null, 2))
await cdp.close()