/**
 * R165 · 学习模式里「已学 / 未学」的对比度
 * ----------------------------------------------------------------------------
 * 不靠肉眼说「看着更明显了」：直接把每个节点在画布上的中心像素亮度采出来，
 * 比较已学组与未学组的平均亮度。只压暗不改颜色时，这个比值上不去——
 * 因为「暗一点的彩色」在屏幕上的亮度仍然不低。
 *
 * 阈值取 1.6：低于 1.6 基本是「稍微暗一点」，2 以上才是「一眼分得开」。
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)

await cdp.nav('/atlas')
await sleep(2800)

// 切到「学习」模式
await cdp.clickText('学习')
await sleep(1200)

const res = await cdp.evaluate(`
  const cv = document.querySelector('.ax-stage canvas')
  if (!cv) return { error: 'no canvas' }
  const ctx = cv.getContext('2d')
  const dpr = cv.width / cv.clientWidth
  const litIds = new Set(globalThis.__atlasLitIds())
  const nodes = globalThis.__atlasNodes

  const lumAt = (x, y) => {
    const px = Math.round(x * dpr)
    const py = Math.round(y * dpr)
    if (px < 3 || py < 3 || px >= cv.width - 3 || py >= cv.height - 3) return null
    const d = ctx.getImageData(px - 2, py - 2, 5, 5).data
    let s = 0
    for (let i = 0; i < d.length; i += 4) s += d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114
    return s / 25
  }

  let litSum = 0, litN = 0, unSum = 0, unN = 0
  for (const n of nodes) {
    const p = globalThis.__atlasNodeScreen(n.id)
    if (!p || !isFinite(p.x) || !isFinite(p.y)) continue
    const l = lumAt(p.x, p.y)
    if (l == null) continue
    if (litIds.has(n.id)) { litSum += l; litN++ } else { unSum += l; unN++ }
  }
  return {
    litAvg: litN ? litSum / litN : 0,
    unAvg: unN ? unSum / unN : 0,
    litN, unN
  }
`)

const ratio = res.unAvg > 0 ? res.litAvg / res.unAvg : 0
console.log(`已学 ${res.litN} 个，平均亮度 ${res.litAvg.toFixed(1)}`)
console.log(`未学 ${res.unN} 个，平均亮度 ${res.unAvg.toFixed(1)}`)
console.log(`亮度比 ${ratio.toFixed(2)}`)

const fail = []
const ok = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`)
  if (!cond) fail.push(name)
}
ok('两组都有样本', res.litN > 0 && res.unN > 0, `lit=${res.litN} un=${res.unN}`)
ok('已学明显亮于未学（≥1.6 倍）', ratio >= 1.6, ratio.toFixed(2))
ok('未学的确实被压到很暗（<40）', res.unAvg < 40, res.unAvg.toFixed(1))

await cdp.shot('data/qa/r165-learn-mode-fit.png')
// 凑近看单个点：整棵树缩到最远时点只有一两个像素，看不出「颜色差别」
await cdp.evaluate(`
  const lit = globalThis.__atlasLitIds()
  const n = globalThis.__atlasNodes.find((x) => x.id === lit[0])
  if (n) globalThis.__atlasFocus(n.id)
  await new Promise((r) => setTimeout(r, 1400))
  return true
`)
await cdp.shot('data/qa/r165-learn-mode-close.png')

console.log(fail.length ? `\n${fail.length} 项未通过：${fail.join(' / ')}` : '\n全部通过')
await cdp.close()
process.exit(fail.length ? 1 : 0)