/**
 * R171 · 用「用户真实的已学列表」在全局视角下取图
 * ----------------------------------------------------------------------------
 * R165~R170 全都没有说服力：那些脚本把 4 个已学样本塞在聚焦后的一屏中央，
 * 已学点彼此挨着、周围样本充足，测出来「6 倍环带能量」当然好看。
 * 但用户真实状态是 3 个已学（文档骨架 → DOCTYPE → 怪异模式，一条父子链），
 * 散布在整屏 1000+ 个点里。那是「视觉搜索」任务，不是「并排对比」任务。
 *
 * 所以这里不造样本、不聚焦，直接用用户的名单，先看全局视角下能不能找到。
 */
import { Cdp, sleep } from './cdp.mjs'

const LIT = ['文档骨架与渲染模式', 'DOCTYPE 与渲染模式', '怪异模式与标准模式的差异']
const THEME = process.env.QA_THEME === 'dark' ? 'dark' : 'light'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)

await cdp.nav('/atlas')
await sleep(2400)

await cdp.evaluate(`
  localStorage.setItem('atlas.manualLit.v1', JSON.stringify(${JSON.stringify(LIT)}))
  localStorage.setItem('forge.ui.theme', '${THEME}')
  return true
`)

await cdp.reloadHard(3200)
await cdp.clickText('学习')
await sleep(1800)

// 全局视角：不 focus，什么都不点，就是用户打开学习模式第一眼
await cdp.shot(`data/qa/r171-1-global-${THEME}.png`)

const report = await cdp.evaluate(`
  const nodes = globalThis.__atlasNodes
  const lit = new Set(globalThis.__atlasLitIds())
  const rows = []
  for (const n of nodes) {
    const p = globalThis.__atlasNodeScreen(n.id)
    if (!p || !isFinite(p.x) || !isFinite(p.y)) continue
    if (p.x < 0 || p.y < 0 || p.x > 1444 || p.y > 881) continue
    rows.push({ name: n.name, depth: n.depth, lit: lit.has(n.id), x: Math.round(p.x), y: Math.round(p.y) })
  }
  const litOn = rows.filter((r) => r.lit)
  return {
    onScreen: rows.length,
    litOnScreen: litOn.length,
    lit: litOn,
    total: nodes.length,
    litTotal: lit.size
  }
`)

console.log(`屏幕内节点 ${report.onScreen} 个（全图 ${report.total}），其中已学 ${report.litOnScreen} 个（全图 ${report.litTotal}）`)
for (const r of report.lit) console.log(`  已学 depth${r.depth} @(${r.x},${r.y}) ${r.name}`)

// 用户会做的事：自己放大找。给一张聚焦后的，确认「放大也不显眼」是不是也成立
await cdp.evaluate(`
  const n = globalThis.__atlasNodes.find((x) => x.name === '文档骨架与渲染模式')
  if (n) globalThis.__atlasFocus(n.id)
  return true
`)
await sleep(4200)
await cdp.shot(`data/qa/r171-2-focus-${THEME}.png`)

await cdp.close()
process.exit(0)