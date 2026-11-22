/**
 * R124b：绕开 UI 直接调主进程 debugTrace，观察返回内容 / 是否挂死。
 */
import { Cdp } from './cdp.mjs'

const code = [
  'function renderPrompt(tpl, vars) {',
  '  let out = tpl',
  '  for (const k in vars) {',
  '    out = out.split("{" + k + "}").join(String(vars[k]))',
  '  }',
  '  return out',
  '}'
].join('\n')

const driver = [
  'check("替换", () => {',
  '  const r = renderPrompt("你好 {name}", { name: "小李" })',
  '  console.log("r =", r)',
  '  same(r, "你好 小李")',
  '})'
].join('\n')

const cdp = await Cdp.connect()
const body = `
  const p = window.forge.handwrite.debugTrace('ai-prompt-core', ${JSON.stringify(code)}, ${JSON.stringify(driver)})
  const res = await Promise.race([p, new Promise((res) => setTimeout(() => res('TIMEOUT-30S'), 30000))])
  if (res === 'TIMEOUT-30S') return 'HUNG'
  return JSON.stringify({
    ok: res.ok, steps: res.steps.length, error: res.error, note: res.note, truncated: res.truncated,
    first: res.steps.slice(0, 4).map((s) => s.file + ':' + s.line + ':' + s.fn),
    last: res.steps.slice(-2).map((s) => s.file + ':' + s.line + ':' + s.fn),
    sampleVars: res.steps.find((s) => s.vars.length)?.vars ?? []
  })
`
try {
  const r = await cdp.evaluate(body, { timeoutMs: 60000 })
  console.log('结果:', r)
} catch (e) {
  console.log('EVAL失败:', String(e).slice(0, 400))
}
await cdp.close()
