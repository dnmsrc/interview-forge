// R52：项目闯关重构（世界地图 + 关卡情报页）走查
import { join } from 'node:path'
import { Cdp, sleep } from './cdp.mjs'

const root = join(import.meta.dirname, '..', '..')
const cdp = await Cdp.connect(20)
await cdp.metrics(1460, 920)

async function goto(hash, sel, ms = 1500) {
  for (let i = 0; i < 4; i++) {
    await cdp.nav(hash)
    await sleep(ms)
    const ok = await cdp.evaluate(`return !!document.querySelector(${JSON.stringify(sel)})`)
    if (ok) return true
  }
  throw new Error(`导航失败 ${hash} → 找不到 ${sel}`)
}

async function settle() {
  await cdp.evaluate("document.querySelectorAll('.view-rise').forEach(e => { e.style.animation = 'none'; e.style.opacity = '1' }); return 1")
  await sleep(150)
}

async function pickTab(label) {
  await cdp.evaluate(`
    const t = [...document.querySelectorAll('.tab')].find(b => b.textContent.includes(${JSON.stringify(label)}));
    t && t.click(); return !!t;
  `)
  await sleep(500)
}

await goto('/projects/mini-vue-reactivity', '.world')
await settle()
await cdp.shot(join(root, 'data', 'qa', 'r52-board.png'))

await goto('/projects/mini-vue-reactivity/lv2/guide', '.guide-page')
await pickTab('敌情')
await settle()
await cdp.shot(join(root, 'data', 'qa', 'r52-guide-enemy.png'))
await pickTab('前置准备')
await settle()
await cdp.shot(join(root, 'data', 'qa', 'r52-guide-prep.png'))
await pickTab('打法攻略')
await settle()
await cdp.shot(join(root, 'data', 'qa', 'r52-guide-play.png'))
await pickTab('交付契约')
await settle()
await cdp.shot(join(root, 'data', 'qa', 'r52-guide-api.png'))

// 工作台：返回条应固定在左栏顶部
await goto('/projects/mini-vue-reactivity/lv2', '.level-page')
await sleep(900)
await settle()
await cdp.shot(join(root, 'data', 'qa', 'r52-workbench.png'))
const sticky = await cdp.evaluate(`
  const pane = document.querySelector('.task-pane');
  const back = document.querySelector('.back-link');
  if (!pane || !back) return { found: false };
  const before = Math.round(back.getBoundingClientRect().top);
  pane.scrollTop = 1400;
  await new Promise(r => setTimeout(r, 400));
  const b = back.getBoundingClientRect(), p = pane.getBoundingClientRect();
  return { found: true, scrollable: pane.scrollHeight > pane.clientHeight,
    scrollTop: Math.round(pane.scrollTop), beforeTop: before,
    backTop: Math.round(b.top), paneTop: Math.round(p.top) };
`)
console.log('返回条（920 高）：', JSON.stringify(sticky))

// 矮窗：地图与情报页都不应出页面滚动条
await cdp.metrics(1460, 620)
await goto('/projects/mini-vue-reactivity', '.world')
await sleep(500)
await settle()
await cdp.shot(join(root, 'data', 'qa', 'r52-board-short.png'))
const ov1 = await cdp.evaluate('return { dh: document.documentElement.scrollHeight, wh: innerHeight }')
await goto('/projects/mini-vue-reactivity/lv4/guide', '.guide-page')
await sleep(500)
await settle()
await cdp.shot(join(root, 'data', 'qa', 'r52-guide-short.png'))
const ov2 = await cdp.evaluate('return { dh: document.documentElement.scrollHeight, wh: innerHeight }')
console.log('矮窗溢出（地图/情报）：', JSON.stringify(ov1), JSON.stringify(ov2))

// 工作台 sticky（矮窗，左栏一定能滚）
await goto('/projects/mini-vue-reactivity/lv2', '.level-page')
await sleep(900)
const sticky2 = await cdp.evaluate(`
  const pane = document.querySelector('.task-pane');
  const back = document.querySelector('.back-link');
  if (!pane || !back) return { found: false };
  pane.scrollTop = 600;
  await new Promise(r => setTimeout(r, 400));
  const b = back.getBoundingClientRect(), p = pane.getBoundingClientRect();
  return { found: true, scrollable: pane.scrollHeight > pane.clientHeight,
    scrollTop: Math.round(pane.scrollTop), backTop: Math.round(b.top), paneTop: Math.round(p.top) };
`)
console.log('返回条（620 高）：', JSON.stringify(sticky2))
await settle()
await cdp.shot(join(root, 'data', 'qa', 'r52-workbench-scrolled.png'))

// 深色主题
await cdp.clearMetrics()
await cdp.metrics(1460, 920)
await cdp.evaluate("document.documentElement.dataset.theme = 'dark'; return 1")
await sleep(600)
await goto('/projects/mini-vue-reactivity', '.world')
await settle()
await cdp.shot(join(root, 'data', 'qa', 'r52-board-dark.png'))
await goto('/projects/mini-vue-reactivity/lv2/guide', '.guide-page')
await pickTab('敌情')
await settle()
await cdp.shot(join(root, 'data', 'qa', 'r52-guide-dark.png'))
await cdp.evaluate("document.documentElement.dataset.theme = 'light'; return 1")

const overflow = await cdp.evaluate(`
  return { docH: document.documentElement.scrollHeight, winH: innerHeight,
           docW: document.documentElement.scrollWidth, winW: innerWidth }
`)
console.log('溢出检查：', JSON.stringify(overflow))

await cdp.clearMetrics()
await cdp.close()
console.log('截图完成')