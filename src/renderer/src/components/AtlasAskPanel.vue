<script setup lang="ts">
/**
 * 讲解内答疑：读到不懂的地方，就地提问。
 * ----------------------------------------------------------------------------
 * 为什么需要它：讲解再全，也总有一句读不懂；没有提问入口时，用户的问题是
 * 「我连该问什么都不知道」，于是直接放弃。所以这里不只给输入框，还给三个
 * 贴着当前知识点的建议问法——点一下就是一个完整问题。
 *
 * 两条后端路径：
 *  - 该节点有题库考点（112 个严格对齐的）：走 explain.tutor，材料里有真题解析；
 *  - 其余节点：走 explain.askAbout，材料就是用户正在读的这篇讲解，护栏更紧
 *    （讲解没写的，模型必须承认没写）。
 * 前端不区分，调用方把 bankNodeId 传进来就行。
 */
import { computed, nextTick, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { renderMd } from '../lib/ui'
import { ipc } from '../lib/ipc'
import type { TutorTurn } from '@shared/types'

const props = withDefaults(defineProps<{
  /** 当前知识点名，既做上下文标题也做建议问法 */
  title: string
  /** 这篇讲解的 Markdown 原文，作为没有题库考点时的唯一材料 */
  context: string
  /** 有题库考点就传题库 id，走带真题材料的辅导通道 */
  bankNodeId?: string | null
}>(), { bankNodeId: null })

interface Msg {
  role: 'user' | 'assistant'
  content: string
  /** 答案由哪个模型产出：本地小模型 / 云端，出错时排查用 */
  model?: string
}

const messages = ref<Msg[]>([])
const busy = ref(false)
const err = ref('')
const text = ref('')
const listEl = ref<HTMLElement | null>(null)

const suggestions = computed(() => [
  `「${props.title}」到底解决什么问题？`,
  '这里用错了，线上会有什么表现？',
  '它最容易和什么概念混？怎么区分？'
])

/** 换知识点就把对话清掉：上一题的答案放在这一题下面就是误导 */
watch(() => props.title, () => {
  messages.value = []
  err.value = ''
  text.value = ''
})

async function scrollToEnd(): Promise<void> {
  await nextTick()
  const el = listEl.value
  if (el) el.scrollTop = el.scrollHeight
}

async function ask(preset?: string): Promise<void> {
  const question = (preset ?? text.value).trim()
  if (!question || busy.value) return
  text.value = ''
  err.value = ''
  messages.value.push({ role: 'user', content: question })
  busy.value = true
  await scrollToEnd()

  // 只带最近几轮；更早的对话对「解释这一句」没有帮助，还会挤占上下文
  const history: TutorTurn[] = messages.value
    .slice(-7, -1)
    .map((m) => ({ role: m.role, content: m.content }))

  try {
    const r = props.bankNodeId
      ? await ipc.explain.tutor(props.bankNodeId, question, history, {})
      : await ipc.explain.askAbout(props.title, props.context, question, history)
    if ('error' in r) {
      err.value = r.message || '还没有可用的 AI 端点：去「设置」加一个，或用左下角的本地模型'
      // 撤回刚发出去的那一问，配好端点后可以原样重发
      messages.value.pop()
      return
    }
    messages.value.push({ role: 'assistant', content: r.answer_md, model: r.model })
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e)
    err.value = `答疑失败：${msg.slice(0, 120)}`
    messages.value.pop()
  } finally {
    busy.value = false
    await scrollToEnd()
  }
}

/** 本地小模型答得粗（尤其术语容易串）：把它这一轮交给云端强档重答，就地替换 */
const isLocalModel = (model?: string): boolean => !!model && !/^deepseek/i.test(model) && /qwen|tutor/i.test(model)

async function reAskStrong(): Promise<void> {
  if (busy.value) return
  const lastIdx = messages.value.length - 1
  const last = messages.value[lastIdx]
  if (!last || last.role !== 'assistant') return
  const question = [...messages.value].reverse().find((m) => m.role === 'user')?.content
  if (!question) return
  busy.value = true
  err.value = ''
  try {
    // 历史要排除「正在被替换的那条答案」，否则等于让模型先看到自己的旧结论
    const history: TutorTurn[] = messages.value
      .slice(0, lastIdx)
      .slice(-6)
      .map((m) => ({ role: m.role, content: m.content }))
    const r = props.bankNodeId
      ? await ipc.explain.tutor(props.bankNodeId, question, history, { role: 'strong' })
      : await ipc.explain.askAbout(props.title, props.context, question, history, { role: 'strong' })
    if ('error' in r) {
      err.value = r.message || '云端强档端点不可用：去「设置」里检查一下'
      return
    }
    messages.value[lastIdx] = { role: 'assistant', content: r.answer_md, model: r.model }
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e)
    err.value = `换云端重答失败：${msg.slice(0, 120)}`
  } finally {
    busy.value = false
    await scrollToEnd()
  }
}
</script>

<template>
  <section class="ask">
    <div class="ask-head">
      <Icon name="sparkles" :size="13" />
      <b>问 AI</b>
      <span class="ask-sub">基于上面这篇讲解回答；讲解里没写的内容，它会直说没写</span>
    </div>

    <div v-if="!messages.length" class="ask-tips">
      <button v-for="s in suggestions" :key="s" type="button" @click="ask(s)">{{ s }}</button>
    </div>

    <div v-if="messages.length" ref="listEl" class="ask-list">
      <div v-for="(m, i) in messages" :key="i" class="ask-msg" :class="m.role">
        <div v-if="m.role === 'assistant'" class="ask-md" v-html="renderMd(m.content)" />
        <span v-else>{{ m.content }}</span>
        <span v-if="m.model" class="ask-model" :title="`由 ${m.model} 回答`">{{ m.model }}</span>
        <button
          v-if="m.role === 'assistant' && isLocalModel(m.model) && i === messages.length - 1"
          type="button" class="ask-strong" :disabled="busy" @click.stop="reAskStrong"
        >换云端重答</button>
      </div>
      <div v-if="busy" class="ask-msg assistant ask-pending">正在想…</div>
    </div>

    <div v-if="err" class="ask-err">{{ err }}</div>

    <form class="ask-form" @submit.prevent="ask()">
      <input
        v-model="text"
        type="text"
        :disabled="busy"
        :placeholder="`关于「${title}」还有什么不清楚？`"
      />
      <button type="submit" :disabled="busy || !text.trim()">问</button>
    </form>
  </section>
</template>

<style scoped>
.ask {
  margin-top: 22px; padding-top: 16px;
  border-top: 1px dashed var(--border);
  max-width: 860px;
}
.ask-head { display: flex; align-items: center; gap: 6px; color: var(--text) }
.ask-head b { font-size: 13px }
.ask-sub { font-size: 11.5px; color: var(--text-faint) }

.ask-tips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 9px }
.ask-tips button {
  padding: 5px 10px; border-radius: 999px; cursor: pointer;
  border: 1px solid var(--border);
  background: color-mix(in oklab, var(--accent) 6%, transparent);
  color: var(--text-dim); font-size: 11.5px;
}
.ask-tips button:hover { border-color: var(--accent); color: var(--text) }

.ask-list {
  display: flex; flex-direction: column; gap: 8px;
  margin-top: 10px; max-height: 300px; overflow-y: auto;
}
.ask-msg {
  padding: 8px 11px; border-radius: 9px; font-size: 12px; line-height: 1.7;
  max-width: 92%;
}
.ask-msg.user {
  align-self: flex-end; background: color-mix(in oklab, var(--accent) 16%, transparent);
  color: var(--text);
}
.ask-msg.assistant { align-self: flex-start; background: var(--surface-2, var(--surface)); border: 1px solid var(--border) }
.ask-pending { color: var(--text-faint) }
.ask-md :deep(p) { margin: 0 0 6px }
.ask-md :deep(p:last-child) { margin-bottom: 0 }
.ask-md :deep(code) {
  font-family: var(--mono, ui-monospace, Consolas, monospace);
  font-size: 11px; padding: 1px 4px; border-radius: 4px;
  background: var(--surface-3, rgba(127, 127, 127, 0.16));
}
.ask-model { display: block; margin-top: 4px; font-size: 10px; color: var(--text-faint) }
.ask-strong {
  display: inline-block; margin-top: 6px; padding: 3px 9px; border-radius: 999px;
  cursor: pointer; font-size: 10.5px;
  border: 1px solid color-mix(in oklab, var(--accent) 38%, var(--border));
  background: transparent; color: var(--text-dim);
}
.ask-strong:hover { color: var(--accent); border-color: var(--accent) }
.ask-strong:disabled { opacity: 0.4; cursor: not-allowed }

.ask-err {
  margin-top: 8px; padding: 7px 10px; border-radius: 8px; font-size: 11.5px;
  color: var(--warn, #b45309);
  background: color-mix(in oklab, var(--warn, #b45309) 10%, transparent);
  border: 1px solid color-mix(in oklab, var(--warn, #b45309) 30%, transparent);
}

.ask-form { display: flex; gap: 6px; margin-top: 10px }
.ask-form input {
  flex: 1; min-width: 0; padding: 7px 11px; border-radius: 8px;
  border: 1px solid var(--border); background: var(--surface); color: var(--text);
  font-size: 12px;
}
.ask-form input:focus { outline: none; border-color: var(--accent) }
.ask-form button {
  flex: 0 0 auto; padding: 7px 16px; border-radius: 8px; cursor: pointer;
  border: 0; background: var(--accent); color: #fff; font-size: 12px; font-weight: 600;
}
.ask-form button:disabled { opacity: 0.45; cursor: not-allowed }
</style>