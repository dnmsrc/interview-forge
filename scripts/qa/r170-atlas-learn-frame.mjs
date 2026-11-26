/**
 * R170 · 已学 / 未学 的放大对照（在同一个 evaluate 里取像素，彻底消除不同帧的漂移）
 * ----------------------------------------------------------------------------
 * R168/R169 连错两次，根因都不是判据，而是「采样」和「截图」发生在不同帧：
 * 相机是渐近缓动，最后十几像素要好几秒才收敛，focus 后右侧卡片出现又会改 canvas 宽度。
 * 于是用 A 帧的坐标去裁 B 帧的截图，必然错位——两次拼图都把 HTML 枝裁成了旁边的枝。
 *
 * 这一版不再截窗口：采样与 `canvas.toDataURL()` 在同一个 evaluate 里完成，
 * 导出的就是被采样那一帧的画布，坐标天然对齐，不需要任何 boundingRect 补偿。
 *
 * 量化只留两条站得住的：
 *   1. 环带能量（核心外 2~7px 的 |亮度-背景| 均值）——「环」的积分，不受单点噪声影响
 *   2. 核心对比度（中心与背景的亮度差）——已学是深蓝实心，未学是淡灰
 * 「核心更大」不能用：浅色底上它测的是对比度梯度，不是几何尺寸（实测反而更小）。
 */
import { Cdp, sleep } from './cdp.mjs'
import fs from 'node:fs'

// 反相轮廓（浅底深墨 / 深底近白）是这一版的核心改动，两个主题都得看，
// 所以走参数而不是再写一份脚本。
const THEME = process.env.QA_THEME === 'dark' ? 'dark' : 'light'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)

await cdp.nav('/atlas')
await sleep(2600)

const boot = await cdp.evaluate(`
  const nodes = globalThis.__atlasNodes || []
  const root = nodes.find((n) => n.name === 'HTML 与页面结构')
  if (!root) return { error: 'no html branch' }
  const kids = nodes.filter((n) => n.parentId === root.id)
  const pick = kids.slice(0, 4).map((n) => n.name)
  localStorage.setItem('atlas.manualLit.v1', JSON.stringify(pick))
  localStorage.setItem('forge.ui.theme', '${THEME}')
  return { picked: pick }
`)
if (boot.error) {
  console.log('FAIL 准备样本失败 —', boot.error)
  await cdp.close()
  process.exit(1)
}
console.log(`已学样本：${boot.picked.join('、')}`)

await cdp.reloadHard(3200)
await cdp.clickText('学习')
await sleep(1200)
await cdp.evaluate(`
  const n = globalThis.__atlasNodes.find((x) => x.name === 'HTML 与页面结构')
  if (n) globalThis.__atlasFocus(n.id)
  return true
`)

// 等相机停住再取帧：卡片出现会改 canvas 尺寸，cam 要重新收敛
const stable = await cdp.evaluate(`
  const snap = () => JSON.stringify(globalThis.__atlasCam)
  let prev = null, same = 0
  for (let i = 0; i < 80; i++) {
    const k = snap()
    if (k === prev) { if (++same >= 12) return { stable: true, waited: i * 120 } }
    else same = 0
    prev = k
    await new Promise((r) => setTimeout(r, 120))
  }
  return { stable: false, waited: 9600 }
`)
console.log(`相机稳定：${stable.stable}（${stable.waited}ms）`)

const res = await cdp.evaluate(`
  const cv = document.querySelector('.ax-stage canvas')
  if (!cv) return { error: 'no canvas' }
  const ctx = cv.getContext('2d')
  const dpr = cv.width / cv.clientWidth
  const litIds = new Set(globalThis.__atlasLitIds())
  const nodes = globalThis.__atlasNodes
  const nextId = globalThis.__atlasGuide ? globalThis.__atlasGuide().next : null

  const lumAt = (x, y) => {
    const px = Math.round(x * dpr)
    const py = Math.round(y * dpr)
    if (px < 2 || py < 2 || px >= cv.width - 2 || py >= cv.height - 2) return null
    const d = ctx.getImageData(px, py, 1, 1).data
    return d[0] * 0.299 + d[1] * 0.587 + d[2] * 0.114
  }
  const profile = (x, y) => {
    const out = []
    for (let r = 0; r <= 16; r++) {
      let s = 0, c = 0
      for (let k = 0; k < 8; k++) {
        const a = (k * Math.PI) / 4
        const l = lumAt(x + Math.cos(a) * r, y + Math.sin(a) * r)
        if (l != null) { s += l; c++ }
      }
      out.push(c ? s / c : null)
    }
    return out
  }
  const coreEdge = (prof, bg) => {
    const peak = prof[0]
    const half = (peak + bg) / 2
    for (let r = 1; r <= 12; r++) {
      const a = prof[r - 1], b = prof[r]
      if (a == null || b == null) return null
      if ((a - half) * (b - half) <= 0 && a !== b) {
        return r - 1 + Math.abs(a - half) / Math.abs(a - b)
      }
    }
    return null
  }
  const bandEnergy = (prof, r0, bg) => {
    let s = 0, n = 0
    for (let r = Math.ceil(r0 + 2); r <= Math.ceil(r0 + 7); r++) {
      if (prof[r] == null) continue
      s += Math.abs(prof[r] - bg)
      n++
    }
    return n ? s / n : 0
  }

  const cx = cv.clientWidth / 2, cy = cv.clientHeight / 2
  let litN = 0, unN = 0, litE = 0, unE = 0, litC = 0, unC = 0
  const samples = []
  for (const n of nodes) {
    if (n.depth <= 1) continue
    if (n.id === nextId) continue
    const p = globalThis.__atlasNodeScreen(n.id)
    if (!p || !isFinite(p.x) || !isFinite(p.y)) continue
    if (Math.hypot(p.x - cx, p.y - cy) > 240) continue
    const prof = profile(p.x, p.y)
    const bg = ((prof[15] ?? 0) + (prof[16] ?? 0)) / 2
    const contrast = Math.abs(prof[0] - bg)
    if (contrast < 8) continue
    const r0 = coreEdge(prof, bg)
    if (r0 == null) continue
    const e = bandEnergy(prof, r0, bg)
    const isLit = litIds.has(n.id)
    if (isLit) { litN++; litE += e; litC += contrast }
    else { unN++; unE += e; unC += contrast }
    samples.push({ id: n.id, name: n.name, lit: isLit, x: p.x, y: p.y })
  }
  // 关键：同一帧导出画布。采样用的坐标就在这张图上，不需要任何偏移补偿。
  const img = cv.toDataURL('image/png')
  return {
    theme: globalThis.__atlasTone().dark ? 'dark' : 'light',
    dpr,
    litN, unN,
    litE: litN ? litE / litN : 0,
    unE: unN ? unE / unN : 0,
    litC: litN ? litC / litN : 0,
    unC: unN ? unC / unN : 0,
    samples, img
  }
`)

if (res.error) {
  console.log('FAIL 画布未就绪 —', res.error)
  await cdp.close()
  process.exit(1)
}

const eRatio = res.unE > 0 ? res.litE / res.unE : 0
const cRatio = res.unC > 0 ? res.litC / res.unC : 0
console.log(`主题 ${res.theme} · dpr ${res.dpr}`)
console.log(`已学 ${res.litN} 个：环带能量 ${res.litE.toFixed(1)}，核心对比 ${res.litC.toFixed(1)}`)
console.log(`未学 ${res.unN} 个：环带能量 ${res.unE.toFixed(1)}，核心对比 ${res.unC.toFixed(1)}`)
console.log(`环带能量比 ${eRatio.toFixed(2)} · 核心对比比 ${cRatio.toFixed(2)}`)

const fail = []
const ok = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`)
  if (!cond) fail.push(name)
}
ok(`主题是 ${THEME}`, res.theme === THEME, res.theme)
ok('两组都有样本', res.litN > 0 && res.unN > 0, `lit=${res.litN} un=${res.unN}`)
// 浅底实测 6.9 倍。门槛压到 4 倍：低于这个数说明「靠环/轮廓」的方案又失效了，
// 那就不是调参能救的，得回头换维度。
ok('已学环带能量明显更高（≥4 倍）', eRatio >= 4, eRatio.toFixed(2))
ok('已学核心对比更强（≥2 倍）', cRatio >= 2, cRatio.toFixed(2))

// 落地：画布帧 + 坐标，两者同一帧
const b64 = res.img.replace(/^data:image\/png;base64,/, '')
fs.mkdirSync('data/qa', { recursive: true })
fs.writeFileSync(`data/qa/r170-canvas-${THEME}.png`, Buffer.from(b64, 'base64'))
fs.writeFileSync(`data/qa/r170-points-${THEME}.json`, JSON.stringify({
  shot: `data/qa/r170-canvas-${THEME}.png`,
  dpr: res.dpr,
  samples: res.samples.map((s) => ({ name: s.name, lit: s.lit, x: s.x, y: s.y }))
}, null, 2))

// 额外一张整窗口截图，用于确认「用户实际看到的样子」
await cdp.shot(`data/qa/r170-1-screen-${THEME}.png`)

console.log(fail.length ? `\n${fail.length} 项未通过：${fail.join(' / ')}` : '\n全部通过')
await cdp.close()
process.exit(fail.length ? 1 : 0)