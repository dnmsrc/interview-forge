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

const props = defineProps<{ code: string; title?: string }>()

const src = ref(props.code)
const editing = ref(false)
const running = ref(false)
/** 每次运行换一个 key，强制 iframe 重建：只改 srcdoc 时浏览器不一定重新执行脚本 */
const runSeq = ref(0)

watch(
  () => props.code,
  (v) => {
    src.value = v
    editing.value = false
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
  editing.value = true
}

function toggleEdit() {
  editing.value = !editing.value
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
      <span class="lab-hint">可以改代码，再点「重新运行」看效果</span>
      <button type="button" class="lab-btn lab-run" @click="run">{{ running ? '重新运行' : '运行' }}</button>
      <button type="button" class="lab-btn" @click="toggleEdit">{{ editing ? '锁定' : '改代码' }}</button>
      <button v-if="src !== code" type="button" class="lab-btn lab-reset" @click="reset">还原</button>
    </div>
    <div class="lab-body" :class="{ 'is-running': running }">
      <textarea
        v-if="editing"
        v-model="src"
        class="lab-edit"
        spellcheck="false"
        :style="{ minHeight: running ? '160px' : '120px' }"
      />
      <pre v-else class="lab-code">{{ src }}</pre>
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
.lab {
  margin: 10px 0;
  border: 1px solid rgba(122, 162, 255, 0.22);
  border-radius: 9px;
  overflow: hidden;
  /* 代码区固定深底：与讲解里的代码块同一种观感，不随页面主题翻转 */
  background: #0b1020;
}
.lab-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-bottom: 1px solid rgba(122, 162, 255, 0.16);
  background: rgba(122, 162, 255, 0.08);
}
.lab-tag {
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(82, 214, 163, 0.18);
  color: #6fe3b7;
  font-size: 10.5px;
}
.lab-hint {
  flex: 1;
  color: #8b9bb8;
  font-size: 11px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.lab-btn {
  padding: 3px 10px;
  border-radius: 5px;
  border: 1px solid rgba(122, 162, 255, 0.3);
  background: rgba(122, 162, 255, 0.12);
  color: #b9cdf5;
  font-size: 11.5px;
  cursor: pointer;
}
.lab-btn:hover { background: rgba(122, 162, 255, 0.22); color: #e8eefb }
.lab-run {
  border-color: rgba(82, 214, 163, 0.34);
  background: rgba(82, 214, 163, 0.16);
  color: #7ce9bd;
}
.lab-run:hover { background: rgba(82, 214, 163, 0.26); color: #a5f2d3 }
.lab-reset { border-color: rgba(255, 255, 255, 0.16); background: rgba(255, 255, 255, 0.06); color: #9fb0cc }

.lab-body { display: grid }
.lab-body.is-running { grid-template-columns: 1fr 1fr; gap: 1px; background: rgba(122, 162, 255, 0.16) }

.lab-code,
.lab-edit {
  margin: 0;
  padding: 10px 12px;
  color: #cfe0ff;
  font-family: ui-monospace, 'Cascadia Code', Consolas, monospace;
  font-size: 12px;
  line-height: 1.65;
  background: #0b1020;
  overflow: auto;
  max-height: 260px;
}
.lab-edit {
  display: block;
  width: 100%;
  border: 0;
  resize: vertical;
  outline: none;
}
.lab-frame {
  width: 100%;
  min-height: 160px;
  height: 100%;
  border: 0;
  background: #fff;
}
</style>