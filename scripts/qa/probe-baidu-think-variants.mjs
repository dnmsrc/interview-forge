// 系统试关思考的参数变体 + 大预算上限探测
import { DatabaseSync } from 'node:sqlite'

const db = new DatabaseSync('data/app.db', { readOnly: true })
const eps = JSON.parse(db.prepare("select value from settings where key='ai.endpoints'").get().value)
const ep = eps.find((e) => e.id === 'beutx680')
const url = `${ep.baseUrl.replace(/\/+$/, '')}/chat/completions`
const headers = { 'content-type': 'application/json', authorization: `Bearer ${ep.apiKey}` }

async function probe(name, extra, maxTokens = 300) {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: ep.model,
        messages: [{ role: 'user', content: '1+1等于几？直接给答案。' }],
        stream: false,
        max_tokens: maxTokens,
        ...extra
      })
    })
    if (!res.ok) { console.log(`${name} → HTTP ${res.status}: ${(await res.text()).slice(0, 140)}`); return }
    const j = await res.json()
    const ch = j.choices?.[0] ?? {}
    const msg = ch.message ?? {}
    const reasoning = String(msg.reasoning_content ?? msg.reasoning ?? '')
    console.log(`${name} → finish=${ch.finish_reason} reasoning=${reasoning.length}字 content=${String(msg.content ?? '').slice(0, 40).replace(/\n/g, ' ')} usage=${JSON.stringify(j.usage?.completion_tokens_details ?? {})}`)
  } catch (e) { console.log(`${name} → 异常: ${e.message}`) }
}

await probe('顶层 enable_thinking=false', { enable_thinking: false })
await probe('reasoning_effort=none', { reasoning_effort: 'none' })
await probe('reasoning_effort=low', { reasoning_effort: 'low' })
await probe('reasoning={"enabled":false}', { reasoning: { enabled: false } })
await probe('do_sample+temperature_penalty 不动', {})
await probe('max_tokens=16384 探上限', { messages: [{ role: 'user', content: '用一句话介绍你自己' }] }, 16384)
