<script setup lang="ts">
/**
 * 卡住时的三档引导，一处定义、两处复用（「当前步红了」和「前面某步红了」）。
 *
 * 之前这段在模板里抄了两份，两处用的是不同的「失败次数」取值，
 * 结果一边永远不亮、一边提前亮。凡是「几档、每档给什么」这种约定，
 * 只能有一个地方说了算。
 *
 * 三档对应：
 *   1 次 —— 只给红字（那是正常试错，不该替他定位）
 *   2 次 —— 私教读码，把可能出错的行直接标在编辑器上（自动，不是等人点）
 *   3 次 —— 打开左右对比，这一步写完之后长什么样，差在哪几行
 */
import type { ProjectDiag } from '@shared/api'

const props = defineProps<{
  mode: 'text' | 'ai' | 'diff'
  fails: number
  coachAfter: number
  answerAfter: number
  busy: boolean
  diag: ProjectDiag | null
  err: string
}>()

const emit = defineEmits<{
  (e: 'request'): void
  (e: 'strong'): void
  (e: 'jump', line: number): void
  (e: 'open-diff'): void
}>()

const remain = () => Math.max(0, props.coachAfter - props.fails)
</script>

<template>
  <div class="coach">
    <!-- 第一档：告诉人「再卡一次会得到什么」。兜底不能被藏起来，否则没人知道它存在。 -->
    <p v-if="mode === 'text'" class="coach-soon">
      同一处再错 <b>{{ remain() }}</b> 次，私教会把可能出错的行直接标在编辑器上（琥珀色虚线，和运行时真红分开）。
    </p>

    <template v-else-if="mode === 'ai'">
      <button v-if="!diag && !busy" type="button" class="coach-btn" @click="emit('request')">
        让私教看这段代码错在哪一行
      </button>
      <p v-else-if="busy" class="coach-soon">
        <span class="coach-spin" aria-hidden="true" />私教正在读这段代码…
      </p>
      <div v-if="err" class="coach-err">
        <span>{{ err }}</span>
        <button type="button" class="coach-mini" @click="emit('request')">再试一次</button>
      </div>
      <div v-if="diag" class="coach-body">
        <div class="coach-head">
          私教读这段代码
          <span class="grow" />
          <span class="coach-meta">{{ diag.model }} · {{ (diag.ms / 1000).toFixed(1) }}s</span>
        </div>
        <p class="coach-note">
          琥珀色虚线是私教的推断，可能不准；红色才是运行时真的抛错的那一行。
        </p>
        <p v-if="diag.summary" class="coach-sum">{{ diag.summary }}</p>
        <div v-for="(h, i) in diag.hints" :key="i" class="coach-hint">
          <button type="button" class="coach-line" @click="emit('jump', h.line)">第 {{ h.line }} 行</button>
          <span>{{ h.text }}</span>
        </div>
        <p v-if="!diag.hints.length" class="coach-note">
          它没给出具体行号——这条结论对着红字看，别当成定位。
        </p>
        <div class="coach-acts">
          <button type="button" class="coach-mini" :disabled="busy" @click="emit('strong')">换云端重答</button>
        </div>
      </div>
    </template>

    <template v-else>
      <p class="coach-soon">
        已经错满 {{ answerAfter }} 次：左边这份是你写的，右边是这一步写完之后的样子，红的是要改的行。
      </p>
      <button type="button" class="coach-btn" @click="emit('open-diff')">再看一次左右对比</button>
    </template>
  </div>
</template>

<style scoped>
.coach { margin-top: 10px; display: grid; gap: 8px }
.coach-soon { margin: 0; font-size: 12px; color: var(--text-3, #888); display: flex; align-items: center; gap: 6px }
.coach-soon b { color: var(--text-2, #666) }
.coach-btn {
  justify-self: start; font-size: 12.5px; font-weight: 650; padding: 7px 13px; border-radius: 8px;
  border: 1px solid color-mix(in oklab, var(--accent) 45%, var(--line, #ddd));
  background: color-mix(in oklab, var(--accent) 9%, transparent); color: var(--accent); cursor: pointer;
}
.coach-btn:hover { background: color-mix(in oklab, var(--accent) 15%, transparent) }
.coach-spin {
  width: 11px; height: 11px; border-radius: 50%; display: inline-block;
  border: 2px solid color-mix(in oklab, var(--accent) 30%, transparent);
  border-top-color: var(--accent); animation: coach-rot .8s linear infinite;
}
@keyframes coach-rot { to { transform: rotate(360deg) } }
.coach-err {
  display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--bad);
}
.coach-body {
  border: 1px solid var(--line, #e6e6ec); border-radius: 9px; padding: 10px 11px;
  background: var(--bg-2, #fafafa);
}
.coach-head { display: flex; align-items: center; gap: 8px; font-size: 12px; font-weight: 700; color: var(--text) }
.coach-meta { font-size: 11px; font-weight: 400; color: var(--text-3, #999) }
.coach-note { margin: 6px 0 0; font-size: 11.5px; color: var(--text-3, #8a8a8a) }
.coach-sum { margin: 8px 0 6px; font-size: 12.5px; line-height: 1.6; color: var(--text) }
.coach-hint { display: flex; gap: 7px; align-items: baseline; margin-top: 5px; font-size: 12px; line-height: 1.55 }
.coach-line {
  flex: 0 0 auto; font-size: 11px; font-weight: 650; padding: 1px 7px; border-radius: 999px; cursor: pointer;
  border: 1px solid color-mix(in oklab, var(--warn, #a16207) 40%, transparent);
  background: color-mix(in oklab, var(--warn, #a16207) 12%, transparent);
  color: var(--warn, #a16207);
}
.coach-acts { display: flex; gap: 8px; margin-top: 9px }
.coach-mini {
  font-size: 11.5px; padding: 4px 10px; border-radius: 7px; cursor: pointer;
  border: 1px solid var(--line, #ddd); background: var(--bg-1, #fff); color: var(--text-2, #666);
}
.coach-mini:hover { border-color: var(--accent); color: var(--accent) }
.grow { flex: 1 }
</style>