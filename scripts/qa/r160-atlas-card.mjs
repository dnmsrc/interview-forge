/**
 * R160 · 知识星海：卡片分层 / 讲解兜底 / 练习回程 / 左右键
 * ----------------------------------------------------------------------------
 * 断言四件事：
 *  1) 没有专属题的节点，卡片上不出现练习按钮（只有「打开讲解」）；
 *  2) 每个知识点都有讲解，且讲解面板里确实有正文（不是空壳）；
 *  3) 从卡片跳去练习，练习页有「返回知识星海」，回来时相机与选中都还在；
 *  4) 左键拖 = 平移（panX 变、yaw 不变），右键拖 = 旋转（yaw 变）。
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)

const fail = []
const ok = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`)
  if (!cond) fail.push(name)
}

/** 真实鼠标拖拽：按 6 段推进，让 pointermove 有足够帧 */
async function drag(x, y, dx, dy, button = 'left') {
  const buttons = button === 'left' ? 1 : 2
  await cdp.cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: 1, buttons })
  for (let i = 1; i <= 6; i++) {
    await cdp.cmd('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: x + (dx * i) / 6,
      y: y + (dy * i) / 6,
      button,
      buttons
    })
    await sleep(20)
  }
  await cdp.cmd('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: x + dx,
    y: y + dy,
    button,
    clickCount: 1,
    buttons: 0
  })
  await sleep(120)
}

const selectByName = (name) => `
  const n = globalThis.__atlasNodes.find((x) => x.name === ${JSON.stringify(name)})
  if (!n) return { missing: true }
  globalThis.__atlasSelect(n.id)
  await new Promise((r) => setTimeout(r, 120))
  return { id: n.id, card: globalThis.__atlasCard() }
`

await cdp.nav('/atlas')
await sleep(2800)

/* ------------------------- 1) 无专属题：不出练习按钮 ------------------------- */
const noPrac = await cdp.evaluate(selectByName('怪异模式与标准模式的差异'))
ok('节点存在（怪异模式与标准模式的差异）', !noPrac.missing)
ok('该节点没有专属题映射', noPrac.card.practice === null, `practice=${noPrac.card.practice}`)
const noPracBtns = await cdp.evaluate(
  `return [...document.querySelectorAll('.ax-cd-actions button')].map((b) => b.textContent.trim())`
)
ok('卡片只剩「打开讲解」', noPracBtns.length === 1 && noPracBtns[0] === '打开讲解', noPracBtns.join(' / '))
await cdp.shot('data/qa/r160-0-no-practice.png')

/* --------------------------- 2) 有专属题：出练习按钮 --------------------------- */
const withPrac = await cdp.evaluate(selectByName('语义化地标与标题层级'))
ok('该节点有严格命中', withPrac.card.practice === 'fe.html.foundation.semantic-tags', `practice=${withPrac.card.practice}`)
const withPracBtns = await cdp.evaluate(
  `return [...document.querySelectorAll('.ax-cd-actions button')].map((b) => b.textContent.trim())`
)
ok(
  '卡片同时有「打开讲解」与「练这个考点」',
  withPracBtns.includes('打开讲解') && withPracBtns.includes('练这个考点'),
  withPracBtns.join(' / ')
)
await cdp.shot('data/qa/r160-0-with-practice.png')

/* ----------------------------- 3) 讲解一定打得开 ----------------------------- */
const docLen = await cdp.evaluate(`
  document.querySelector('.ax-cd-actions button')?.click()
  await new Promise((r) => setTimeout(r, 500))
  const panel = document.querySelector('.ax-doc-panel')
  return { open: !!panel, chars: panel ? panel.innerText.trim().length : 0 }
`)
ok('讲解面板打开', docLen.open)
ok('讲解面板有正文（>200 字）', docLen.chars > 200, `chars=${docLen.chars}`)
await cdp.shot('data/qa/r160-1-doc.png')
await cdp.evaluate(`document.querySelector('.ax-doc-wrap')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); return true`)
await sleep(300)

/* 抽查三个不同枝的节点，都必须有讲解内容 */
for (const name of ['闭包与内存', 'BFC 与格式化上下文', '事件委托']) {
  const r = await cdp.evaluate(selectByName(name))
  ok(`讲解有内容：${name}`, !r.missing && r.card.docChars > 200, `docChars=${r.card.docChars}`)
}

/* ------------------------------ 4) 回程还原视角 ------------------------------ */
const before = await cdp.evaluate(`
  const n = globalThis.__atlasNodes.find((x) => x.name === '语义化地标与标题层级')
  globalThis.__atlasSelect(n.id)
  const c = globalThis.__atlasCam
  return { nodeId: n.id, cam: { yaw: c.yaw, pitch: c.pitch, dist: c.dist, panX: c.panX, panY: c.panY } }
`)
// 先把视角挪开，确保返回时恢复的是「挪开后的」而不是默认值
await drag(300, 800, 90, 40, 'left')
await drag(600, 300, 70, 20, 'right')
// 右键甩出去之后还有惯性，画面会继续转一小段。
// 快照是在「点练习」那一刻取的，所以先等它停稳再测，否则比的是两个不同时刻。
await sleep(1400)
const moved = await cdp.evaluate(`
  const c = globalThis.__atlasCam
  return { yaw: c.yaw, pitch: c.pitch, dist: c.dist, panX: c.panX, panY: c.panY }
`)
ok(
  '拖动改动了相机（否则「恢复」无从验证）',
  Math.abs(moved.yaw - before.cam.yaw) > 0.01 || Math.abs(moved.panX - before.cam.panX) > 1,
  `yaw ${before.cam.yaw.toFixed(3)}→${moved.yaw.toFixed(3)} panX ${before.cam.panX.toFixed(1)}→${moved.panX.toFixed(1)}`
)

await cdp.clickText('练这个考点')
await sleep(2600)
const onPractice = await cdp.evaluate(`
  return {
    path: location.hash,
    back: !!document.querySelector('.back-atlas'),
    backText: document.querySelector('.back-atlas button')?.textContent.trim() || ''
  }
`)
ok('已进入练习页', onPractice.path.includes('/practice'), onPractice.path)
ok('练习页有「返回知识星海」', onPractice.back && onPractice.backText.includes('返回知识星海'), onPractice.backText)
// 快照此刻还在 sessionStorage 里（星海尚未回来消费它）——拿它当「应当被还原」的真值
const snap = await cdp.evaluate(`
  const raw = sessionStorage.getItem('atlas:view')
  return raw ? JSON.parse(raw) : null
`)
ok('跳转前留下了视图快照', !!snap && !!snap.cam, snap ? 'nodeId=' + snap.nodeId : 'null')
await cdp.shot('data/qa/r160-2-practice-back.png')

await cdp.clickText('返回知识星海')
await sleep(2800)
const after = await cdp.evaluate(`
  const c = globalThis.__atlasCam
  return {
    path: location.hash,
    sel: globalThis.__atlasSel(),
    cam: { yaw: c.yaw, pitch: c.pitch, dist: c.dist, panX: c.panX, panY: c.panY }
  }
`)
ok('已回到知识星海', after.path.includes('/atlas'), after.path)
ok('选中节点被还原', after.sel === before.nodeId, `${before.nodeId} → ${after.sel}`)
const near = (a, b, tol) => Math.abs(a - b) <= tol
ok(
  '相机被还原（与快照逐项一致）',
  near(after.cam.yaw, snap.cam.yaw, 0.02) &&
    near(after.cam.pitch, snap.cam.pitch, 0.02) &&
    near(after.cam.dist, snap.cam.dist, 20) &&
    near(after.cam.panX, snap.cam.panX, 6) &&
    near(after.cam.panY, snap.cam.panY, 6),
  `yaw ${snap.cam.yaw.toFixed(3)}→${after.cam.yaw.toFixed(3)} dist ${snap.cam.dist.toFixed(0)}→${after.cam.dist.toFixed(0)} panX ${snap.cam.panX.toFixed(1)}→${after.cam.panX.toFixed(1)}`
)
await cdp.shot('data/qa/r160-3-restored.png')

/* ------------------------------- 5) 左右键对调 ------------------------------- */
const camA = await cdp.evaluate(`const c = globalThis.__atlasCam; return { yaw: c.yaw, pitch: c.pitch, panX: c.panX, panY: c.panY }`)
await drag(360, 760, 110, 0, 'left')
const camB = await cdp.evaluate(`const c = globalThis.__atlasCam; return { yaw: c.yaw, pitch: c.pitch, panX: c.panX, panY: c.panY }`)
ok('左键拖 = 平移', Math.abs(camB.panX - camA.panX) > 3, `panX ${camA.panX.toFixed(1)}→${camB.panX.toFixed(1)}`)
ok('左键拖不改旋转', Math.abs(camB.yaw - camA.yaw) < 0.001, `yaw ${camA.yaw.toFixed(4)}→${camB.yaw.toFixed(4)}`)

// 水平拖动测 yaw：pitch 有 ±1.552 的硬限制，连续几次向下拖会顶到极限，测不出变化
await drag(700, 320, 110, 0, 'right')
const camC = await cdp.evaluate(`const c = globalThis.__atlasCam; return { yaw: c.yaw, pitch: c.pitch, panX: c.panX }`)
ok('右键拖 = 旋转', Math.abs(camC.yaw - camB.yaw) > 0.01, `yaw ${camB.yaw.toFixed(3)}→${camC.yaw.toFixed(3)}`)
// 右键按下会把轴心换成手底下那颗星，换心时 setPivot 会补偿 pan 让轴心在屏幕上不动，
// 所以 panX 允许跟着动一点；要保证的是「主轴效果是旋转」而不是整块画面被拖走。
ok(
  '右键拖以旋转为主（平移变化仅是换轴心的补偿）',
  Math.abs(camC.panX - camB.panX) < Math.abs(90) * 1.2,
  `panX ${camB.panX.toFixed(1)}→${camC.panX.toFixed(1)}`
)

console.log(fail.length ? `\n${fail.length} 项未通过：${fail.join(' / ')}` : '\n全部通过')
await cdp.close()
process.exit(fail.length ? 1 : 0)