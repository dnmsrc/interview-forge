// 验证 reasoning_effort=medium/high 时思考是否受控 + 真实教练问题下正文是否完整
import { DatabaseSync } from 'node:sqlite'

const db = new DatabaseSync('data/app.db', { readOnly: true })
const eps = JSON.parse(db.prepare("select value from settings where key='ai.endpoints'").get().value)
const ep = eps.find((e) => e.id === 'beutx680')
const url = `${ep.baseUrl.replace(/\/+$/, '')}/chat/completions`
const headers = { 'content-type': 'application/json', authorization: `Bearer ${ep.apiKey}` }

async function probe(name, extra, maxTokens) {
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: ep.model,
      messages: [
        { role: 'system', content: '你是前端面试陪练教练。用中文回答，先讲思路再讲场景，正文尽量短。' },
        { role: 'user', content: '我还是没有太懂，你能用图片给我讲一下吗？浏览器调度循环到底是什么在调度？' }
      ],
      temperature: 0.65, stream: false, max_tokens: maxTokens,
      ...extra
    })
  })
  const j = await res.json()
  const ch = j.choices?.[0] ?? {}
  const msg = ch.message ?? {}
  console.log(`${name} → finish=${ch.finish_reason} reasoning=${String(msg.reasoning_content ?? '').length}字 content=${String(msg.content ?? '').length}字 usage=${JSON.stringify(j.usage?.completion_tokens_details ?? {})}`)
}

await probe('medium @3200', { reasoning_effort: 'medium' }, 3200)
await probe('high   @4800', { reasoning_effort: 'high' }, 4800)
