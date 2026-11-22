// 验证百度千帆 OpenAI 兼容接口能否关掉思考：三种传法各试一次
import { DatabaseSync } from 'node:sqlite'

const db = new DatabaseSync('data/app.db', { readOnly: true })
const eps = JSON.parse(db.prepare("select value from settings where key='ai.endpoints'").get().value)
const ep = eps.find((e) => e.id === 'beutx680')
const url = `${ep.baseUrl.replace(/\/+$/, '')}/chat/completions`
const headers = { 'content-type': 'application/json', authorization: `Bearer ${ep.apiKey}` }

async function probe(name, extra) {
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: ep.model,
      messages: [{ role: 'user', content: '1+1等于几？直接给答案。' }],
      stream: false,
      max_tokens: 200,
      ...extra
    })
  })
  if (!res.ok) { console.log(name, '→ HTTP', res.status, (await res.text()).slice(0, 160)); return }
  const j = await res.json()
  const ch = j.choices?.[0] ?? {}
  const msg = ch.message ?? {}
  const reasoning = String(msg.reasoning_content ?? msg.reasoning ?? '')
  console.log(`${name} → finish=${ch.finish_reason} reasoning=${reasoning.length}字 content=${String(msg.content ?? '').slice(0, 60).replace(/\n/g, ' ')} usage=${JSON.stringify(j.usage?.completion_tokens_details ?? {})}`)
}

await probe('A. 不传任何开关（基线）', {})
await probe('B. chat_template_kwargs.enable_thinking=false', { chat_template_kwargs: { enable_thinking: false } })
await probe('C. thinking={type:"disabled"}', { thinking: { type: 'disabled' } })
