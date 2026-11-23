<script setup lang="ts">
import { computed, inject } from 'vue'
import { DOCK_KEY, type DockKey, type ResizeEdge } from '../composables/useDock'

/**
 * 浮层四边 + 四角的缩放把手。只在「独立展示且没铺满」时存在：
 * 铺满和全屏的尺寸由窗口决定，再拖就是跟浏览器较劲。
 */
const props = defineProps<{ k: DockKey }>()
const injected = inject(DOCK_KEY)
if (!injected) throw new Error('DockHandles 必须放在 useDock 的 provide 之下')
const d = injected

const EDGES: ResizeEdge[] = ['n', 'e', 's', 'w', 'ne', 'nw', 'se', 'sw']

const st = computed(() => d.state[props.k])
const show = computed(() => !!st.value?.open && !st.value.max && d.full.value !== props.k)
</script>

<template>
  <template v-if="show">
    <div
      v-for="e in EDGES" :key="e" class="rz" :class="e" :aria-hidden="true"
      @pointerdown.prevent="d.beginResize(k, e, $event)"
    />
  </template>
</template>

<style scoped>
.rz { position: absolute; z-index: 20; touch-action: none }
.rz.n { top: 0; left: 14px; right: 14px; height: 8px; cursor: ns-resize }
.rz.s { bottom: 0; left: 14px; right: 14px; height: 8px; cursor: ns-resize }
.rz.w { left: 0; top: 14px; bottom: 14px; width: 8px; cursor: ew-resize }
.rz.e { right: 0; top: 14px; bottom: 14px; width: 8px; cursor: ew-resize }
/* 四角比 12px 圆角更靠内：圆角把最外侧那几个像素裁掉了，把手放正中能抓 */
.rz.nw { top: 0; left: 0; width: 18px; height: 18px; cursor: nwse-resize }
.rz.ne { top: 0; right: 0; width: 18px; height: 18px; cursor: nesw-resize }
.rz.sw { bottom: 0; left: 0; width: 18px; height: 18px; cursor: nesw-resize }
.rz.se { bottom: 0; right: 0; width: 18px; height: 18px; cursor: nwse-resize }
.rz:hover { background: color-mix(in oklab, var(--accent) 50%, transparent) }
.rz.nw:hover, .rz.ne:hover, .rz.sw:hover, .rz.se:hover { border-radius: 6px }
</style>