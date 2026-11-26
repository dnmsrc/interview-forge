/**
 * r155b：遗忘显形 / 流光可见度 的针对性截图
 * 重点看两件事：
 *   - 过期考点（练过但未点亮）是否在画面上有暖橙脉动，而不是只剩「已点亮 3 个」
 *   - 浅底上的电信号流光是否还看得见
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
const prefs = await cdp.evaluate(`
  const out = {}
  for (const k of ['atlas.mode.v1', 'atlas.solo.v1', 'forge.ui.theme']) out[k] = localStorage.getItem(k)
  return out
`)

await cdp.nav('/atlas')
await sleep(2800)

// 确保亮色主题（用户默认）+ 非专注，进入学习模式
await cdp.evaluate(`globalThis.__atlasSetSolo(false); return true`)
await cdp.evaluate(`
  const btn = [...document.querySelectorAll('.ax-seg button')].find((b) => b.textContent.trim() === '学习')
  btn && btn.click()
  return true
`)
await sleep(900)

const due = await cdp.evaluate(`
  const d = globalThis.__atlasDue()
  return { count: d.length, top: d.slice(0, 5).map((x) => ({ name: x.name, bucket: x.mem.bucket, r: +x.mem.retention.toFixed(2) })) }
`)
console.log('待复习：', JSON.stringify(due))

await cdp.shot('data/qa/r155b-learn-all.png')

// 定位最该复习的那个，近距离看暖橙环 + 明暗
if (due.count) {
  await cdp.evaluate(`
    const d = globalThis.__atlasDue()
    globalThis.__atlasFocus(d[0].id)
    return true
  `)
  // focusNode 之后镜头有阻尼，等它稳下来
  await sleep(1800)
  await cdp.shot('data/qa/r155b-forgot.png')

  // 同一个点隔 1.2s 再截一张：两张对比能看出「明暗交替」而不是静态
  await sleep(1200)
  await cdp.shot('data/qa/r155b-forgot2.png')
}

// 专注模式
await cdp.evaluate(`globalThis.__atlasSetSolo(true); return true`)
await sleep(800)
await cdp.shot('data/qa/r155b-solo.png')

// 暗色下同一处，确认暖橙在深底不刺眼
await cdp.evaluate(`localStorage.setItem('forge.ui.theme', 'dark'); return true`)
await cdp.cmd('Page.reload', { ignoreCache: false })
await sleep(4200)
await cdp.nav('/atlas')
await sleep(2600)
await cdp.evaluate(`
  const btn = [...document.querySelectorAll('.ax-seg button')].find((b) => b.textContent.trim() === '学习')
  btn && btn.click()
  return true
`)
await sleep(700)
await cdp.evaluate(`
  const d = globalThis.__atlasDue()
  if (d[0]) globalThis.__atlasFocus(d[0].id)
  return true
`)
await sleep(1800)
await cdp.shot('data/qa/r155b-forgot-dark.png')

// 还原偏好
await cdp.evaluate(`
  localStorage.setItem('forge.ui.theme', ${JSON.stringify(prefs['forge.ui.theme'] || 'light')})
  const m = ${JSON.stringify(prefs['atlas.mode.v1'])}
  const s = ${JSON.stringify(prefs['atlas.solo.v1'])}
  if (m === null) localStorage.removeItem('atlas.mode.v1'); else localStorage.setItem('atlas.mode.v1', m)
  if (s === null) localStorage.removeItem('atlas.solo.v1'); else localStorage.setItem('atlas.solo.v1', s)
  return true
`)
await cdp.cmd('Page.reload', { ignoreCache: false })
await sleep(3000)
const restored = await cdp.evaluate(`
  const out = {}
  for (const k of ['atlas.mode.v1', 'atlas.solo.v1', 'forge.ui.theme']) out[k] = localStorage.getItem(k)
  return out
`)
console.log('偏好已还原：', JSON.stringify(restored))
await cdp.close()