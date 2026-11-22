import { Cdp, sleep } from './cdp.mjs'

// R120：手写工作台「换模型」下拉必须能看见设置里新增的端点。
// 回归点：KeepAlive 复用实例时 onActivated 曾不重拉端点列表——去设置加端点切回来，下拉还是旧快照。
const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)

// 0. 先清掉上次跑残留的 qa-baidu，保证「切换前」下拉是干净的
await cdp.evaluate(`
  const s = await window.forge.settings.all()
  await window.forge.settings.set('endpoints', (s.endpoints ?? []).filter(e => e.id !== 'qa-baidu'))
  return true
`)

// 1. 拿第一道手写题 id，直接进工作台
await cdp.nav('/handwrite')
await sleep(2000)
const firstId = await cdp.evaluate(`
  const cards = await window.forge.handwrite.list()
  return Array.isArray(cards) && cards.length ? String(cards[0].id) : ''
`)
console.log('第一题 id:', firstId)
if (!firstId) {
  await cdp.shot('data/qa/r120-no-card.png')
  console.log('FAIL: handwrite.list 没返回题目')
  process.exit(1)
}
await cdp.nav(`/handwrite/${firstId}`)
await sleep(1800)

// 2. 打开「换模型」下拉（真实鼠标点击；JS click 会被 popselect 的 outside-click 逻辑吞掉）
const openDropdown = async () => {
  await cdp.clickText('换模型')
  await sleep(600)
  // naive-ui popselect 面板挂在 body 下；选项 class 各版本有差异，直接按文本扫面板
  return cdp.evaluate(`
    const panel = document.querySelector('.n-popselect-menu, .v-binder-follower-container')
    const root = panel ?? document.body
    return (root.innerText || '').split('\\n').map(s => s.trim()).filter(Boolean)
  `)
}
const optsBefore = await openDropdown()
console.log('切换前下拉:', JSON.stringify(optsBefore))
await cdp.shot('data/qa/r120-before.png')
await cdp.mouse(10, 10)
await sleep(300)

// 3. 通过设置 IPC 现场加一个端点（等价于用户在设置页新增并保存）；先清掉上次跑的残留，保证 before 干净
const added = await cdp.evaluate(`
  const s = await window.forge.settings.all()
  const list = (s.endpoints ?? []).filter(e => e.id !== 'qa-baidu')
  list.push({ id: 'qa-baidu', label: '百度智能云', baseUrl: 'https://qianfan.baidubce.com/v2', apiKey: 'qa-key', model: 'ernie-4.5', role: 'fast', enabled: true })
  await window.forge.settings.set('endpoints', list)
  return list.length
`)
console.log('加端点后总数:', added)

// 4. 模拟「从设置页切回」：离开再回来，触发 onActivated
await cdp.nav('/')
await sleep(800)
await cdp.nav(`/handwrite/${firstId}`)
await sleep(1500)

const optsAfter = await openDropdown()
console.log('切换后下拉:', JSON.stringify(optsAfter))
await cdp.shot('data/qa/r120-after.png')

const ok = Array.isArray(optsAfter) && optsAfter.some(t => t.includes('百度智能云'))
console.log(ok ? 'PASS: 新端点出现在下拉里' : 'FAIL: 下拉里没有新端点')
await cdp.close()
process.exit(ok ? 0 : 1)
