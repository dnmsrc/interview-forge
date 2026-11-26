/**
 * R161 · 知识星海的讲解覆盖体检
 * ----------------------------------------------------------------------------
 * 用户的要求是「只要是知识点都应该提供讲解」。这里不去读代码猜，而是在渲染端
 * 逐个节点取「打开讲解会看到的字数」，把薄的和空的都点出来。
 * 口径：
 *  - < 60 字 视为空壳（只有标题或一句话，不构成讲解）
 *  - < 160 字 视为偏薄（能读，但没有「为什么 / 坑」，需要补）
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)

await cdp.nav('/atlas')
await sleep(2600)

const stat = await cdp.evaluate(`
  const nodes = globalThis.__atlasNodes
  const empty = []
  const thin = []
  const ok = []
  for (const n of nodes) {
    globalThis.__atlasSelect(n.id)
    const c = globalThis.__atlasCard()
    const chars = c.docChars || 0
    if (chars < 60) empty.push([n.name, chars])
    else if (chars < 160) thin.push([n.name, chars])
    else ok.push(chars)
  }
  globalThis.__atlasSelect(null)
  return { total: nodes.length, empty, thin, okCount: ok.length, okMin: Math.min(...ok) }
`)

console.log(`节点总数 ${stat.total}`)
console.log(`空壳（<60 字）：${stat.empty.length}`)
console.log(`偏薄（60-160 字）：${stat.thin.length}`)
console.log(`可用（>=160 字）：${stat.okCount}，最短 ${stat.okMin} 字`)
if (stat.empty.length) console.log('空壳样例：', JSON.stringify(stat.empty.slice(0, 8), null, 0))
if (stat.thin.length) console.log('偏薄样例：', JSON.stringify(stat.thin.slice(0, 8), null, 0))

await cdp.close()