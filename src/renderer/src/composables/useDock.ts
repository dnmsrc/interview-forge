import { onBeforeUnmount, provide, reactive, ref, type InjectionKey, type Ref } from 'vue'

/**
 * 工作台三块（编辑器 / 运行响应 / Bot）的「独立展示」。
 *
 * 为什么不是新开 BrowserWindow：那要 main 进程 + 独立路由 + 再把组件搬过去，
 * 而用户要的是「把这一块拿大看」——拖动、四边改宽高、铺满、全屏。
 * 所以做法是让 pane 自己 position:fixed 飞出版面，DOM 不搬家：
 * CodeEditor 的光标/滚动、对话的输入草稿、运行结果全都原样留着。
 */
export type DockKey = 'ed' | 'resp' | 'coach'
export type ResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

export interface DockRect { x: number; y: number; w: number; h: number }
export interface DockState {
  /** 离开版面后的几何。收回时保留，下次打开回到原处 */
  rect: DockRect
  max: boolean
  z: number
  open: boolean
}

export interface DockHeadEvents {
  pointerdown: (e: PointerEvent) => void
  dblclick: (e: MouseEvent) => void
}

export interface DockApi {
  state: Record<DockKey, DockState | null>
  full: Ref<DockKey | null>
  open(k: DockKey): void
  close(k: DockKey): void
  /** 置顶：浮窗叠在一起时，点哪块哪块上来（像真实窗口） */
  raise(k: DockKey): void
  toggleMax(k: DockKey): void
  toggleFull(k: DockKey): void
  /** 浮层时的内联几何；在版面里时返回 undefined（让 grid 自己决定） */
  paneStyle(k: DockKey): Record<string, string> | undefined
  headEvents(k: DockKey): DockHeadEvents
  beginResize(k: DockKey, edge: ResizeEdge, e: PointerEvent): void
}

export const DOCK_KEY: InjectionKey<DockApi> = Symbol('handwrite-dock')

const KEYS: DockKey[] = ['ed', 'resp', 'coach']
const MIN_W = 360
const MIN_H = 240
/** 铺满时留一点缝：像一扇窗，不是贴满屏幕的墙 */
const PAD = 8

/** 这些元素上的按下是它自己的操作，不能当成「拖窗口」 */
const INTERACTIVE = 'button, a, input, textarea, select, label, summary, [role="button"], [contenteditable="true"], .seg, .n-popselect, .n-base-selection'

function isInteractive(t: EventTarget | null): boolean {
  const el = t as Element | null
  return !!el?.closest?.(INTERACTIVE)
}

export function useDock(els: Record<DockKey, Ref<HTMLElement | null>>): DockApi {
  const state = reactive<Record<DockKey, DockState | null>>({ ed: null, resp: null, coach: null })
  const full = ref<DockKey | null>(null)
  let zTop = 300

  let drag: { k: DockKey; sx: number; sy: number; rect: DockRect; edge: ResizeEdge | null } | null = null

  const vw = (): number => window.innerWidth
  const vh = (): number => window.innerHeight

  function raise(k: DockKey): void {
    const st = state[k]
    if (st) st.z = ++zTop
  }

  function clampRect(r: DockRect): DockRect {
    const w = Math.min(Math.max(r.w, MIN_W), Math.max(MIN_W, vw() - PAD * 2))
    const h = Math.min(Math.max(r.h, MIN_H), Math.max(MIN_H, vh() - PAD * 2))
    return {
      x: Math.min(Math.max(r.x, 0), Math.max(0, vw() - Math.min(w, 160))),
      y: Math.min(Math.max(r.y, 0), Math.max(0, vh() - 44)),
      w,
      h,
    }
  }

  /** 从 pane 现在的真实位置出发：点「独立展示」时它不该跳一下 */
  function measure(k: DockKey): DockRect {
    const r = els[k].value?.getBoundingClientRect()
    return clampRect({
      x: r?.left ?? 24,
      y: r?.top ?? 64,
      w: r?.width ?? 560,
      h: r?.height ?? 460,
    })
  }

  function open(k: DockKey): void {
    // 总是从现在的位置量：他在版面上看到它在哪，点「独立展示」就该从哪儿飞起来。
    // （之前留了上次的位置，结果收回再打开会莫名其妙跳到别处）
    state[k] = { rect: measure(k), max: false, z: 0, open: true }
    raise(k)
  }

  function close(k: DockKey): void {
    const st = state[k]
    if (st) {
      st.open = false
      st.max = false
    }
    if (full.value === k) void document.exitFullscreen().catch(() => {})
  }

  function toggleMax(k: DockKey): void {
    const st = state[k]
    if (!st || !st.open) return
    st.max = !st.max
    raise(k)
  }

  function toggleFull(k: DockKey): void {
    const el = els[k].value
    if (!el) return
    if (document.fullscreenElement === el) {
      void document.exitFullscreen().catch(() => {})
      return
    }
    void el.requestFullscreen().catch(() => {})
  }

  function paneStyle(k: DockKey): Record<string, string> | undefined {
    const st = state[k]
    if (!st || !st.open) return undefined
    const base = { zIndex: String(st.z) }
    // 全屏由 :fullscreen 的样式接管，这里照常给（那层 !important 会盖掉内联）
    if (st.max) {
      return { ...base, left: `${PAD}px`, top: `${PAD}px`, width: `calc(100vw - ${PAD * 2}px)`, height: `calc(100vh - ${PAD * 2}px)` }
    }
    return { ...base, left: `${st.rect.x}px`, top: `${st.rect.y}px`, width: `${st.rect.w}px`, height: `${st.rect.h}px` }
  }

  /* ---------------- 拖动 / 缩放 ---------------- */

  function listen(on: boolean): void {
    if (on) {
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onUp)
    } else {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }

  function onMove(e: PointerEvent): void {
    if (!drag) return
    const st = state[drag.k]
    if (!st) return
    const dx = e.clientX - drag.sx
    const dy = e.clientY - drag.sy
    const r = drag.rect

    if (!drag.edge) {
      // 拖到哪都行，但至少留 120px 在屏幕里，免得窗口找不回来
      st.rect.x = Math.min(Math.max(r.x + dx, -st.rect.w + 160), vw() - 120)
      st.rect.y = Math.min(Math.max(r.y + dy, 0), vh() - 44)
      return
    }
    const right = r.x + r.w
    const bottom = r.y + r.h
    let { x, y, w, h } = r
    if (drag.edge.includes('e')) w = Math.min(Math.max(MIN_W, r.w + dx), vw() - x - PAD)
    if (drag.edge.includes('s')) h = Math.min(Math.max(MIN_H, r.h + dy), vh() - y - PAD)
    if (drag.edge.includes('w')) {
      x = Math.max(0, Math.min(r.x + dx, right - MIN_W))
      w = right - x
    }
    if (drag.edge.includes('n')) {
      y = Math.max(0, Math.min(r.y + dy, bottom - MIN_H))
      h = bottom - y
    }
    st.rect.x = x
    st.rect.y = y
    st.rect.w = w
    st.rect.h = h
  }

  function onUp(): void {
    if (!drag) return
    drag = null
    listen(false)
    document.documentElement.classList.remove('dock-busy')
  }

  function beginDrag(k: DockKey, e: PointerEvent): void {
    if (isInteractive(e.target)) return
    const st = state[k]
    if (!st || !st.open || st.max || document.fullscreenElement) return
    if (e.button !== 0) return
    e.preventDefault()
    raise(k)
    drag = { k, sx: e.clientX, sy: e.clientY, rect: { ...st.rect }, edge: null }
    document.documentElement.classList.add('dock-busy')
    listen(true)
  }

  function beginResize(k: DockKey, edge: ResizeEdge, e: PointerEvent): void {
    const st = state[k]
    if (!st || !st.open || st.max || document.fullscreenElement) return
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    raise(k)
    drag = { k, sx: e.clientX, sy: e.clientY, rect: { ...st.rect }, edge }
    document.documentElement.classList.add('dock-busy')
    listen(true)
  }

  function headEvents(k: DockKey): DockHeadEvents {
    return {
      // v-on 对象语法的键就是事件名：写成 onPointerdown 会去监听一个
      // 叫 "onPointerdown" 的事件，永远不触发（踩过：拖动完全没反应）
      pointerdown: (e) => beginDrag(k, e),
      // 双击标题栏 = 铺满 / 还原（抓住窗口边框双击的老习惯）
      dblclick: (e) => { if (!isInteractive(e.target)) toggleMax(k) },
    }
  }

  /* ---------------- 环境变化 ---------------- */

  function onWindowResize(): void {
    for (const k of KEYS) {
      const st = state[k]
      if (st?.open && !st.max) st.rect = clampRect(st.rect)
    }
  }

  function syncFull(): void {
    const el = document.fullscreenElement
    full.value = el ? KEYS.find((k) => els[k].value === el) ?? null : null
  }

  function onKey(e: KeyboardEvent): void {
    if (e.key !== 'Escape' || document.fullscreenElement) return
    const open = KEYS.filter((k) => state[k]?.open)
    if (!open.length) return
    // 只收最上面那层，一次一个
    open.sort((a, b) => (state[b]?.z ?? 0) - (state[a]?.z ?? 0))
    close(open[0])
  }

  window.addEventListener('resize', onWindowResize)
  document.addEventListener('fullscreenchange', syncFull)
  window.addEventListener('keydown', onKey)
  onBeforeUnmount(() => {
    listen(false)
    window.removeEventListener('resize', onWindowResize)
    document.removeEventListener('fullscreenchange', syncFull)
    window.removeEventListener('keydown', onKey)
    document.documentElement.classList.remove('dock-busy')
  })

  const api: DockApi = {
    state, full, open, close, raise, toggleMax, toggleFull, paneStyle, headEvents, beginResize,
  }
  provide(DOCK_KEY, api)
  return api
}