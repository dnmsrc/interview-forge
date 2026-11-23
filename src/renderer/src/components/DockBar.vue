<script setup lang="ts">
import { computed, inject } from 'vue'
import Icon from './Icon.vue'
import { DOCK_KEY, type DockKey } from '../composables/useDock'

/**
 * pane 标题栏右侧的「独立展示」控件。
 * 在版面里只露一枚图标（低频动作不该占地方）；飞出去之后才铺开
 * 铺满 / 全屏 / 收回三个键——那时候它就是个窗口，得有自己的窗口键。
 */
const props = defineProps<{ k: DockKey }>()
const injected = inject(DOCK_KEY)
if (!injected) throw new Error('DockBar 必须放在 useDock 的 provide 之下')
const d = injected

const st = computed(() => d.state[props.k])
const open = computed(() => !!st.value?.open)
const full = computed(() => d.full.value === props.k)
</script>

<template>
  <div class="dock-acts">
    <button
      v-if="!open" type="button" class="dock-btn" title="独立展示：拖标题移动、拖任意一边改宽高，可全屏"
      @click="d.open(k)"
    >
      <Icon name="external" :size="13" />
    </button>
    <template v-else>
      <button
        type="button" class="dock-btn" :class="{ on: st?.max }"
        :title="st?.max ? '还原到刚才的尺寸' : '铺满窗口（也可以双击标题栏）'"
        @click="d.toggleMax(k)"
      >
        <Icon :name="st?.max ? 'minimize' : 'maximize'" :size="13" />
      </button>
      <button
        type="button" class="dock-btn" :class="{ on: full }"
        :title="full ? '退出全屏（Esc）' : '全屏显示这一块'"
        @click="d.toggleFull(k)"
      >
        <Icon name="fullscreen" :size="13" />
      </button>
      <button type="button" class="dock-btn" title="收回原处（Esc）" @click="d.close(k)">
        <Icon name="close" :size="13" />
      </button>
    </template>
  </div>
</template>

<style scoped>
.dock-acts {
  flex: 0 0 auto; display: flex; align-items: center; gap: 1px;
  margin-left: 4px; padding-left: 6px; border-left: 1px solid var(--border);
}
.dock-btn {
  display: inline-flex; align-items: center; justify-content: center;
  width: 23px; height: 23px; padding: 0; border: 0; border-radius: 6px;
  background: none; color: var(--text-faint); cursor: pointer;
  transition: background-color var(--dur-fast), color var(--dur-fast);
}
.dock-btn:hover { background: var(--surface); color: var(--text) }
.dock-btn.on { color: var(--accent); background: color-mix(in oklab, var(--accent) 11%, transparent) }
</style>