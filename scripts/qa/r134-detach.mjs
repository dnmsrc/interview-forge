// r134-detach.mjs —— 「整体脱离窗口」验证
//   1) 主窗点「独立窗口」→ 主进程新开一扇 BrowserWindow，主窗退成一张占位卡片
//   2) 独立窗里没有侧栏/顶栏（?detach=1），三块写字台都在
//   3) 独立窗能全屏（真 OS 全屏，不是页面内的 fixed 铺满）
//   4) 关掉独立窗 → 主窗自动收回工作台
import { Cdp, sleep } from './cdp.mjs'

const PORT = process.env.QA_PORT || '9222'
const OUT = 'data/qa'

/** 按 URL 特征attach 指定 page target（主窗与独立窗同时在列表里，必须挑对） */
async function attachPage(match, timeout = 25000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
    const t = list.find((x) => x.type === 'page' && match(x.url))
    if (t?.webSocketDebuggerUrl) {
      const ws = new WebSocket(t.webSocketDebuggerUrl)
      const cdp = await new Promise((res, rej) => {
        const timer = setTimeout(() => rej(new Error('ws 握手超时')), 8000)
        ws.onopen = () => { clearTimeout(timer); res(new Cdp(ws)) }
        ws.onerror = () => { clearTimeout(timer); rej(new Error('ws error')) }
      })
      await cdp.init()
      return cdp
    }
    await sleep(500)
  }
  throw new Error('等不到目标 page target')
}

const main = await Cdp.connect()
await main.metrics(1440, 900)
await main.nav('/handwrite/fe-deep-clone')
await sleep(2800)

const api = await main.evaluate('return !!(window.forge && window.forge.win)')
console.log('[1] window.forge.win 可用:', api)
if (!api) throw new Error('主进程没注册 win 通道（out/main 不是最新构建？）')

await main.clickText('独立窗口')
await sleep(2600)
const m1 = await main.evaluate(`
  return {
    placeholder: !!document.querySelector('.popout'),
    hint: document.querySelector('.popout b')?.textContent?.trim() ?? '',
    btn: document.querySelector('[data-qa="detach-open"]')?.textContent?.trim() ?? '',
    work: !!document.querySelector('.wbody'),
    codeLen: document.querySelector('.pane.ed textarea')?.value?.length ?? -1,
  }
`)
console.log('[2] 主窗:', JSON.stringify(m1))
await main.shot(`${OUT}/r134-1-main-placeholder.png`)

const det = await attachPage((u) => /detach=1/.test(u))
await det.metrics(1440, 900)
await sleep(1800)
const d1 = await det.evaluate(`
  const st = await window.forge.win.detachState()
  return {
    hash: location.hash,
    side: !!document.querySelector('.side'),
    topbar: !!document.querySelector('.topbar'),
    work: !!document.querySelector('.work'),
    panes: document.querySelectorAll('.pane').length,
    view: innerWidth + 'x' + innerHeight,
    state: st,
  }
`)
console.log('[3] 独立窗:', JSON.stringify(d1))
await det.shot(`${OUT}/r134-2-detached.png`)

// 全屏：走主进程 setFullScreen（页面内的 fixed 铺满不算「全屏」）
await det.clickText('全屏')
await sleep(1500)
const d2 = await det.evaluate(`
  const st = await window.forge.win.detachState()
  return { state: st, view: innerWidth + 'x' + innerHeight, label: document.querySelector('[data-qa="detach-full"]')?.textContent?.trim() ?? '' }
`)
console.log('[4] 全屏后:', JSON.stringify(d2))
await det.shot(`${OUT}/r134-3-fullscreen.png`)

// 改宽高：窗口缩到 900x620，看三块布局是否塌得合理
await det.metrics(900, 620)
await sleep(900)
const d3 = await det.evaluate(`
  return {
    view: innerWidth + 'x' + innerHeight,
    edW: Math.round(document.querySelector('.pane.ed')?.getBoundingClientRect().width ?? 0),
    coachW: Math.round(document.querySelector('.pane.coach')?.getBoundingClientRect().width ?? 0),
    overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  }
`)
console.log('[5] 900x620:', JSON.stringify(d3))
await det.shot(`${OUT}/r134-4-narrow.png`)

// 宽而矮（拉成横条）：编辑器不该被压掉，Bot 头部与消息也不该互相盖住
await det.metrics(1440, 620)
await sleep(900)
const d4 = await det.evaluate(`
  const head = document.querySelector('.coach-head')?.getBoundingClientRect()
  const first = document.querySelector('.coach-msgs .msg, .coach .msg')?.getBoundingClientRect()
  return {
    view: innerWidth + 'x' + innerHeight,
    edH: Math.round(document.querySelector('.pane.ed')?.getBoundingClientRect().height ?? 0),
    coachH: Math.round(document.querySelector('.coach')?.getBoundingClientRect().height ?? 0),
    overlap: head && first ? Math.round(head.bottom - first.top) : null,
  }
`)
console.log('[5b] 1440x620:', JSON.stringify(d4))
await det.shot(`${OUT}/r134-5-wide-low.png`)

// 收回主窗口
try { await det.clickText('收回主窗口') } catch (e) { console.log('收回点击失败:', e.message) }
await sleep(1600)
const m2 = await main.evaluate(`
  return {
    placeholder: !!document.querySelector('.popout'),
    work: !!document.querySelector('.wbody'),
    btn: document.querySelector('[data-qa="detach-open"]')?.textContent?.trim() ?? '',
    codeLen: document.querySelector('.pane.ed textarea')?.value?.length ?? -1,
    st: await window.forge.win.detachState(),
  }
`)
console.log('[6] 收回后主窗:', JSON.stringify(m2))
await main.shot(`${OUT}/r134-5-restored.png`)

console.log('[7] 主窗 console 错误:', JSON.stringify(main.consoleErrors.slice(0, 6)))
await det.close().catch(() => {})
await main.close()
console.log('OK')