/**
 * R180 · 保留的真空枝点开是否有明确说明
 * ----------------------------------------------------------------------------
 * 删掉的 7 条已消失，但 ai.llm 与 eng.data 仍是「有骨架无叶子」。
 * 这类节点必须命中 .ax-cd-hollow（"这一主题的细分还没接入题库"），
 * 否则用户点开会以为自己漏看了内容。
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

const probe = async (cdp, name, domainLabel, shotPath) => {
  await cdp.clickText(domainLabel)
  await settle(cdp)
  const node = await cdp.evaluate(`
    const n = (globalThis.__atlasNodes || []).find((x) => x.name === ${JSON.stringify(name)})
    return n ? { id: n.id } : null
  `)
  if (!node) return { name, found: false }
  await cdp.evaluate(`globalThis.__atlasFocus(${JSON.stringify(node.id)}); return true`)
  await settle(cdp)
  await sleep(800)
  if (shotPath) await cdp.shot(shotPath)
  return await cdp.evaluate(`
    const hollow = document.querySelector('.ax-cd-hollow')
    const card = document.querySelector('.ax-card-detail, .ax-cd, .ax-card')
    return {
      name: ${JSON.stringify(name)},
      found: true,
      hollowText: hollow ? hollow.textContent.trim() : null,
      cardText: card ? card.innerText.replace(/\\s+/g, ' ').slice(0, 220) : null,
      cardClass: card ? card.className : null
    }
  `)
}

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav('/atlas')
await sleep(1200)

const llm = await probe(cdp, '大模型原理', 'AI Agent', 'data/qa/r180-1-llm-card.png')
const data = await probe(cdp, '数据治理与脏数据', '工程难题', 'data/qa/r180-2-data-card.png')

console.log(JSON.stringify({ llm, data }, null, 2))
await cdp.close()