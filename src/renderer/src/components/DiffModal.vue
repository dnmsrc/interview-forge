<script setup lang="ts">
/**
 * 「这一步该长什么样」的左右对比弹窗。
 *
 * 为什么是弹窗而不是内嵌面板：它要盖住编辑器和右栏才能一屏放下两份代码。
 * 内嵌的话人得在「我的代码」和「参考代码」之间滚动来回，而改代码的地方在左边，
 * 一滚就看不见右边。用户要的是「像 git 提交记录那样」，那种东西天生是全屏的。
 *
 * 左栏永远是「你现在的代码」，右栏是「这一步写完之后的样子」——
 * 顺序不能反：反了人第一眼看到的是答案，会先照抄，而不是先看自己差在哪。
 */
import { computed, ref } from 'vue'
import type { DiffRow } from '../lib/diff'

const props = defineProps<{
  open: boolean
  stepTitle: string
  rows: DiffRow[]
  /** 已看过答案：这次是回看，不是第一次揭晓 */
  reviewed?: boolean
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'apply'): void
  (e: 'jump', line: number): void
}>()

/** 只看差异：默认开，因为「差在哪几行」才是要看的，「其余 40 行一样」不用看 */
const onlyDiff = ref(false)
const rowsShown = computed(() => {
  if (!onlyDiff.value) return props.rows
  // 差异行上下各留两行上下文，否则改动的行孤零零地悬着，看不出来它在哪个函数里
  const keep = new Set<number>()
  props.rows.forEach((r, i) => {
    if (r.type === 'same') return
    for (let k = Math.max(0, i - 2); k <= Math.min(props.rows.length - 1, i + 2); k++) keep.add(k)
  })
  return props.rows.filter((_, i) => keep.has(i))
})

const stat = computed(() => {
  const mod = props.rows.filter((r) => r.type === 'mod').length
  const del = props.rows.filter((r) => r.type === 'del').length
  const add = props.rows.filter((r) => r.type === 'add').length
  return { mod, del, add }
})

function jump(row: DiffRow): void {
  const line = row.leftNo ?? row.rightNo
  if (line) emit('jump', line)
}
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="dm-mask" @click.self="emit('close')">
      <div class="dm-panel" role="dialog" aria-modal="true" :aria-label="`第 ${stepTitle} 步的对比`">
        <header class="dm-head">
          <div class="dm-title">
            <span class="dm-badge">这一步的正确写法</span>
            <h3>{{ stepTitle }}</h3>
          </div>
          <div class="dm-stat">
            <span v-if="stat.mod" class="dm-pill bad">改 {{ stat.mod }} 行</span>
            <span v-if="stat.del" class="dm-pill bad">删 {{ stat.del }} 行</span>
            <span v-if="stat.add" class="dm-pill ok">加 {{ stat.add }} 行</span>
            <span v-if="!stat.mod && !stat.del && !stat.add" class="dm-pill ok">只差空白</span>
          </div>
          <button type="button" class="dm-x" aria-label="关闭" @click="emit('close')">✕</button>
        </header>

        <div class="dm-cols-head">
          <span class="dm-col-h left">你的代码</span>
          <span class="dm-col-h right">这一步写完之后</span>
        </div>

        <div class="dm-body">
          <div
            v-for="(r, i) in rowsShown"
            :key="i"
            class="dm-row" :class="r.type"
            @click="jump(r)"
          >
            <span class="dm-gutter">{{ r.leftNo ?? '' }}</span>
            <span class="dm-code">{{ r.left ?? '' }}</span>
            <span class="dm-gutter">{{ r.rightNo ?? '' }}</span>
            <span class="dm-code">{{ r.right ?? '' }}</span>
          </div>
        </div>

        <footer class="dm-foot">
          <label class="dm-toggle">
            <input v-model="onlyDiff" type="checkbox" />
            <span>只看差异行</span>
          </label>
          <span class="grow" />
          <span v-if="reviewed" class="dm-note">这一步你之前看过答案，横幅上已标出</span>
          <button type="button" class="dm-btn ghost" @click="emit('close')">关掉，我自己改</button>
          <button type="button" class="dm-btn primary" @click="emit('apply')">整段填入编辑器</button>
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.dm-mask {
  position: fixed; inset: 0; z-index: 90;
  background: color-mix(in oklab, #000 42%, transparent);
  display: grid; place-items: center; padding: 24px;
}
.dm-panel {
  width: min(1180px, 94vw); height: min(84vh, 900px);
  display: flex; flex-direction: column;
  background: var(--bg-1, #fff); color: var(--text);
  border: 1px solid var(--line, #d8d8de); border-radius: 12px;
  box-shadow: 0 24px 64px color-mix(in oklab, #000 26%, transparent);
  overflow: hidden;
}
.dm-head {
  display: flex; align-items: center; gap: 10px;
  padding: 12px 14px; border-bottom: 1px solid var(--line, #e6e6ec);
}
.dm-title { display: flex; align-items: baseline; gap: 9px; min-width: 0 }
.dm-title h3 { margin: 0; font-size: 15px; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
.dm-badge {
  flex: 0 0 auto; font-size: 11px; font-weight: 700; padding: 2px 7px; border-radius: 999px;
  background: color-mix(in oklab, var(--accent) 14%, transparent); color: var(--accent);
}
.dm-stat { display: flex; gap: 6px; margin-left: auto }
.dm-pill { font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 999px }
.dm-pill.bad { background: color-mix(in oklab, var(--bad) 14%, transparent); color: var(--bad) }
.dm-pill.ok { background: color-mix(in oklab, var(--ok) 14%, transparent); color: var(--ok) }
.dm-x {
  margin-left: 6px; width: 26px; height: 26px; border-radius: 7px; cursor: pointer;
  border: 1px solid var(--line, #ddd); background: transparent; color: var(--text-2, #666);
}
.dm-cols-head {
  display: grid; grid-template-columns: 1fr 1fr; gap: 0;
  border-bottom: 1px solid var(--line, #eee);
  font-size: 11.5px; font-weight: 700; color: var(--text-2, #777);
}
.dm-col-h { padding: 6px 12px }
.dm-col-h.left { border-right: 1px solid var(--line, #eee) }
.dm-body { flex: 1; overflow: auto; font-family: var(--mono, ui-monospace, monospace); font-size: 12.5px; line-height: 1.65 }
.dm-row {
  display: grid; grid-template-columns: 44px 1fr 44px 1fr;
  cursor: pointer;
}
.dm-row:hover { background: color-mix(in oklab, var(--accent) 5%, transparent) }
.dm-row > :nth-child(2) { border-right: 1px solid var(--line, #f0f0f4) }
.dm-gutter {
  text-align: right; padding: 0 7px; color: var(--text-3, #aaa);
  user-select: none; font-variant-numeric: tabular-nums;
}
.dm-code { padding: 0 10px; white-space: pre-wrap; word-break: break-all }
.dm-row.same .dm-code { color: var(--text-2, #888) }
.dm-row.mod .dm-code:first-of-type { background: color-mix(in oklab, var(--bad) 12%, transparent) }
.dm-row.mod .dm-code:last-of-type { background: color-mix(in oklab, var(--ok) 12%, transparent) }
.dm-row.del .dm-code:first-of-type { background: color-mix(in oklab, var(--bad) 16%, transparent) }
.dm-row.add .dm-code:last-of-type { background: color-mix(in oklab, var(--ok) 16%, transparent) }
.dm-foot {
  display: flex; align-items: center; gap: 10px;
  padding: 10px 14px; border-top: 1px solid var(--line, #e6e6ec);
  background: var(--bg-2, #fafafa);
}
.dm-toggle { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--text-2, #666); cursor: pointer }
.dm-note { font-size: 11.5px; color: var(--warn, #a16207) }
.dm-btn {
  font-size: 12.5px; font-weight: 650; padding: 7px 14px; border-radius: 8px; cursor: pointer;
  border: 1px solid var(--line, #ddd); background: var(--bg-1, #fff); color: var(--text);
}
.dm-btn.ghost:hover { border-color: var(--accent) }
.dm-btn.primary { background: var(--accent); border-color: var(--accent); color: #fff }
.dm-btn.primary:hover { opacity: .9 }
.grow { flex: 1 }
</style>