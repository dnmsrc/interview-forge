/**
 * r155d：讲解面板在亮/暗两套主题下的可读性
 * 只截同一个节点（文档骨架与渲染模式）的面板，便于直接对比两种皮肤。
 */
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 881)
const prefs = await cdp.evaluate(`
  const out = {}
  for (const k of ['atlas.mode.v1', 'atlas.solo.v1', 'forge.ui.theme']) out[k] = localStorage.getItem(k)
  return out
`)

const openDoc = async () => {
  await cdp.nav('/atlas')
  await sleep(2600)
  await cdp.evaluate(`
    const n = globalThis.__atlasNodes.find((x) => x.name === '文档骨架与渲染模式')
    globalThis.__atlasFocus(n.id)
    globalThis.__atlasRender()
    return true
  `)
  await sleep(900)
  return cdp.evaluate(`
    const btn = document.querySelector('.ax-cd-doc')
    if (!btn) return { ok: false, why: '没有「打开讲解」按钮' }
    btn.click()
    await new Promise((r) => setTimeout(r, 400))
    const doc = document.querySelector('.doc')
    return { ok: !!doc, fullBtn: !!document.querySelector('.doc .doc-btn') }
  `)
}

const useTheme = async (mode) => {
  await cdp.evaluate(`localStorage.setItem('forge.ui.theme', '${mode}'); return true`)
  await cdp.cmd('Page.reload', { ignoreCache: false })
  await sleep(4200)
}

await useTheme('light')
const l = await openDoc()
await cdp.shot('data/qa/r155d-doc-light.png')
console.log('light 面板：', JSON.stringify(l))

await useTheme('dark')
const d = await openDoc()
await cdp.shot('data/qa/r155d-doc-dark.png')
console.log('dark 面板：', JSON.stringify(d))

// 还原文档面板里的「代码块是否仍是深底」——这是刻意的设计，确认一下没被变量覆盖成透明
const slab = await cdp.evaluate(`
  const pre = document.querySelector('.doc-md pre.doc-code')
  if (!pre) return { ok: false }
  const cs = getComputedStyle(pre)
  const fp = getComputedStyle(document.querySelector('.doc-md p'))
  return { ok: true, preBg: cs.backgroundColor, preColor: cs.color, paraColor: fp.color }
`)
console.log('代码块/正文配色：', JSON.stringify(slab))

await useTheme(prefs['forge.ui.theme'] || 'light')
await cdp.evaluate(`
  const m = ${JSON.stringify(prefs['atlas.mode.v1'])}
  const s = ${JSON.stringify(prefs['atlas.solo.v1'])}
  if (m === null) localStorage.removeItem('atlas.mode.v1'); else localStorage.setItem('atlas.mode.v1', m)
  if (s === null) localStorage.removeItem('atlas.solo.v1'); else localStorage.setItem('atlas.solo.v1', s)
  return true
`)
console.log('偏好已还原')
await cdp.close()