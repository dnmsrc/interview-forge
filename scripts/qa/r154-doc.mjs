/**
 * r154 · 富文档试点验证（用户提出的三点）
 * ----------------------------------------------------------------------------
 *  A. 学习模式 0 点亮时，选中「文档骨架与渲染模式」后它的 5 个下级真的画出来了
 *     （此前可见集只画前两层，点进去落在空白处）
 *  B. 右键拖动 = 手抓画布（右移 → 画面右移），用合成 PointerEvent 测，
 *     因为 --hidden 实例收不到注入鼠标事件，而提窗口会抢用户焦点
 *  C. 富文档：Markdown 排版 / SVG 示意图 / 可运行代码块 / 全屏 + 目录
 * 用法：QA_QUIET=1 QA_PORT=9223 node scripts/qa/r154-doc.mjs
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav('/atlas')
// 硬刷新：同一会话里反复跑脚本时，上一次留下的面板/选中态会污染第一张图
await cdp.reloadHard(3000)
await sleep(1200)

const log = (...a) => console.log(...a)
/**
 * 把相机动画直接跑完。
 * 隐藏窗口里 rAF 被限速（实测 5~10fps），靠 sleep 等收敛要十几秒，
 * 而且每次都停在同一相位，截图看起来「没变化」。stepCamera 是确定性插值，
 * 连打 60 次等价于跑满一秒钟的动画。
 */
const settle = () => cdp.evaluate(`
  for (let i = 0; i < 60; i++) globalThis.__atlasStep()
  await new Promise(r => setTimeout(r, 120))
  return 1
`)
const openDoc = async () => {
  await cdp.evaluate(`
    const n = globalThis.__atlasNodes.find(x => x.name === '文档骨架与渲染模式')
    globalThis.__atlasFocus(n.id)
    return 1
  `)
  await settle()
  await cdp.evaluate(`
    document.querySelector('.ax-cd-doc')?.click()
    await new Promise(r => setTimeout(r, 600))
    return 1
  `)
}

/* ---------------------------- A. 下级可见性 ------------------------------ */
const vis = await cdp.evaluate(`
  const nodes = globalThis.__atlasNodes
  const target = nodes.find(n => n.name === '文档骨架与渲染模式')
  if (!target) return { err: 'no node' }
  globalThis.__atlasFocus(target.id)
  for (let i = 0; i < 60; i++) globalThis.__atlasStep()
  await new Promise(r => setTimeout(r, 200))
  const kids = nodes.filter(n => n.parentId === target.id)
  const drawn = kids.filter(k => globalThis.__atlasPts.has(k.id)).map(k => k.name)
  // 选中点与它的孩子是否都落在画面内（居中的直接判据）
  const c = document.querySelector('.ax-stage canvas').getBoundingClientRect()
  const at = globalThis.__atlasPts.get(target.id)
  return {
    total: kids.length,
    drawn: drawn.length,
    sel: at ? { x: Math.round(at.x), y: Math.round(at.y) } : null,
    center: { x: Math.round(c.width / 2), y: Math.round(c.height / 2) },
    kidOnScreen: kids.filter(k => {
      const a = globalThis.__atlasPts.get(k.id)
      return a && a.x > 0 && a.x < c.width && a.y > 0 && a.y < c.height
    }).length
  }
`)
log('A 下级绘制：', JSON.stringify(vis))
await sleep(700)
await cdp.shot('data/qa/r154-1-kids.png')

/* ---------------------------- B. 右键平移方向 ---------------------------- */
const pan = await cdp.evaluate(`
  const c = document.querySelector('.ax-stage canvas')
  const b = c.getBoundingClientRect()
  const sx = b.left + b.width * 0.42, sy = b.top + b.height * 0.62
  const mk = (t, x, y, button, buttons) => new PointerEvent(t, {
    bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse',
    clientX: x, clientY: y, button, buttons
  })
  const p0 = { ...globalThis.__atlasGoal }
  c.dispatchEvent(mk('pointerdown', sx, sy, 2, 2))
  const pressed = globalThis.__atlasDrag()
  for (let i = 1; i <= 6; i++) c.dispatchEvent(mk('pointermove', sx + i * 25, sy, 2, 2))
  const dPan = +(globalThis.__atlasGoal.panX - p0.panX).toFixed(2)
  const dPanY = +(globalThis.__atlasGoal.panY - p0.panY).toFixed(2)
  c.dispatchEvent(mk('pointerup', sx + 150, sy, 2, 0))
  return { pressed, dPan, dPanY }
`)
log(`B 右键右拖：drag 建立=${pan.pressed}，panX 变化 ${pan.dPan}（正数=画面右移跟手），panY ${pan.dPanY}`)

/* ---------------------------- C. 富文档 -------------------------------- */
await openDoc()
await sleep(500)
await cdp.shot('data/qa/r154-2-doc.png')

const stats = await cdp.evaluate(`
  const md = document.querySelector('.doc-md')
  if (!md) return { err: 'no md' }
  return {
    h2: md.querySelectorAll('.doc-h2').length,
    fig: md.querySelectorAll('.doc-fig img').length,
    code: md.querySelectorAll('pre.doc-code').length,
    play: md.querySelectorAll('.doc-play').length,
    callout: md.querySelectorAll('.doc-callout').length,
    table: md.querySelectorAll('table').length,
    tokens: md.querySelectorAll('pre.doc-code .tk-fn').length,
    firstH1: !!md.querySelector('.doc-h1')
  }
`)
log('C 内容统计：', JSON.stringify(stats))

// 慢滚到底，让 lazy 图全部进入视口后逐张确认
const imgs = await cdp.evaluate(`
  const body = document.querySelector('.doc-body')
  for (let y = 0; y < body.scrollHeight; y += 200) {
    body.scrollTop = y
    await new Promise(r => setTimeout(r, 220))
  }
  await new Promise(r => setTimeout(r, 1400))
  return [...document.querySelectorAll('.doc-fig img')].map(i => (i.complete && i.naturalWidth > 0 ? 1 : 0))
`)
log(`C 示意图 ${imgs.length} 张，加载成功 ${imgs.filter(Boolean).length} 张`)

const run = await cdp.evaluate(`
  document.querySelector('.doc-body').scrollTop = 0
  const host = document.querySelector('.doc-play')
  host.scrollIntoView({ block: 'center' })
  await new Promise(r => setTimeout(r, 500))
  host.querySelector('.doc-play-run').click()
  await new Promise(r => setTimeout(r, 700))
  return {
    edit: !host.querySelector('.doc-play-edit').hidden,
    frame: !host.querySelector('.doc-play-frame').hidden,
    len: (host.querySelector('.doc-play-frame').srcdoc || '').length
  }
`)
log('C 可运行块：', JSON.stringify(run))
await sleep(400)
await cdp.shot('data/qa/r154-3-play.png')

// 全屏单独走一次：重新打开面板再点，避免前面步骤残留状态
await cdp.evaluate(`
  document.querySelector('.doc-play-reset')?.click()
  document.querySelector('.ax-cd-close')?.click()
  await new Promise(r => setTimeout(r, 400))
  return 1
`)
await openDoc()
const full = await cdp.evaluate(`
  const btn = [...document.querySelectorAll('.doc-btn')].find(x => x.textContent.includes('全屏'))
  if (!btn) return { err: 'no-btn' }
  btn.click()
  await new Promise(r => setTimeout(r, 700))
  const doc = document.querySelector('.doc')
  return {
    isFull: !!doc && doc.classList.contains('is-full'),
    toc: document.querySelectorAll('.doc-toc a').length,
    width: Math.round(doc?.getBoundingClientRect().width || 0)
  }
`)
log('C 全屏：', JSON.stringify(full))
await sleep(500)
await cdp.shot('data/qa/r154-4-full.png')

await cdp.evaluate(`
  const heads = [...document.querySelectorAll('.doc-md .doc-h2')]
  heads[heads.length - 1]?.scrollIntoView({ block: 'start' })
  return 1
`)
await sleep(900)
await cdp.shot('data/qa/r154-5-practice.png')

await cdp.close()
log('done')