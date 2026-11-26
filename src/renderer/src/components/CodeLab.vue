<script setup lang="ts">
/**
 * 可运行代码块（答疑 / 讲解共用）
 * ----------------------------------------------------------------------------
 * 为什么单独一个组件：答疑里 AI 给的例子如果只是一段灰色代码，用户只能「看」；
 * 能改能跑才是「体验」。这里做三件事：展示、就地编辑、在沙箱里运行。
 *
 * 安全边界：iframe 只给 sandbox="allow-scripts"，不给 allow-same-origin。
 * 于是示例代码能跑 JS，但拿不到宿主的 window / localStorage / IPC——
 * AI 生成的代码是不可信输入，不能让它碰到应用本身。
 *
 * 语言判断刻意保守：AI 返回的例子可能是整页 HTML，也可能只是几行 JS。
 * 认不出结构时按 JS 处理，并把 console 输出接到页面上，总比一片空白强。
 */
import { computed, ref, watch } from 'vue'
import CodeEditor from './CodeEditor.vue'

const props = defineProps<{ code: string; title?: string }>()

const src = ref(props.code)
const running = ref(false)
/** 每次运行换一个 key，强制 iframe 重建：只改 srcdoc 时浏览器不一定重新执行脚本 */
const runSeq = ref(0)

watch(
  () => props.code,
  (v) => {
    src.value = v
    running.value = false
  }
)

const HTML_RE =
  /<!doctype|<html[\s>]|<body[\s>]|<\/?(div|p|span|section|article|header|footer|main|nav|ul|ol|li|table|tr|td|th|style|script|button|input|select|textarea|h[1-6]|a|img|svg|canvas|label|form)\b/i

const BASE_CSS = `body{font:13.5px/1.7 -apple-system,"Segoe UI",system-ui,"Microsoft YaHei";margin:14px;color:#1f2430;background:#fff}
pre{background:#f3f5f9;padding:8px 10px;border-radius:6px;overflow:auto;font:12px/1.6 ui-monospace,Consolas,monospace}
`

const srcdoc = computed(() => {
  const c = src.value.trim()
  if (!c) return '<!doctype html><body style="font:13px system-ui;color:#888;margin:14px">（这段示例是空的）</body>'
  if (/<!doctype|<html[\s>]/i.test(c)) return c
  if (HTML_RE.test(c)) {
    return `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}</style></head><body>${c}</body></html>`
  }
  // 认不出 HTML：按 JS 脚本跑，把 console 接出来
  return `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}pre{white-space:pre-wrap}</style></head><body><pre id="out"></pre><script>
const out = document.getElementById('out')
const fmt = (x) => { try { return typeof x === 'object' ? JSON.stringify(x) : String(x) } catch { return String(x) } }
console.log = (...a) => { out.textContent += a.map(fmt).join(' ') + '\\n' }
console.error = console.log
console.warn = console.log
try {
${c}
} catch (e) { out.textContent += '⚠️ ' + (e && e.message ? e.message : e) + '\\n' }
<\/script></body></html>`
})

function run() {
  running.value = true
  runSeq.value++
}

function reset() {
  src.value = props.code
  running.value = false
}
</script>

<template>
  <div class="lab">
    <div class="lab-bar">
      <span class="lab-tag">{{ title || '可运行' }}</span>
      <span class="lab-hint">代码可以直接改，点「运行」看效果</span>
      <button type="button" class="lab-btn lab-run" @click="run">{{ running ? '重新运行' : '运行' }}</button>
      <button v-if="src !== code" type="button" class="lab-btn lab-reset" @click="reset">还原</button>
    </div>
    <div class="lab-body" :class="{ 'is-running': running }">
      <!-- 编辑器就是「手写代码」工作台那一个：高亮、行号、Tab 缩进、自动继承缩进全都一致 -->
      <CodeEditor v-model="src" :min-height="running ? 180 : 150" />
      <iframe
        v-if="running"
        :key="runSeq"
        class="lab-frame"
        :srcdoc="srcdoc"
        sandbox="allow-scripts"
        title="运行结果"
      />
    </div>
  </div>
</template>

<style scoped>
/* 外观交给 CodeEditor（它有边框、行号槽、主题色），这里只负责「工具栏 + 双栏」 */
.lab {
  margin: 12px 0;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  overflow: hidden;
  background: var(--surface);
}
.lab-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 10px;
  border-bottom: 1px solid var(--border);
}
.lab-tag {
  padding: 1px 6px;
  border-radius: 4px;
  background: color-mix(in oklab, var(--accent) 16%, transparent);
  color: var(--text);
  font-size: 10.5px;
}
.lab-hint {
  flex: 1;
  color: var(--text-faint);
  font-size: 11px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.lab-btn {
  padding: 3px 10px;
  border-radius: 5px;
  border: 1px solid var(--border);
  background: var(--surface-2);
  color: var(--text-dim);
  font-size: 11.5px;
  cursor: pointer;
}
.lab-btn:hover { color: var(--text); border-color: var(--accent) }
.lab-run {
  border-color: color-mix(in oklab, var(--accent) 42%, var(--border));
  background: color-mix(in oklab, var(--accent) 16%, transparent);
  color: var(--text);
}
.lab-run:hover { background: color-mix(in oklab, var(--accent) 26%, transparent) }

.lab-body { display: grid; min-width: 0 }
.lab-body.is-running { grid-template-columns: 1fr 1fr; gap: 1px; background: var(--border) }
/* 编辑器自身带边框：放进块里就压平，否则会套两层框 */
.lab-body :deep(.ce) { border: 0; border-radius: 0; min-width: 0 }
.lab-frame { width: 100%; min-height: 180px; height: 100%; border: 0; background: #fff; min-width: 0 }
</style>