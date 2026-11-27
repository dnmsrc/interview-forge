/**
 * R175 · 跨域同名提示与空壳主题提示
 * ----------------------------------------------------------------------------
 * 找茬报告里最实的两类体验问题：
 *   1. 同一知识点（缓存三连、算法、CORS 预检）在三片星云里各写一遍，页面没有任何标识；
 *   2. 标了必考的二级主题（大模型原理、发布与灰度）点开是空的，用户会以为自己漏看。
 * 这张图验的就是这两条提示真的出现在详情卡里。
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

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav('/atlas')
await sleep(1200)
await cdp.evaluate(`
  localStorage.setItem('forge.ui.theme', 'light')
  sessionStorage.removeItem('atlas:view.v2')
  return true
`)
await cdp.reloadHard(3200)
await sleep(1200)
await cdp.clickText('全览')
await settle(cdp)

const out = {}

// 1. 跨域同名：算法与数据结构（前端 + 公共基础都有）
const dup = await cdp.evaluate(`
  const nodes = globalThis.__atlasNodes || []
  const n = nodes.find((x) => x.name === '算法与数据结构')
  if (n) globalThis.__atlasFocus(n.id)
  return n ? { id: n.id, name: n.name } : null
`)
await settle(cdp)
await sleep(600)
out.dupNode = dup
out.dupText = await cdp.evaluate(`return document.querySelector('.ax-cd-dup')?.innerText.trim() || ''`)
await cdp.shot('data/qa/r175-1-dup.png')

// 1b. 主题簇跨域：缓存三连在三个域各写一遍，靠名字相等抓不到
await cdp.clickText('工程难题')
await settle(cdp)
const trio = await cdp.evaluate(`
  const nodes = globalThis.__atlasNodes || []
  const n = nodes.find((x) => x.name.includes('缓存穿透、击穿、雪崩'))
  if (n) globalThis.__atlasFocus(n.id)
  return n ? { id: n.id, name: n.name } : null
`)
await settle(cdp)
await sleep(600)
out.trioNode = trio
out.trioText = await cdp.evaluate(`return [...document.querySelectorAll('.ax-cd-dup-topic')].map((e) => e.innerText.trim()).join(' | ')`)
await cdp.shot('data/qa/r175-3-topic.png')

// 2. 空壳主题：大模型原理（AI 域，骨架里 mustMaster 但题库没有细分）
// 先飞到 AI 星云：直接对相机背后的节点调 focus 会静默失败（project 返回 null），
// 那是脚本的问题，不是用户能点到的位置
await cdp.evaluate(`return true`)
await cdp.clickText('AI Agent')
await settle(cdp)
const hollow = await cdp.evaluate(`
  const nodes = globalThis.__atlasNodes || []
  const n = nodes.find((x) => x.name === '大模型原理')
  if (n) globalThis.__atlasFocus(n.id)
  return n ? { id: n.id, name: n.name, kids: nodes.filter((c) => c.parentId === n.id).length } : null
`)
await settle(cdp)
await sleep(600)
out.hollowNode = hollow
out.hollowText = await cdp.evaluate(`return document.querySelector('.ax-cd-hollow')?.innerText.trim() || ''`)
await cdp.shot('data/qa/r175-2-hollow.png')

console.log(JSON.stringify(out, null, 2))
await cdp.close()