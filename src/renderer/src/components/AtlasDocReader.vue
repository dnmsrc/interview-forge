<script setup lang="ts">
/**
 * 知识星海 · 富文档阅读器
 * ----------------------------------------------------------------------------
 * 为什么单独一个组件：讲解要从「一堆文字」变成「文字 + 代码 + 图」，还要能全屏、
 * 能直接在代码块上改着跑。这三件事都跟画布无关，塞进 AtlasView 会把那个视图
 * 撑成第二个编辑器。这里只负责「把一篇 Markdown 读好」。
 *
 * 全屏用 CSS 覆盖层而不是 Fullscreen API：
 * 1) Electron 里 requestFullscreen 会让整个窗口进入全屏，用户回来时窗口状态被改，
 *    而他可能正在别处全屏；
 * 2) 覆盖层可以用 Esc 关、点遮罩关，行为可预期，也不会和画布的指针事件打架。
 *
 * 可运行块用 sandbox="allow-scripts"（不给 allow-same-origin）：示例代码能跑，
 * 但拿不到宿主的 window / localStorage，改坏了也污染不到应用本身。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { outlineOf, render } from '../lib/atlas-md'
import { isDark } from '../lib/theme'

const props = defineProps<{
  title: string
  subtitle?: string
  markdown: string
}>()

const full = ref(false)
const root = ref<HTMLElement | null>(null)

const html = computed(() => {
  // 正文开头的 H1 与面板标题重复，去掉一层——否则全屏时顶上会连着出现两次同名标题
  const md = props.markdown.replace(/^\s*#\s+[^\n]*\n/, '')
  return render(md)
})
const toc = computed(() => outlineOf(props.markdown))

/** 片段代码补成完整文档：HTML/CSS/JS 三种片段都能直接跑，不用每段都写满骨架 */
function toDocument(code: string): string {
  if (/<html[\s>]/i.test(code)) return code
  // 注意这里必须写 <\/script>：SFC 的 script 块按字面扫结束标签，
  // 直接在字符串里写闭合标签会让整个组件从这里提前结束（表现为「没有默认导出」）
  const tail = '</body></html>'
  if (/^\s*<(!doctype|style|link|meta|div|p|h1|ul|section)/i.test(code)) {
    return `<!doctype html><html><head><meta charset="utf-8"><style>body{font:14px/1.7 system-ui,"Microsoft YaHei";margin:16px;color:#111}</style></head><body>${code}${tail}`
  }
  return `<!doctype html><html><head><meta charset="utf-8"><style>body{font:14px/1.7 system-ui,"Microsoft YaHei";margin:16px;color:#111}</style></head><body><pre id="out"></pre><script>${code}<\/script>${tail}`
}

/** 点「运行」：代码块裂成「可编辑源码 + 预览」；再点「还原」回到只读 */
function runPlay(host: HTMLElement): void {
  const ta = host.querySelector<HTMLTextAreaElement>('.doc-play-edit')
  const frame = host.querySelector<HTMLIFrameElement>('.doc-play-frame')
  const pre = host.querySelector<HTMLElement>('.doc-code')
  const reset = host.querySelector<HTMLElement>('.doc-play-reset')
  const run = host.querySelector<HTMLElement>('.doc-play-run')
  if (!ta || !frame) return
  frame.srcdoc = toDocument(ta.value)
  ta.hidden = false
  frame.hidden = false
  if (pre) pre.hidden = true
  if (reset) reset.hidden = false
  if (run) run.textContent = '重新运行'
  host.classList.add('is-running')
  // 输入框拿一下焦点：用户接下来多半就是要改代码
  void nextTick(() => ta.focus())
}

function resetPlay(host: HTMLElement): void {
  const ta = host.querySelector<HTMLTextAreaElement>('.doc-play-edit')
  const frame = host.querySelector<HTMLIFrameElement>('.doc-play-frame')
  const pre = host.querySelector<HTMLElement>('.doc-code')
  const reset = host.querySelector<HTMLElement>('.doc-play-reset')
  const run = host.querySelector<HTMLElement>('.doc-play-run')
  const boot = host.querySelector<HTMLElement>('.doc-play-boot')
  if (ta && frame) {
    if (boot) ta.value = boot.textContent ?? ''
    frame.srcdoc = ''
    frame.hidden = true
    ta.hidden = true
  }
  if (pre) pre.hidden = false
  if (reset) reset.hidden = true
  if (run) run.textContent = '运行'
  host.classList.remove('is-running')
}

function onClick(ev: MouseEvent): void {
  const el = ev.target as HTMLElement | null
  if (!el) return
  const host = el.closest('.doc-play') as HTMLElement | null
  if (host && el.closest('.doc-play-run')) return runPlay(host)
  if (host && el.closest('.doc-play-reset')) return resetPlay(host)
}

function jump(id: string): void {
  const el = root.value?.querySelector<HTMLElement>(`#${CSS.escape(id)}`)
  el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape' && full.value) {
    full.value = false
    e.stopPropagation()
  }
}

onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <div ref="root" class="doc" :class="{ 'is-full': full, 'is-dark': isDark }">
    <div class="doc-head">
      <div class="doc-head-main">
        <b>{{ title }}</b>
        <span v-if="subtitle" class="doc-sub">{{ subtitle }}</span>
      </div>
      <div class="doc-head-acts">
        <button type="button" class="doc-btn" @click="full = !full">
          {{ full ? '退出全屏' : '全屏阅读' }}
        </button>
        <button v-if="full" type="button" class="doc-btn doc-btn-x" @click="full = false">关闭</button>
      </div>
    </div>

    <nav v-if="full && toc.length" class="doc-toc">
      <a v-for="t in toc" :key="t.id" :class="`lv${t.level}`" @click="jump(t.id)">{{ t.text }}</a>
    </nav>

    <div class="doc-body" @click="onClick">
      <div class="doc-md" v-html="html" />
      <!-- 答疑区由调用方塞进来：全屏时跟着正文走，不另开一层浮层 -->
      <slot name="ask" />
    </div>
  </div>
</template>

<style scoped>
/* 皮肤变量：默认浅色（应用默认主题），html[data-theme='dark'] 下覆盖。
   为什么用局部变量而不是全局 --text-*：这个组件会被放进全屏覆盖层（position:fixed），
   需要自己的一套可切换皮肤；直接套全局变量会让「代码块固定深底」和「正文跟着主题」
   这两件事纠缠在一起。
   例外：代码块与示意图底板固定深色（--d-slab），因为语法高亮色是为深底挑的，
   硬翻成浅底会把七种 token 全毁掉——文档里出现一块深色码头反而是常见观感。 */
.doc {
  display: flex;
  flex-direction: column;
  min-height: 0;
  font-size: 13px;
  line-height: 1.75;
  color: var(--d-fg);

  --d-fg: #24292f;
  --d-fg-strong: #0f1419;
  --d-fg-dim: #6e7781;
  --d-line: #e3e8ef;
  --d-panel: #ffffff;
  --d-toc-hover: rgba(37, 99, 235, 0.08);
  --d-accent: #2563eb;
  --d-btn-bd: rgba(37, 99, 235, 0.26);
  --d-btn-bg: rgba(37, 99, 235, 0.08);
  --d-btn-fg: #1d4ed8;
  --d-btn-hover: rgba(37, 99, 235, 0.16);
  --d-head-bg: linear-gradient(180deg, rgba(37, 99, 235, 0.05), transparent);
  --d-inline-bg: #eef2f8;
  --d-inline-fg: #24292f;
  --d-th-bg: #f5f7fb;
  --d-tbl-line: #e6ebf2;
  --d-shadow: rgba(15, 23, 42, 0.18);
  --d-pit: #c2410c;
  --d-pit-bg: rgba(194, 65, 12, 0.07);
  --d-warn: #a16207;
  --d-warn-bg: rgba(161, 98, 7, 0.08);
  --d-tip: #0f766e;
  --d-tip-bg: rgba(15, 118, 110, 0.07);
  --d-key: #6d28d9;
  --d-key-bg: rgba(109, 40, 217, 0.07);
  /* 固定深底：代码 / 示意图 */
  --d-slab: #0b1020;
  --d-slab-line: rgba(122, 162, 255, 0.18);
  --d-slab-fg: #cfe0ff;
  --d-slab-dim: #8b9bb8;
}
/* 暗色皮肤：用组件内的 isDark 绑 class，而不是 :global(html[data-theme='dark'])。
   实测后者的规则不会被编译进 scoped 样式表（dev 下查 styleSheets 只剩 .doc[data-v]，
   于是暗色主题里正文仍是浅色的深灰字，落在深底上几乎看不见）。 */
.doc.is-dark {
  --d-fg: #c9d4e6;
  --d-fg-strong: #eef3ff;
  --d-fg-dim: #7f8ea9;
  --d-line: rgba(122, 162, 255, 0.14);
  --d-panel: #070b16;
  --d-toc-hover: rgba(122, 162, 255, 0.12);
  --d-accent: #8fb6ff;
  --d-btn-bd: rgba(122, 162, 255, 0.26);
  --d-btn-bg: rgba(122, 162, 255, 0.1);
  --d-btn-fg: #b9cdf5;
  --d-btn-hover: rgba(122, 162, 255, 0.2);
  --d-head-bg: linear-gradient(180deg, rgba(122, 162, 255, 0.07), transparent);
  --d-inline-bg: rgba(122, 162, 255, 0.12);
  --d-inline-fg: #cfe0ff;
  --d-th-bg: rgba(122, 162, 255, 0.06);
  --d-tbl-line: rgba(122, 162, 255, 0.12);
  --d-shadow: rgba(0, 0, 0, 0.7);
  --d-pit: #ff8f6b;
  --d-pit-bg: rgba(255, 143, 107, 0.08);
  --d-warn: #f3c15f;
  --d-warn-bg: rgba(243, 193, 95, 0.08);
  --d-tip: #52d6a3;
  --d-tip-bg: rgba(82, 214, 163, 0.07);
  --d-key: #b58cff;
  --d-key-bg: rgba(181, 140, 255, 0.08);
  --d-slab: #060a13;
  --d-slab-line: rgba(122, 162, 255, 0.16);
  --d-slab-fg: #cfe0ff;
  --d-slab-dim: #8b9bb8;
}

/* 全屏：覆盖层而不是真全屏，Esc / 关按钮都能退 */
.doc.is-full {
  position: fixed;
  inset: 10px;
  z-index: 9000;
  display: grid;
  grid-template-columns: 246px minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr);
  grid-template-areas: 'head head' 'toc body';
  border: 1px solid var(--d-line);
  border-radius: 12px;
  background: var(--d-panel);
  box-shadow: 0 24px 70px var(--d-shadow);
  overflow: hidden;
}
.doc.is-full .doc-head { grid-area: head }
.doc.is-full .doc-toc { grid-area: toc; display: flex }
.doc.is-full .doc-body { grid-area: body }

.doc-head {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--d-line);
  background: var(--d-head-bg);
}
.doc-head-main { flex: 1; min-width: 0 }
.doc-head-main b { font-size: 14px; color: var(--d-fg-strong) }
.doc-sub { display: block; font-size: 11.5px; color: var(--d-fg-dim); margin-top: 2px }
.doc-head-acts { display: flex; gap: 6px; flex: 0 0 auto }

.doc-btn {
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid var(--d-btn-bd);
  background: var(--d-btn-bg);
  color: var(--d-btn-fg);
  font-size: 11.5px;
  cursor: pointer;
}
.doc-btn:hover { background: var(--d-btn-hover); color: var(--d-fg-strong) }
.doc-btn-x { border-color: rgba(255, 122, 122, 0.3); background: rgba(255, 122, 122, 0.1); color: #ffb4b4 }

.doc-toc {
  display: none;
  flex-direction: column;
  gap: 2px;
  padding: 12px 10px;
  border-right: 1px solid var(--d-line);
  overflow: auto;
}
.doc-toc a {
  display: block;
  padding: 4px 8px;
  border-radius: 5px;
  color: var(--d-fg-dim);
  font-size: 12px;
  cursor: pointer;
  line-height: 1.45;
  /* 目录标题被一律省略号截断就看不出是哪一节了：允许两行，超出才截 */
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.doc-toc a:hover { background: var(--d-toc-hover); color: var(--d-fg-strong) }
.doc-toc a.lv1 { color: var(--d-fg); font-weight: 600 }
.doc-toc a.lv3, .doc-toc a.lv4 { padding-left: 18px; font-size: 11.5px; color: var(--d-fg-dim) }

.doc-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 14px 16px 28px;
  scroll-behavior: smooth;
}
.doc.is-full .doc-body { padding: 22px 30px 60px }

/* ------------------------------- markdown 正文 ----------------------------- */
/* 语法 token 固定在深色代码块里，配色仍按深底挑：浅色主题下不翻转代码块，
   七种 token 反转成浅底会把可读性全毁掉（GitHub 那种双主题高亮需要两整套色板）。 */
.doc-md :deep(.tk-kw) { color: #c792ea }
.doc-md :deep(.tk-str) { color: #7ee787 }
.doc-md :deep(.tk-com) { color: #6b7c93; font-style: italic }
.doc-md :deep(.tk-num) { color: #ffab70 }
.doc-md :deep(.tk-fn) { color: #79c0ff }
.doc-md :deep(.tk-bi) { color: #d2a8ff }
.doc-md :deep(.tk-var) { color: #c9d4e6 }

.doc-md { max-width: 860px }
.doc.is-full .doc-md { max-width: 820px; margin: 0 auto }

.doc-md :deep(.doc-h1) { font-size: 18px; color: var(--d-fg-strong); margin: 4px 0 10px }
.doc-md :deep(.doc-h2) {
  font-size: 15.5px;
  color: var(--d-fg-strong);
  margin: 26px 0 8px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--d-line);
  scroll-margin-top: 12px;
}
.doc-md :deep(.doc-h3) { font-size: 13.5px; color: var(--d-fg); margin: 18px 0 6px; scroll-margin-top: 12px }
.doc-md :deep(p) { margin: 8px 0 }
.doc-md :deep(strong) { color: var(--d-fg-strong); font-weight: 600 }
.doc-md :deep(em) { color: var(--d-fg); font-style: normal; border-bottom: 1px dashed var(--d-line) }
.doc-md :deep(a) { color: var(--d-accent); text-decoration: none; border-bottom: 1px solid var(--d-btn-bd) }
.doc-md :deep(ul), .doc-md :deep(ol) { margin: 8px 0; padding-left: 20px }
.doc-md :deep(li) { margin: 4px 0 }
.doc-md :deep(li::marker) { color: var(--d-fg-dim) }
.doc-md :deep(code) {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--d-inline-bg);
  color: var(--d-inline-fg);
  font-size: 12px;
  font-family: 'Cascadia Code', Consolas, monospace;
}
/* 块级代码固定深底：语法色是为深底调的，浅色主题下它不是「黑斑」而是「代码卡片」 */
.doc-md :deep(pre.doc-code) {
  margin: 10px 0;
  padding: 11px 13px;
  border-radius: 8px;
  border: 1px solid var(--d-slab-line);
  background: var(--d-slab);
  color: var(--d-slab-fg);
  overflow: auto;
}
.doc-md :deep(pre.doc-code code) {
  padding: 0;
  background: none;
  color: var(--d-slab-fg);
  font-size: 12px;
  line-height: 1.65;
  white-space: pre;
}
.doc-md :deep(table) { width: 100%; border-collapse: collapse; margin: 10px 0; font-size: 12px }
.doc-md :deep(th), .doc-md :deep(td) {
  padding: 6px 10px;
  border-bottom: 1px solid var(--d-tbl-line);
  text-align: left;
  vertical-align: top;
}
.doc-md :deep(th) { color: var(--d-fg); font-weight: 600; background: var(--d-th-bg) }

/* 示意图：图是手绘 SVG、按浅色线条绘制，所以底板固定深色。
   浅色主题下它是一块「深色插图」，不是漏适配——反过来把图翻成白底会看不清图里的浅色笔触。 */
.doc-md :deep(.doc-fig) {
  margin: 12px 0;
  padding: 10px;
  border-radius: 8px;
  border: 1px solid var(--d-slab-line);
  background: var(--d-slab);
}
.doc-md :deep(.doc-fig img) { display: block; width: 100%; height: auto }

/* 提示卡：坑要和正文分色，否则读着读着就被当成普通段落略过 */
.doc-md :deep(.doc-callout) {
  margin: 10px 0;
  padding: 9px 12px;
  border-radius: 8px;
  border-left: 3px solid var(--d-accent);
  background: var(--d-btn-bg);
}
.doc-md :deep(.doc-callout.is-pit) { border-left-color: var(--d-pit); background: var(--d-pit-bg) }
.doc-md :deep(.doc-callout.is-warn) { border-left-color: var(--d-warn); background: var(--d-warn-bg) }
.doc-md :deep(.doc-callout.is-tip) { border-left-color: var(--d-tip); background: var(--d-tip-bg) }
.doc-md :deep(.doc-callout.is-key) { border-left-color: var(--d-key); background: var(--d-key-bg) }
.doc-md :deep(.doc-callout p:first-child) { margin-top: 0 }
.doc-md :deep(.doc-callout p:last-child) { margin-bottom: 0 }

/* ------------------------------- 可运行代码块 ------------------------------ */
.doc-md :deep(.doc-play) {
  margin: 12px 0;
  border: 1px solid rgba(122, 162, 255, 0.2);
  border-radius: 9px;
  overflow: hidden;
  background: var(--d-slab);
}
.doc-md :deep(.doc-play-bar) {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-bottom: 1px solid rgba(122, 162, 255, 0.14);
  background: rgba(122, 162, 255, 0.07);
}
.doc-md :deep(.doc-play-tag) {
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(82, 214, 163, 0.16);
  color: #6fe3b7;
  font-size: 10.5px;
}
.doc-md :deep(.doc-play-hint) { flex: 1; color: var(--d-slab-dim); font-size: 11px }
.doc-md :deep(.doc-play-run), .doc-md :deep(.doc-play-reset) {
  padding: 3px 10px;
  border-radius: 5px;
  border: 1px solid rgba(82, 214, 163, 0.3);
  background: rgba(82, 214, 163, 0.14);
  color: #7ce9bd;
  font-size: 11.5px;
  cursor: pointer;
}
.doc-md :deep(.doc-play-reset) {
  border-color: rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.06);
  color: var(--d-slab-dim);
}
.doc-md :deep(.doc-play-body) { display: grid }
/* 跑起来之后裂成两栏；窗口窄时上下堆 */
.doc-md :deep(.doc-play.is-running .doc-play-body) { grid-template-columns: 1fr 1fr; gap: 1px; background: rgba(122, 162, 255, 0.14) }
.doc-md :deep(.doc-play-edit) {
  display: block;
  width: 100%;
  min-height: 190px;
  padding: 10px 12px;
  border: 0;
  background: var(--d-slab);
  color: var(--d-slab-fg);
  font-size: 12px;
  line-height: 1.65;
  font-family: 'Cascadia Code', Consolas, monospace;
  resize: vertical;
  outline: none;
}
.doc-md :deep(.doc-play-frame) { width: 100%; min-height: 190px; border: 0; background: #fff }
.doc-md :deep(.doc-play-boot) { display: none }
</style>