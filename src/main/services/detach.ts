import { BrowserWindow, screen } from 'electron'
import { join } from 'node:path'

/**
 * 「整体脱离窗口」：把写字台整个搬进一个真窗口。
 *
 * 为什么必须是新 BrowserWindow，而不是窗口内的浮层：
 * 页面里的 position:fixed 永远跑不出应用窗口的客户区——顶多在窗口里铺满，
 * 拖到第二个显示器、压住浏览器、贴边四分之一屏这些真窗口才有的用法全都做不到。
 * 用户要的是「三个模块整体脱出去、能全屏」，那就得给一个 OS 级窗口，
 * 由系统负责拖动/改宽高/最大化/全屏，而不是我们自己拿 DOM 模拟。
 *
 * 独立窗口与主窗口共用同一个渲染入口，靠 hash 带上 ?detach=1 标识——
 * 渲染层据此收起侧栏与顶栏，只留工作台本身。
 */

export interface DetachOpts { fullscreen?: boolean; width?: number; height?: number }
export interface DetachState { open: boolean; fullscreen: boolean; maximized: boolean }

let det: BrowserWindow | null = null
// 发起弹出的那个窗口：独立窗关掉时要通知它把占位卡片收回去
let owner: Electron.WebContents | null = null

const PRELOAD = () => join(__dirname, '../preload/index.js')
const INDEX = () => join(__dirname, '../renderer/index.html')

function devUrl(): string | undefined {
  const u = process.env['ELECTRON_RENDERER_URL']
  return u ? u.replace(/\/+$/, '') : undefined
}

/** hash 路由：'#/handwrite/xxx?detach=1' 或 '/handwrite/xxx?detach=1' 都收 */
function normHash(hash: string): string {
  const raw = String(hash || '').trim()
  if (!raw) return '#/handwrite'
  const body = raw.replace(/^#/, '')
  return '#' + (body.startsWith('/') ? body : '/' + body)
}

function load(win: BrowserWindow, hash: string): void {
  const h = normHash(hash)
  const dev = devUrl()
  // dev 下是 http 地址 + '#...'；打包后走 loadFile 的 hash 选项（自己带 # 会被编码成字面量）
  if (dev) void win.loadURL(`${dev}/${h}`)
  else void win.loadFile(INDEX(), { hash: h.slice(1) })
}

export function isOpen(): boolean {
  return !!det && !det.isDestroyed()
}

export function state(): DetachState {
  if (!isOpen()) return { open: false, fullscreen: false, maximized: false }
  return { open: true, fullscreen: det!.isFullScreen(), maximized: det!.isMaximized() }
}

/** 所有窗口一起刷新状态：主窗口靠它知道「已经弹出去了」，独立窗口靠它刷新全屏按钮 */
function broadcast(): void {
  const payload = state()
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed()) continue
    try { w.webContents.send('win:state', payload) } catch { /* 正在销毁 */ }
  }
}

function notifyOwner(): void {
  if (!owner || owner.isDestroyed()) return
  try { owner.send('win:detach-closed', state()) } catch { /* 主窗已关 */ }
}

export function openDetached(hash: string, opts: DetachOpts = {}, sender?: Electron.WebContents): DetachState & { ok: boolean; message?: string } {
  if (sender && !sender.isDestroyed()) owner = sender

  // 已经开着：当成「换一道题」重新载入，别开第二个窗口——两个窗口跑同一份草稿会互相覆盖
  if (isOpen()) {
    load(det!, hash)
    if (det!.isMinimized()) det!.restore()
    det!.show()
    det!.focus()
    if (opts.fullscreen) det!.setFullScreen(true)
    broadcast()
    return { ok: true, ...state() }
  }

  const area = screen.getPrimaryDisplay().workArea
  const width = Math.min(Math.max(Math.round(opts.width ?? 1360), 720), area.width)
  const height = Math.min(Math.max(Math.round(opts.height ?? 880), 520), area.height)

  det = new BrowserWindow({
    width,
    height,
    x: area.x + Math.round((area.width - width) / 2),
    y: area.y + Math.round(Math.max(0, (area.height - height) / 3)),
    minWidth: 640,
    minHeight: 420,
    title: '写字台 · 独立窗口',
    backgroundColor: '#eef1f6',
    show: false,
    // 隐藏着也要先绘制：别处的截图/录屏工具抓到这扇窗时不至于一片黑
    paintWhenInitiallyHidden: true,
    autoHideMenuBar: true,
    // 不设 frame:false。拖窗口、四边改宽高、双击最大化、贴边分屏全靠系统标题栏，
    // 自绘标题栏要把这套全手写一遍，还容易出现「拖不动/改不了宽高」的怪状态。
    webPreferences: {
      preload: PRELOAD(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false
    }
  })
  det.webContents.setBackgroundThrottling(false)

  det.once('ready-to-show', () => {
    if (!det || det.isDestroyed()) return
    det.show()
    // 默认铺满工作区（不动任务栏）：用户要的是「脱出来看大的」，不是仍然一扇小窗
    det.maximize()
    if (opts.fullscreen) det.setFullScreen(true)
    det.focus()
    broadcast()
  })
  det.on('enter-full-screen', () => broadcast())
  det.on('leave-full-screen', () => broadcast())
  det.on('maximize', () => broadcast())
  det.on('unmaximize', () => broadcast())
  det.on('closed', () => {
    det = null
    broadcast()
    notifyOwner()
  })

  load(det, hash)
  return { ok: true, ...state() }
}

export function closeDetached(): { ok: boolean } {
  if (isOpen()) det!.close()
  return { ok: true }
}

export function toggleFullscreen(target?: Electron.WebContents): DetachState {
  const w = (target && BrowserWindow.fromWebContents(target)) || det
  if (w && !w.isDestroyed()) w.setFullScreen(!w.isFullScreen())
  broadcast()
  return state()
}

/** 主窗口自己退出时把独立窗一并收掉，别留一扇孤儿窗口把 app 吊在后台 */
export function closeAll(): void {
  if (isOpen()) det!.destroy()
  det = null
}