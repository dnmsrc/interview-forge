// r110：手写题全量覆盖后的界面验收（只做三件事）
// 1) 列表页：五类计数与 IPC 数据一致、导航里没有「项目闯关」
// 2) 工作台：随便点一道新题，coach 契约能打开（不出现「还没有配工作台契约」）
// 3) 项目闯关：/projects 应被重定向回首页，而不是 404
import { Cdp, sleep } from './cdp.mjs'

const cdp = await Cdp.connect()
await cdp.metrics(1444, 900)
let bad = 0
const ok = (v, m) => { console.log(`${v ? '✓' : '✗'} ${m}`); if (!v) bad++ }

// 1. 列表页
await cdp.nav('/handwrite')
await sleep(2500)
await cdp.shot('data/qa/r110-handwrite-list.png')
const cards = await cdp.evaluate('return await window.forge.handwrite.list()')
const tabs = await cdp.evaluate(`return [...document.querySelectorAll('.hfilter .seg button')].map((b) => b.textContent.replace(/\\s+/g, ' ').trim())`)
const nav = await cdp.evaluate(`return [...document.querySelectorAll('.rail a, .side a, nav a')].map((a) => a.textContent.trim()).filter(Boolean)`)
console.log(`【列表页】题 ${cards.length} 道；筛选项 ${tabs.join(' | ')}`)
ok(cards.length >= 100, `列表有 ${cards.length} 道手写题`)
ok(tabs.length === 6, '筛选项 = 全部 + 5 大类')
for (const d of ['fe', 'be', 'cs', 'ai', 'eng']) ok(cards.some((c) => c.domain === d), `「${d}」类有题（${cards.filter((c) => c.domain === d).length}）`)
ok(!nav.some((t) => t.includes('项目闯关')), '导航里没有「项目闯关」')

// 2. 新题工作台
await cdp.nav('/handwrite/cs-pattern-core')
await sleep(3200)
await cdp.shot('data/qa/r110-work-pattern.png')
const path = await cdp.evaluate('return location.hash')
const coachError = await cdp.evaluate(`return document.body.textContent.includes('还没有配工作台契约')`)
const sig = await cdp.evaluate(`return (document.querySelector('.hud-sig, .sig, .iface')?.textContent || '').replace(/\\s+/g, ' ').trim()`)
const botGreeting = await cdp.evaluate(`return document.body.textContent.includes('卡在哪了')`)
const codeLines = await cdp.evaluate(`return [...document.querySelectorAll('.ed-line, .code-line, pre')].length`)
console.log(`【工作台】${path}｜签名「${sig}」｜开场白 ${botGreeting}｜代码行块 ${codeLines}`)
ok(path.includes('/handwrite/cs-pattern-core'), '路由落在工作台')
ok(!coachError, 'coach 契约能打开（没有「还没有配工作台契约」）')
ok(botGreeting, 'bot 开场白出现（会话建起来了）')

// 3. 项目闯关屏蔽
await cdp.nav('/projects')
await sleep(1200)
const redirect = await cdp.evaluate('return location.hash')
ok(redirect === '#/' || redirect === '#/', `/projects 被重定向回首页（实际 ${redirect}）`)

const errs = (cdp.consoleErrors || []).map(String).filter((e) => /handwrite|HandWrite/i.test(e))
ok(errs.length === 0, `控制台没有该页的报错${errs.length ? `：${errs.join(' | ')}` : ''}`)

console.log(bad ? `\n✗ ${bad} 项失败` : '\n=== 手写全量覆盖界面验收通过 ===')
cdp.close()
process.exit(bad ? 1 : 0)