/**
 * r155c：电信号流光是否真的在「流」
 * 静态截图看不出 2px 光点在动，所以沿一条已知的 lit 边采样亮度：
 * 若流光存在且在移动，两次采样里「最暗点」的位置会沿父→子方向推移。
 * 浅色下光点是压深的墨色（比浅底暗），深色下是提亮的白点（比深底亮），
 * 所以两种主题分别找 argmin / argmax。
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
const prefs = await cdp.evaluate(`
  const out = {}
  for (const k of ['atlas.mode.v1', 'atlas.solo.v1', 'forge.ui.theme']) out[k] = localStorage.getItem(k)
  return out
`)

// 统一走浅色 + 学习非专注
await cdp.evaluate(`localStorage.setItem('forge.ui.theme', 'light'); localStorage.setItem('atlas.solo.v1', '0'); return true`)
await cdp.cmd('Page.reload', { ignoreCache: false })
await sleep(4200)
await cdp.nav('/atlas')
await sleep(2600)
await cdp.evaluate(`
  const btn = [...document.querySelectorAll('.ax-seg button')].find((b) => b.textContent.trim() === '学习')
  btn && btn.click()
  return true
`)
await sleep(900)

const probe = await cdp.evaluate(`
  const nodes = globalThis.__atlasNodes
  const child = nodes.find((n) => n.name === '文档骨架与渲染模式')
  if (!child) return { ok: false, why: '找不到目标节点' }
  const parent = nodes.find((n) => n.id === child.parentId)
  globalThis.__atlasFocus(parent.id)
  // 手动把镜头推到边附近：focus 只居中父节点，这里再稳几帧
  for (let i = 0; i < 30; i++) globalThis.__atlasStep()
  globalThis.__atlasRender()

  const pts = globalThis.__atlasPts
  const a = pts.get(child.id)
  const b = pts.get(parent.id)
  if (!a || !b) return { ok: false, why: '边不在可见集' }

  const c = document.querySelector('.ax-stage canvas')
  const ctx = c.getContext('2d')
  const dpr = c.width / c.getBoundingClientRect().width
  const tn = globalThis.__atlasTone()

  // 沿父→子 采样，避开两端节点本体（0.15 ~ 0.85）
  const N = 48
  const sample = () => {
    const vals = []
    for (let i = 0; i <= N; i++) {
      const u = 0.15 + (i / N) * 0.7
      const x = Math.round((b.x + (a.x - b.x) * u) * dpr)
      const y = Math.round((b.y + (a.y - b.y) * u) * dpr)
      const d = ctx.getImageData(x, y, 1, 1).data
      vals.push({ u: +(u.toFixed(3)), lum: d[0] + d[1] + d[2] })
    }
    return vals
  }
  const extreme = (vals) => {
    // 浅底找最暗（墨点），深底找最亮（白点）
    let best = vals[0]
    for (const v of vals) {
      if (tn.dark ? v.lum > best.lum : v.lum < best.lum) best = v
    }
    return best
  }

  globalThis.__atlasRender()
  const s1 = sample()
  await new Promise((r) => setTimeout(r, 700))
  globalThis.__atlasRender()
  const s2 = sample()
  const e1 = extreme(s1)
  const e2 = extreme(s2)
  const median = (arr) => arr.slice().sort((p, q) => p - q)[Math.floor(arr.length / 2)]
  const bg = median(s1.map((v) => v.lum))
  return {
    ok: true,
    dark: tn.dark,
    backgroundLum: bg,
    first: e1,
    second: e2,
    /** 极值点是否沿边移动了；0 说明流光没在动 */
    shiftU: +Math.abs(e2.u - e1.u).toFixed(3),
    /** 极值与背景的亮度差，说明光点本身是否可见 */
    contrast: +Math.abs(e1.lum - bg).toFixed(0),
    edge: parent.name + ' → ' + child.name
  }
`)
console.log('流光：', JSON.stringify(probe))

// 局部放大截图，肉眼再看一眼（2x）
const clip = await cdp.evaluate(`
  const pts = globalThis.__atlasPts
  const nodes = globalThis.__atlasNodes
  const child = nodes.find((n) => n.name === '文档骨架与渲染模式')
  const parent = nodes.find((n) => n.id === child.parentId)
  const a = pts.get(child.id)
  const b = pts.get(parent.id)
  // __atlasPts 是画布内坐标；captureScreenshot 的 clip 是页面坐标，必须加画布偏移，
  // 否则截到的是隔壁分支（上次就是这么截错的）
  const r = document.querySelector('.ax-stage canvas').getBoundingClientRect()
  const x0 = r.left + Math.min(a.x, b.x) - 130
  const y0 = r.top + Math.min(a.y, b.y) - 110
  return { x: Math.max(0, x0), y: Math.max(0, y0), w: Math.abs(a.x - b.x) + 260, h: Math.abs(a.y - b.y) + 220 }
`)
const png = await cdp.cmd('Page.captureScreenshot', {
  format: 'png',
  clip: { x: Math.round(clip.x), y: Math.round(clip.y), width: Math.round(clip.w), height: Math.round(clip.h), scale: 2 }
})
const fs = await import('node:fs')
fs.mkdirSync('data/qa', { recursive: true })
fs.writeFileSync('data/qa/r155c-flow.png', Buffer.from(png.data, 'base64'))
console.log('放大截图：data/qa/r155c-flow.png')

// 还原
await cdp.evaluate(`
  localStorage.setItem('forge.ui.theme', ${JSON.stringify(prefs['forge.ui.theme'] || 'light')})
  const m = ${JSON.stringify(prefs['atlas.mode.v1'])}
  const s = ${JSON.stringify(prefs['atlas.solo.v1'])}
  if (m === null) localStorage.removeItem('atlas.mode.v1'); else localStorage.setItem('atlas.mode.v1', m)
  if (s === null) localStorage.removeItem('atlas.solo.v1'); else localStorage.setItem('atlas.solo.v1', s)
  return true
`)
console.log('偏好已还原')
await cdp.close()