/**
 * R147 知识星海交互回归（滚轮方向 / 拖拽稳定 / 连线开关 / 点亮制）
 * ----------------------------------------------------------------------------
 * 断言的是行为，不是像素：
 *   - 滚轮向下 = 拉远，向上 = 推近（原来符号写反，这条是防回归的锁）
 *   - 拖拽中按住不动，相机一步都不许走（原来是惯性跟拖拽抢 goal，表现为抽搐）
 *   - 松手后仍有惯性，但幅度收敛
 *   - 单击不带出余转
 *   - 连线可关
 *   - 学习模式：零点亮给可下手的起点；点亮 N 个只长出对应的枝
 *   - 详情卡能出正文、点亮状态、练习入口
 *
 * 为什么用手推帧：隐藏窗口里 rAF 被节流，「发事件 + 睡几百毫秒」测出来的是
 * 被节流后的假象（曾因此误判「拖拽已修好」）。__atlasStep 让测试确定性推进帧。
 *
 * 用法：QA_QUIET=1 QA_PORT=9223 node scripts/qa/r147-atlas-interaction.mjs
 */
import { Cdp, sleep } from './cdp.mjs'

const assert = (ok, msg) => {
  if (!ok) throw new Error('断言失败: ' + msg)
}

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav('/atlas')
await sleep(2400)

const cam = () =>
  cdp.evaluate(`return JSON.stringify({
    yaw: +__atlasCam.yaw.toFixed(5),
    goalYaw: +__atlasGoal.yaw.toFixed(5),
    dist: +__atlasCam.dist.toFixed(1),
    goalDist: +__atlasGoal.dist.toFixed(1),
    drag: __atlasDrag()
  })`).then(JSON.parse)

const step = (n) => cdp.evaluate(`for (let i = 0; i < ${n}; i++) __atlasStep(); return 1`)
const clickSeg = (text) =>
  cdp.evaluate(`return (() => {
    const b = [...document.querySelectorAll('.ax-seg button')].find(x => x.textContent.trim() === '${text}')
    if (b) b.click()
    return !!b
  })()`)
const clickTool = (text) =>
  cdp.evaluate(`return (() => {
    const b = [...document.querySelectorAll('.ax-tools button')].find(x => x.textContent.trim() === '${text}')
    if (b) b.click()
    return !!b
  })()`)
const wheel = async (dy, times) => {
  await cdp.evaluate(`return (() => {
    const c = document.querySelector('.ax-stage canvas')
    const r = c.getBoundingClientRect()
    for (let i = 0; i < ${times}; i++) {
      c.dispatchEvent(new WheelEvent('wheel', { deltaY: ${dy}, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true, cancelable: true }))
    }
  })()`)
  await sleep(120)
  await step(60)
  await sleep(80)
}

/* --------------------------------- 滚轮方向 -------------------------------- */

await clickSeg('全览')
await sleep(500)
await cdp.evaluate(`return (() => { __atlasGoal.dist = 2300 })()`)
await step(60)

const before = await cam()
await wheel(120, 3)
const down = await cam()
assert(down.goalDist > before.goalDist + 10, `向下滚应变远: ${before.goalDist} → ${down.goalDist}`)

await wheel(-120, 6)
const up = await cam()
assert(up.goalDist < down.goalDist - 10, `向上滚应变近: ${down.goalDist} → ${up.goalDist}`)

/* --------------------------------- 拖拽稳定 -------------------------------- */

const send = (type, x, y) =>
  cdp.cmd('Input.dispatchMouseEvent', {
    type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1
  })

const cx = 840
const cy = 470
await send('mouseMoved', cx, cy)
await send('mousePressed', cx, cy)
await sleep(40)
for (let i = 1; i <= 4; i++) {
  await send('mouseMoved', cx + i * 20, cy)
  await sleep(25)
}
await step(12)

const dragStart = await cam()
assert(dragStart.drag === true, '按下后应进入拖拽态')

// 按住不动，连续推 24 帧：目标与相机都不该继续变
await step(24)
const held = await cam()
assert(
  Math.abs(held.goalYaw - dragStart.goalYaw) < 1e-4 &&
  Math.abs(held.yaw - dragStart.yaw) < 1e-4,
  `按住不动仍在动: goalYaw ${dragStart.goalYaw}→${held.goalYaw}, yaw ${dragStart.yaw}→${held.yaw}`
)

// 松手后应有惯性（画面再走一点），但必须收敛
await send('mouseReleased', cx + 80, cy)
const released = await cam()
await step(30)
const inertia = await cam()
const carried = Math.abs(inertia.goalYaw - released.goalYaw)
assert(carried > 0.002, `松手后应有惯性，实际推进 ${carried}`)
await step(200)
const settled = await cam()
assert(Math.abs(settled.goalYaw - inertia.goalYaw) < 0.01, '惯性应该收敛而不是一直转')

// 单击（无位移）不该带出余转
await send('mouseMoved', cx, cy)
await send('mousePressed', cx, cy)
await sleep(30)
await send('mouseReleased', cx, cy)
const clicked = await cam()
await step(30)
const afterClick = await cam()
assert(Math.abs(afterClick.yaw - clicked.yaw) < 1e-3, '单击后不该继续转')

/* ---------------------------------- 连线开关 -------------------------------- */

assert(await clickTool('连线'), '找不到连线按钮')
await sleep(500)
const edgesOff = await cdp.evaluate(`return document.querySelector('.ax-btn.on') ? [...document.querySelectorAll('.ax-tools button')].filter(b => b.textContent.trim() === '连线')[0].className : ''`)
assert(/ax-btn/.test(edgesOff) && !/on/.test(edgesOff), `连线关闭后按钮不该是 on: ${edgesOff}`)
await cdp.shot('data/qa/r147-edges-off.png')
await clickTool('连线')
await sleep(400)

/* ----------------------------------- 点亮制 --------------------------------- */

await cdp.evaluate(`localStorage.removeItem('atlas.manualLit.v1'); localStorage.removeItem('atlas.skippedStages.v2'); return 1`)
await cdp.reloadHard(2600)
await cdp.nav('/atlas')
await sleep(2000)

assert(await clickSeg('学习'), '找不到学习模式按钮')
await sleep(900)
const cold = await cdp.evaluate(`return JSON.stringify({
  nodes: __atlasPts.size,
  scale: document.querySelector('.ax-scale')?.textContent.trim() ?? '',
  guide: document.querySelector('.ax-guide')?.innerText ?? ''
})`).then(JSON.parse)
assert(cold.nodes > 20, `零点亮时也要给可下手的起点，实际只有 ${cold.nodes} 个点`)
assert(/第 1 阶段/.test(cold.guide), `零点亮时应停在第 1 阶段，实际: ${cold.guide.slice(0, 40)}`)
assert(cold.guide.includes('从这里开始'), '引导条要给出明确的起点按钮')

// 塞三个已点亮，看是否只长对应的枝
const LIT = ['Proxy 拦截', 'diff 算法', '模块拆分']
await cdp.evaluate(`localStorage.setItem('atlas.manualLit.v1', JSON.stringify(${JSON.stringify(LIT)})); return 1`)
await cdp.reloadHard(2400)
await cdp.nav('/atlas')
await sleep(1800)
await clickSeg('学习')
await sleep(900)
const litState = await cdp.evaluate(`return JSON.stringify({
  nodes: __atlasPts.size,
  scale: document.querySelector('.ax-scale')?.textContent.trim() ?? '',
  guide: document.querySelector('.ax-guide')?.innerText ?? ''
})`).then(JSON.parse)
assert(/已点亮 3 \/ \d+/.test(litState.scale), `进度不对: ${litState.scale}`)
const totalNodes = Number((litState.scale.match(/\/ (\d+)/) || [])[1] || 0)
assert(litState.nodes > 3 && litState.nodes < totalNodes, `点亮 3 个后应是稀疏视图，实际 ${litState.nodes} 个点`)
// 引导常驻（指出下一段该学什么），不再像旧的 coach 只在零点亮时出现
assert(litState.guide.includes('阶段'), '学习模式应一直有阶段引导')
await cdp.shot('data/qa/r147-learn-lit.png')

/* ---------------------------------- 详情卡 ---------------------------------- */

// 聚焦一个有题库映射的知识点再点它：画面中心那个往往是无映射的根节点，
// 点它只能验证「卡片能开」，验证不了「练这个考点」这条闭环
const pt = await cdp.evaluate(`return (() => {
  const n = __atlasNodes.find(x => x.name === 'Proxy 拦截')
  if (!n) return JSON.stringify({ err: 'no-target' })
  __atlasFocus(n.id)
  // step 只动相机，render 才更新投影；不重绘就读坐标，点到的还是旧帧的位置
  for (let i = 0; i < 100; i++) { __atlasStep(); __atlasRender() }
  const at = __atlasPts.get(n.id)
  const r = document.querySelector('.ax-stage canvas').getBoundingClientRect()
  return JSON.stringify({ x: r.left + at.x, y: r.top + at.y })
})()`).then(JSON.parse)
assert(!pt.err, '找不到「Proxy 拦截」节点')

await send('mouseMoved', pt.x, pt.y)
await send('mousePressed', pt.x, pt.y)
await sleep(30)
await send('mouseReleased', pt.x, pt.y)
await sleep(600)

const card = await cdp.evaluate(`return JSON.stringify({
  open: !!document.querySelector('.ax-card'),
  name: document.querySelector('.ax-cd-head b')?.textContent ?? '',
  empty: !!document.querySelector('.ax-cd-note--empty'),
  noteLen: (document.querySelector('.ax-cd-note')?.textContent ?? '').length,
  litLine: (document.querySelector('.ax-cd-lit')?.textContent ?? '').trim().replace(/\\s+/g, ' '),
  practice: document.querySelector('.ax-cd-practice')?.textContent.trim() ?? ''
})`).then(JSON.parse)
assert(card.open, '单击节点应出详情卡')
// 空态也有一段提示文字，只断言长度会被它骗过，必须显式排除
assert(!card.empty, '详情卡落到了「还没有正文」空态')
assert(card.noteLen > 40, `详情卡正文过短，实际 ${card.noteLen} 字`)
assert(card.practice.length > 0, '详情卡应有练习入口')
assert(card.practice === '练这个考点', `有题库映射的节点应显示定向入口，实际「${card.practice}」`)
await cdp.shot('data/qa/r147-card.png')

/* ------------------------- 闭环：详情卡 → 定向练习 ------------------------- */

const pracBtn = await cdp.evaluate(`return (() => {
  const b = document.querySelector('.ax-cd-practice')
  if (!b) return null
  const q = b.getBoundingClientRect()
  return JSON.stringify({ x: q.left + q.width / 2, y: q.top + q.height / 2 })
})()`).then(JSON.parse)
assert(pracBtn, '找不到练习按钮')

await send('mousePressed', pracBtn.x, pracBtn.y)
await sleep(30)
await send('mouseReleased', pracBtn.x, pracBtn.y)
await sleep(2200)

const nav = await cdp.evaluate(`return JSON.stringify({
  hash: location.hash,
  scope: (document.querySelector('.scope-strip')?.textContent ?? '').trim().replace(/\\s+/g, ' ')
})`).then(JSON.parse)
assert(/\/practice\?node=fe\.vue\./.test(nav.hash), `没带上考点跳转: ${nav.hash}`)
assert(/只在这个考点内/.test(nav.scope), `练习页没限定考点: ${nav.scope}`)
await cdp.shot('data/qa/r147-practice-from-card.png')

// 测试会把模式停在「学习」，清掉记忆，别让下次进入默认变成稀疏视图
await cdp.evaluate(`localStorage.removeItem('atlas.manualLit.v1'); localStorage.removeItem('atlas.mode.v1'); return 1`)
console.log(`R147 通过：滚轮方向正确、拖拽按住不漂且有惯性、连线可关、点亮制 ${litState.scale}、详情卡带正文`)
console.log(`  详情：${card.name} / ${card.litLine} / 正文 ${card.noteLen} 字 / 入口「${card.practice}」`)
await cdp.close()