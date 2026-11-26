/**
 * 右键平移方向：用合成 PointerEvent 直接打到 canvas 上。
 * 为什么不注入真实鼠标事件：实例是 --hidden 起的，后台窗口的注入事件会被静默丢弃
 * （drag 始终 false），而把窗口提到前台又会抢用户焦点。
 */
import { Cdp, sleep } from './cdp.mjs'
const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
await cdp.nav('/atlas')
await sleep(2400)

const r = await cdp.evaluate(`
  const c = document.querySelector('.ax-stage canvas')
  const b = c.getBoundingClientRect()
  const sx = b.left + b.width * 0.42
  const sy = b.top + b.height * 0.62
  const mk = (type, x, y, button, buttons) => new PointerEvent(type, {
    bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse',
    clientX: x, clientY: y, button, buttons
  })
  const p0 = { ...globalThis.__atlasGoal }
  c.dispatchEvent(mk('pointerdown', sx, sy, 2, 2))
  const pressed = globalThis.__atlasDrag()
  for (let i = 1; i <= 6; i++) {
    c.dispatchEvent(mk('pointermove', sx + i * 25, sy, 2, 2))
  }
  const after = globalThis.__atlasGoal
  const dPanX = after.panX - p0.panX
  const cam = globalThis.__atlasCam
  const f = 1466 / cam.dist
  const onScreen = dPanX * f
  c.dispatchEvent(mk('pointerup', sx + 150, sy, 2, 0))

  // 左键轨道：同样验证方向（往右拖，画面应该绕到「从右往左看」）
  const y0 = after.yaw
  c.dispatchEvent(mk('pointerdown', sx, sy, 0, 1))
  for (let i = 1; i <= 6; i++) c.dispatchEvent(mk('pointermove', sx + i * 25, sy, 0, 1))
  const dYaw = globalThis.__atlasGoal.yaw - y0
  c.dispatchEvent(mk('pointerup', sx + 150, sy, 0, 0))

  return { pressed, dPanX: +dPanX.toFixed(2), onScreen: +onScreen.toFixed(1), dYaw: +dYaw.toFixed(4) }
`)
console.log('右键平移：drag 是否建立 =', r.pressed)
console.log(`向右拖 150px → panX 变化 ${r.dPanX}，屏幕位移约 ${r.onScreen}px（正数 = 画面跟着手往右）`)
console.log('左键轨道：向右拖 150px → yaw 变化', r.dYaw)
await cdp.close()
