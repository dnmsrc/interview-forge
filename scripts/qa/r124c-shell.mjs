/**
 * R124c：复现 UI 卡死用例——注释壳代码 + 空 driver 时 debugTrace 是否挂死。
 */
import { Cdp } from './cdp.mjs'

const code = [
  'function renderPrompt(tpl, vars) {',
  '  // 占位符长什么样，变量没设的时候该是什么。',
  '  // 同一个占位符出现两遍，替换要replace几次。',
  '}',
  '',
  'function parseOutput(text, schema) {',
  '  // 模型爱在 JSON 外面包一段话，从哪儿开始截才算稳。',
  '  // 字段缺失和类型不庄要分开报。',
  '}',
  '',
  'function guardInput(text, policy) {',
  '  // 哪些请求在试图改你的规则，哪些是 normal 工具或数据。',
  '  // 你中间层是整条拦截，还是把危险片段脱掉再放行。',
  '}'
].join('\n')

const cdp = await Cdp.connect()
const body = `
  const p = window.forge.handwrite.debugTrace('ai-prompt-core', ${JSON.stringify(code)}, '')
  const res = await Promise.race([p, new Promise((res) => setTimeout(() => res('TIMEOUT-30S'), 30000))])
  if (res === 'TIMEOUT-30S') return 'HUNG'
  return JSON.stringify({ ok: res.ok, steps: res.steps.length, error: res.error, note: res.note })
`
try {
  const r = await cdp.evaluate(body, { timeoutMs: 60000 })
  console.log('结果:', r)
} catch (e) {
  console.log('EVAL失败:', String(e).slice(0, 400))
}
await cdp.close()
