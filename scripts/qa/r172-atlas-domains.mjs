/**
 * R172 · 多星云：全览 + 域标签飞行
 * ----------------------------------------------------------------------------
 * 验的是三件事，不是「图好看」：
 *   1. 全览视角能看到几团分开的星云（而不是揉成一团）；
 *   2. 点「后端」「公共基础」标签，镜头确实落到那片星云上，且那片是亮的；
 *   3. 标签条自己报的节点数与真实节点数一致（数字说谎比没有数字更糟）。
 */
import { Cdp, sleep } from './cdp.mjs'

const THEME = process.env.QA_THEME === 'dark' ? 'dark' : 'light'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav('/atlas')
await sleep(1200)

await cdp.evaluate(`
  localStorage.setItem('forge.ui.theme', '${THEME}')
  // 相机快照会跨 reload 复原；不清掉就永远看到「上次退出时那一屏」，
  // 而不是这一版布局该有的第一屏
  sessionStorage.removeItem('atlas:view.v2')
  return true
`)
await cdp.reloadHard(3200)
await sleep(1600)

// 全览：先看整片星海有几团光
await cdp.clickText('全览')
await sleep(1800)
await cdp.shot(`data/qa/r172-1-overview-${THEME}.png`)

// 标签条自身报的数 vs 真实节点数
const stats = await cdp.evaluate(`
  const chips = [...document.querySelectorAll('.ax-dom')].map((b) => ({
    text: b.textContent.trim(),
    title: b.getAttribute('title')
  }))
  const nodes = globalThis.__atlasNodes || []
  const byDomain = {}
  for (const n of nodes) {
    const key = String(n.id).split('-')[0]
    byDomain[key] = (byDomain[key] || 0) + 1
  }
  return { chips, total: nodes.length, byDomain }
`)

// 逐个域飞过去
const wanted = [
  ['后端', 'be'],
  ['公共基础', 'cs'],
  ['AI Agent', 'ai']
]
const landed = []
for (const [label, key] of wanted) {
  await cdp.clickText(label)
  await sleep(1500)
  await cdp.shot(`data/qa/r172-2-domain-${key}-${THEME}.png`)
  const info = await cdp.evaluate(`
    const nodes = globalThis.__atlasNodes || []
    const own = nodes.filter((n) => String(n.id).startsWith('${key}-'))
    let onScreen = 0
    let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9
    for (const n of own) {
      const p = globalThis.__atlasNodeScreen(n.id)
      if (!p) continue
      if (p.f <= 0) continue
      if (p.x < 0 || p.y < 0 || p.x > innerWidth || p.y > innerHeight) continue
      onScreen++
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x)
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y)
    }
    return {
      own: own.length,
      onScreen,
      fill: onScreen ? {
        w: Math.round((maxX - minX) / innerWidth * 100),
        h: Math.round((maxY - minY) / innerHeight * 100)
      } : null,
      active: document.querySelector('.ax-dom.on')?.textContent.trim() || ''
    }
  `)
  landed.push({ label, key, ...info })
}

console.log(JSON.stringify({ stats, landed }, null, 2))
await cdp.close()