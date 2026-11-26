/**
 * r155：图谱五项改动的机器验证
 *   1 专注模式收节点（隐藏未学）
 *   2 左键拖拽跟手、惯性不失控
 *   3 亮/暗主题跟随窗口
 *   4 电信号流光（视觉，靠截图）
 *   5 遗忘明暗（数据是否存在 + 视觉）
 *
 * 两个必须注意的坑：
 *   - 合成事件要打在 canvas 上，但 clientX/Y 是页面坐标，必须加上画布的 rect 偏移；
 *     __atlasPts 里的 x/y 是画布内坐标。
 *   - 主题由 lib/theme 的 isDark 决定（applyTheme 再把结果写到 html[data-theme]）。
 *     直接改 dataset 不会让 isDark 变化，必须走「写偏好 + 重载」，与用户点按钮同一条路径。
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)

// 临时实例与用户实例共用 data 目录 → localStorage 是共享的。
// QA 会写 mode/solo/theme，必须原样还原，否则会改掉用户下次打开时的偏好。
const PREF_KEYS = ['atlas.mode.v1', 'atlas.solo.v1', 'forge.ui.theme', 'atlas.skippedStages.v2']
const prefs = await cdp.evaluate(`
  const out = {}
  for (const k of ${JSON.stringify(PREF_KEYS)}) out[k] = localStorage.getItem(k)
  return out
`)

const useTheme = async (mode) => {
  await cdp.evaluate(`localStorage.setItem('forge.ui.theme', '${mode}'); return true`)
  // 主题在 main.ts 启动时读一次偏好 → 必须整页重载才会重新求值
  await cdp.cmd('Page.reload', { ignoreCache: false })
  await sleep(4200)
  await cdp.nav('/atlas')
  await sleep(2600)
  return cdp.evaluate(`
    return {
      dark: globalThis.__atlasTone().dark,
      attr: document.documentElement.dataset.theme,
      bg: globalThis.__atlasTone().bg0
    }
  `)
}

await cdp.nav('/atlas')
await sleep(2800)
// 先把专注关掉：上一轮 QA 可能把它持久化成 true，否则「学习模式可见数」测的是 solo
await cdp.evaluate(`globalThis.__atlasSetSolo(false); return true`)
await sleep(300)

const base = await cdp.evaluate(`
  const g = globalThis
  return {
    nodes: g.__atlasNodes.length,
    lit: g.__atlasLitCount(),
    mem: g.__atlasMemCount(),
    dark: g.__atlasTone().dark,
    guide: g.__atlasGuide()
  }
`)
console.log('初始：', JSON.stringify(base))

/* ------------------------------ 拖拽手感 ------------------------------ */
const drag = await cdp.evaluate(`
  const c = document.querySelector('.ax-stage canvas')
  const b = c.getBoundingClientRect()
  const sx = b.left + b.width * 0.5
  const sy = b.top + b.height * 0.5
  const mk = (type, x, y, button, buttons) => new PointerEvent(type, {
    bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse',
    clientX: x, clientY: y, button, buttons
  })
  const lag = []
  const g0 = globalThis.__atlasGoal.yaw
  c.dispatchEvent(mk('pointerdown', sx, sy, 0, 1))
  for (let i = 1; i <= 8; i++) {
    c.dispatchEvent(mk('pointermove', sx + i * 20, sy, 0, 1))
    // 拖拽期间相机应与目标完全一致（lag 全 0 才算「跟手」）
    lag.push(+(globalThis.__atlasCam.yaw - globalThis.__atlasGoal.yaw).toFixed(6))
  }
  const moved = +(globalThis.__atlasGoal.yaw - g0).toFixed(4)
  c.dispatchEvent(mk('pointerup', sx + 160, sy, 0, 0))
  const y0 = globalThis.__atlasGoal.yaw
  for (let i = 0; i < 40; i++) globalThis.__atlasStep()
  const inertia = +(globalThis.__atlasGoal.yaw - y0).toFixed(4)
  return { lag, moved, expect: +(160 * 0.0052).toFixed(4), inertia }
`)
console.log('拖拽：', JSON.stringify(drag))

/* ------------------------------ 点击选中 ------------------------------ */
const click = await cdp.evaluate(`
  const c = document.querySelector('.ax-stage canvas')
  const b = c.getBoundingClientRect()
  const mk = (type, x, y, button, buttons) => new PointerEvent(type, {
    bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse',
    clientX: x, clientY: y, button, buttons
  })
  // 先聚焦一个真实存在的深层节点，再在它身上点
  const target = globalThis.__atlasNodes.find((n) => n.depth === 2 && n.name === '文档骨架与渲染模式')
    || globalThis.__atlasNodes.find((n) => n.depth === 2)
  globalThis.__atlasFocus(target.id)
  globalThis.__atlasRender()
  const at = globalThis.__atlasPts.get(target.id)
  if (!at) return { ok: false, why: 'target 不在可见集' }
  const px = b.left + at.x
  const py = b.top + at.y
  c.dispatchEvent(mk('pointerdown', px, py, 0, 1))
  // 手抖 2px（小于 DRAG_DEAD=4）应当仍算点击，而不是拖拽
  c.dispatchEvent(mk('pointermove', px + 2, py + 1, 0, 1))
  c.dispatchEvent(mk('pointerup', px + 2, py + 1, 0, 0))
  return { ok: true, picked: globalThis.__atlasSel(), target: target.id, at: { x: Math.round(at.x), y: Math.round(at.y) } }
`)
console.log('点击（含 2px 手抖）：', JSON.stringify(click))

/* ------------------------------ 专注模式 ------------------------------ */
await cdp.evaluate(`
  const btn = [...document.querySelectorAll('.ax-seg button')].find((b) => b.textContent.trim() === '学习')
  btn && btn.click()
  return true
`)
await sleep(600)
const before = await cdp.evaluate(`
  const v = globalThis.__atlasVisible()
  return { size: v ? v.size : -1, total: globalThis.__atlasNodes.length, solo: globalThis.__atlasSolo() }
`)
await cdp.shot('data/qa/r155-learn.png')

await cdp.evaluate(`globalThis.__atlasSetSolo(true); return true`)
await sleep(700)
const after = await cdp.evaluate(`
  const v = globalThis.__atlasVisible()
  return {
    size: v ? v.size : -1,
    hidden: globalThis.__atlasNodes.length - (v ? v.size : 0),
    solo: globalThis.__atlasSolo(),
    guide: globalThis.__atlasGuide()
  }
`)
await cdp.shot('data/qa/r155-solo.png')
console.log('学习模式可见：', JSON.stringify(before))
console.log('专注模式：', JSON.stringify(after))

/* ------------------------------ 渲染开销 ------------------------------ */
// 全览模式才是 1176 个点的真实压力；solo 下只有十几个，测了没意义
await cdp.evaluate(`globalThis.__atlasSetSolo(false); return true`)
await sleep(400)
await cdp.evaluate(`
  const btn = [...document.querySelectorAll('.ax-seg button')].find((b) => b.textContent.trim() === '全览')
  btn && btn.click()
  return true
`)
await sleep(600)
const costAll = await cdp.evaluate(`
  const runs = []
  for (let i = 0; i < 8; i++) runs.push(globalThis.__atlasRenderCost())
  runs.sort((a, b) => a - b)
  return { median: runs[4], max: runs[runs.length - 1] }
`)
console.log('全览单帧渲染(ms)：', JSON.stringify(costAll))

/* ------------------------------ 遗忘数据 ------------------------------ */
const mem = await cdp.evaluate(`
  const map = globalThis.__atlasMem()
  const nodes = globalThis.__atlasNodes
  const litIds = new Set()
  for (const n of nodes) {
    // 从 __atlasDue/可见集推不出点亮集合，直接用迷宫钩子：已点亮节点的 dim=1，
    // 但更可靠的是读 memByNode 里存在且节点本身有题的。这里用 __atlasLearn 系列钩子。
  }
  const rows = []
  for (const [name, m] of map) {
    if (m.bucket === 'unknown') continue
    rows.push({ name, bucket: m.bucket, r: +m.retention.toFixed(2), amp: m.amp, due: m.dueIn })
  }
  rows.sort((a, b) => a.r - b.r)
  return { memCount: map.size, known: rows.length, rows: rows.slice(0, 8), due: globalThis.__atlasDue().length }
`)
console.log('记忆数据（真实 retention）：', JSON.stringify(mem))

/* --------------------------- 遗忘动画是否真的在动 --------------------------- */
// 在两帧之间读同一个已点亮节点的像素亮度：脉动幅度为 0 时两次完全一样，
// 有呼吸时应该有差。读 canvas 像素比看截图更硬。
const pulse = await cdp.evaluate(`
  const due = globalThis.__atlasDue()
  const litIds = globalThis.__atlasLitIds()
  const id = (due[0] && due[0].id) || litIds[0]
  if (!id) return { ok: false, why: '没有任何已点亮节点，无法测呼吸' }
  const node = globalThis.__atlasNodes.find((n) => n.id === id)
  const mem = globalThis.__atlasMem().get(node.name) || { bucket: 'manual', amp: 0.06 }
  globalThis.__atlasFocus(id)
  // focus 只设目标，相机还要阻尼过去；不推帧的话采样点可能还在画布外（读出全 0）
  for (let i = 0; i < 60; i++) globalThis.__atlasStep()
  globalThis.__atlasRender()
  const at = globalThis.__atlasPts.get(id)
  if (!at) return { ok: false, why: '目标不可见' }
  const c = document.querySelector('.ax-stage canvas')
  const ctx = c.getContext('2d')
  const dpr = c.width / c.getBoundingClientRect().width
  const read = () => {
    const d = ctx.getImageData(Math.round(at.x * dpr), Math.round(at.y * dpr), 1, 1).data
    return d[0] + d[1] + d[2]
  }
  // 呼吸周期最短 1/0.28 ≈ 3.6s，隔 0.9s 抽样足够采到不同相位
  const samples = []
  const t0 = performance.now()
  while (performance.now() - t0 < 1600) {
    globalThis.__atlasRender()
    samples.push(read())
    await new Promise((r) => setTimeout(r, 90))
  }
  return {
    ok: true, name: node.name, bucket: mem.bucket, samples: samples.length,
    min: Math.min(...samples), max: Math.max(...samples),
    delta: Math.max(...samples) - Math.min(...samples)
  }
`)
console.log('遗忘呼吸：', JSON.stringify(pulse))

/* ------------------------------ 主题两套 ------------------------------ */
const light = await useTheme('light')
await cdp.shot('data/qa/r155-light.png')
console.log('light →', JSON.stringify(light))
const dark = await useTheme('dark')
await cdp.shot('data/qa/r155-dark.png')
console.log('dark  →', JSON.stringify(dark))

// 还原成用户原来的偏好：主题走 useTheme（整页重载才生效），其余键直接写回
const origThemeMode = prefs['forge.ui.theme'] || 'light'
await useTheme(origThemeMode)
await cdp.evaluate(`
  const p = ${JSON.stringify(prefs)}
  for (const [k, v] of Object.entries(p)) {
    if (k === 'forge.ui.theme') continue
    if (v === null) localStorage.removeItem(k)
    else localStorage.setItem(k, v)
  }
  return true
`)
const restored = await cdp.evaluate(`
  const out = {}
  for (const k of ${JSON.stringify(PREF_KEYS)}) out[k] = localStorage.getItem(k)
  return out
`)
console.log('偏好已还原：', JSON.stringify(restored))

await cdp.close()