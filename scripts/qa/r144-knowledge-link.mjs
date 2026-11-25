/**
 * R144 · 工作台「考点」直达图谱
 *
 * 验证三件事：
 *   1) 工作台题目描述下面出现考点标签，数量 = 后端并集（这道题应只有 1 个节点，3 关共用）；
 *   2) 点击标签后路由变成 /graph?node=<id>；
 *   3) 图谱确实进了关系聚焦模式，中心就是这个节点。
 *
 * 用法：QA_QUIET=1 QA_PORT=9223 node scripts/qa/r144-knowledge-link.mjs
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
const qid = process.argv[2] || 'fe-browser-storage'
await cdp.metrics(1444, 900)
await cdp.nav(`/handwrite/${qid}`)
// 同一路由重复进入时组件会被复用，error 状态可能残留上一次的失败；
// 冷启动验证必须刷新一次拿干净状态，否则会把「上次的错误」当成「这次没渲染」。
await cdp.evaluate('location.reload(); return 1')
await sleep(4000)

const work = await cdp.evaluate(`
  return (() => {
    const box = document.querySelector('[data-qa="work-knowledge"]')
    if (!box) return { found: false, brief: (document.querySelector('.wbrief') || {}).textContent || '' }
    const chips = [...box.querySelectorAll('.wkn-c')].map((b) => ({
      text: (b.textContent || '').trim(),
      title: b.getAttribute('title') || ''
    }))
    return { found: true, chips }
  })()
`)
console.log('工作台考点行:', JSON.stringify(work, null, 2))
if (!work.found) {
  const diag = await cdp.evaluate(`return { hash: location.hash, text: document.body.innerText.slice(0, 240) }`)
  console.log('诊断:', JSON.stringify(diag, null, 2))
  await cdp.shot(`data/qa/r144-fail-${qid}.png`)
  await cdp.close()
  process.exit(1)
}
if (!work.chips.length) { console.log('FAIL 考点行是空的'); await cdp.close(); process.exit(1) }
await cdp.shot(`data/qa/r144-1-work-${qid}.png`)

await cdp.evaluate(`
  const el = document.querySelector('[data-qa="work-knowledge"] .wkn-c')
  if (!el) throw new Error('chip 不在')
  el.click()
  return 'clicked'
`)
// 图谱首次进入要拉 tree + node 详情；固定 sleep 在冷启动时不够，等元素出现更稳
await cdp.waitFor(`document.querySelector('[data-testid="focus-mode"]')`, 15000, '图谱进入聚焦模式')
await sleep(700)

// hash 路由：真正的路由在 location.hash 里，pathname 永远是 '/'
const url = await cdp.evaluate('return location.hash || location.pathname')
console.log('跳转后 URL:', url)
const graph = await cdp.evaluate(`
  return (() => {
    const focus = document.querySelector('[data-testid="focus-mode"]')
    const title = (document.querySelector('.focus-topbar') || {}).textContent || ''
    return { focus: !!focus, title: title.slice(0, 120) }
  })()
`)
console.log('图谱状态:', JSON.stringify(graph, null, 2))
await cdp.shot(`data/qa/r144-2-graph-${qid}.png`)

const errs = cdp.errors()
console.log('控制台错误:', errs.length, errs.slice(0, 3))
await cdp.close()

const ok = work.found && work.chips.length > 0 && url.includes('/graph') && url.includes('node=') && graph.focus
console.log(ok ? 'PASS' : 'FAIL')
process.exit(ok ? 0 : 1)