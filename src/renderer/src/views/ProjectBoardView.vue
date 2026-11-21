<script setup lang="ts">
import { computed, onActivated, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '../components/Icon.vue'
import { dialog, toast } from '../lib/ui'
import { ipc } from '../lib/ipc'
import type { ProjectDetail, ProjectLevelCard } from '@shared/api'

/**
 * 关卡世界地图：一条蜿蜒的路把这一项目的所有关卡串起来，一屏看完，不出现页面滚动条。
 *
 * 为什么不是网格／长列表：
 * 关卡天然有先后顺序（后一关要前一关通关才解锁），网格把「顺序」表达成了「阅读顺序」，
 * 一眼看不出我走到哪、下一站是哪、还有多少路。地图把这三件事画成同一条线：
 *   走过的路是实线，正在走的那段是虚线，没解锁的是更淡的虚线。
 * 一屏放得下是因为这是「单个项目」的地图：现在最长 9 关（mini-vue），3 行 3 列足够。
 * 项目再多也不会撑破一屏——行数按 ceil(关数/3) 长，节点尺寸随之收小，纵轴固定 0~100%。
 *
 * 点节点不进工作台，而是先进「关卡情报」（/guide）：
 * 打游戏不会在没看 boss 机制、没备好装备时就直接开打。情报页能看这一关要什么前置知识、
 * 几个检查点、攻略怎么写；锁定关也允许看——查攻略本来就不该被锁。
 */
const route = useRoute()
const router = useRouter()
const projectId = computed(() => String(route.params.projectId ?? ''))

const detail = ref<ProjectDetail | null>(null)
const loading = ref(true)
const error = ref('')
const loaded = ref(false)
const resetting = ref(false)

const levels = computed(() => detail.value?.levels ?? [])
const doneCount = computed(() => detail.value?.doneCount ?? 0)
const todoCount = computed(() => Math.max(0, levels.value.length - doneCount.value))
/** 有草稿也算「开始过」：只看通关数会让「写了一半就退出」的人点不到重做 */
const hasAnyProgress = computed(() => levels.value.some((l) => l.done || l.attempts > 0))
const pct = computed(() => {
  const d = detail.value
  return d && d.levelCount ? Math.round((d.doneCount / d.levelCount) * 100) : 0
})

async function load(silent = false) {
  // 离开地图（回列表/首页）时 projectId 变空：那不是加载失败
  if (!projectId.value) {
    loading.value = false
    return
  }
  if (!silent) loading.value = true
  error.value = ''
  try {
    detail.value = await ipc.project.detail(projectId.value)
    loaded.value = true
  } catch (e: unknown) {
    if (!silent) {
      error.value = e instanceof Error ? e.message : String(e)
      toast.err(`项目加载失败：${error.value}`)
    }
  } finally {
    if (!silent) loading.value = false
  }
}

function back() {
  void router.push('/projects')
}

function retryLoad() {
  void load()
}

/** 点节点 → 情报页。锁定关也进得去：情报页会说明「先过第 N 关」，但攻略照看不误。 */
function openGuid(lv: ProjectLevelCard) {
  void router.push(`/projects/${projectId.value}/${lv.id}/guide`)
}

/** 从零重做是不可逆的（草稿也会清），必须先二次确认并说清保留了哪些东西 */
function resetAll() {
  if (!detail.value || resetting.value) return
  dialog.warning({
    title: '从零重做这个项目？',
    content: '所有关卡的通关状态、草稿和解锁进度都会被清空，从第 1 关重新开始。已获得的 XP 不回收。',
    positiveText: '从零重做',
    negativeText: '取消',
    type: 'warning',
    onPositiveClick: async () => {
      resetting.value = true
      try {
        await ipc.project.resetAll(projectId.value)
        toast.ok('已重置，从第 1 关重新开始')
        await load(true)
      } catch (e: unknown) {
        toast.err(e instanceof Error ? e.message : String(e))
      } finally {
        resetting.value = false
      }
    }
  })
}

/* ---------------- 地图布局 ---------------- */

type NodeState = 'done' | 'current' | 'locked'
interface Placed {
  lv: ProjectLevelCard
  x: number
  y: number
  state: NodeState
}

/**
 * 蛇形路径：第 0 行从左往右，第 1 行从右往左，交替。
 * 这种走法在视觉上把「换行」画成一条往回拐的路，人才知道顺着哪头走。
 *
 * 每行放 ceil(关数/行数) 个；末行不满时水平居中，避免「走到行尾突然没路」的错觉。
 */
const placed = computed<Placed[]>(() => {
  const list = levels.value
  const n = list.length
  if (!n) return []
  const rows = n <= 3 ? 1 : n <= 6 ? 2 : Math.ceil(n / 3)
  const per = Math.ceil(n / rows)
  const y0 = 18
  const y1 = 76
  // 轻微起伏：笔直的行列像表格，不像地图。幅度控制在 2.5% 内，路径仍然顺
  const jitterY = [0, -2.4, 1.8, -1.4, 2.2, -0.8]
  const jitterX = [0, 1.2, -1.4, 0.6, -0.6, 1.4]
  const out: Placed[] = []
  for (let r = 0; r < rows; r++) {
    const row = list.slice(r * per, (r + 1) * per)
    const k = row.length
    if (!k) continue
    const y = rows === 1 ? 50 : y0 + ((y1 - y0) * r) / (rows - 1)
    // 不满的行整体居中，而不是贴着左边留一块空
    const span = k / per
    const start = (1 - span) / 2
    row.forEach((lv, j) => {
      const slot = start + (j + 0.5) / per
      const x = r % 2 === 0 ? slot * 100 : (1 - slot) * 100
      const i = r * per + j
      out.push({
        lv,
        x: x + jitterX[i % jitterX.length],
        y: y + jitterY[i % jitterY.length],
        state: lv.done ? 'done' : lv.unlocked ? 'current' : 'locked'
      })
    })
  }
  return out
})

/** 地图坐标系：宽 1000 / 高 600 的虚拟画布，节点坐标按百分比换算。 */
const W = 1000
const H = 600

function segD(a: Placed, b: Placed): string {
  const ax = (a.x / 100) * W
  const ay = (a.y / 100) * H
  const bx = (b.x / 100) * W
  const by = (b.y / 100) * H
  const dx = bx - ax
  const dy = by - ay
  // 控制点只沿 x 方向拉，y 上给一点缓冲：同行时近似直线，换行时是平滑的 S 弯
  return `M ${ax.toFixed(1)} ${ay.toFixed(1)} C ${(ax + dx * 0.42).toFixed(1)} ${(ay + dy * 0.12).toFixed(1)} ${(ax + dx * 0.58).toFixed(1)} ${(by - dy * 0.12).toFixed(1)} ${bx.toFixed(1)} ${by.toFixed(1)}`
}

/** 整条路：把所有分段首尾相接成一条 d，用来铺「路基」 */
const roadD = computed(() => {
  const p = placed.value
  if (p.length < 2) return ''
  let d = segD(p[0], p[1])
  for (let i = 2; i < p.length; i++) {
    d += ' ' + segD(p[i - 1], p[i]).replace(/^M [\d.]+ [\d.]+ /, '')
  }
  return d
})

/**
 * 分段：一段路的状态看「它的起点」。
 * 起点已通关 = 走过了；起点是我现在要打的 = 正在走的最后一段；其余还没解锁。
 */
const segs = computed(() => {
  const p = placed.value
  const out: { d: string; state: NodeState }[] = []
  for (let i = 0; i < p.length - 1; i++) {
    out.push({ d: segD(p[i], p[i + 1]), state: p[i].state })
  }
  return out
})

/* ---------------- 筛选（变暗而不是消失） ---------------- */

type Filter = 'all' | 'todo' | 'done'
const filter = ref<Filter>('all')

function dimmed(state: NodeState): boolean {
  if (filter.value === 'done') return state !== 'done'
  if (filter.value === 'todo') return state === 'done'
  return false
}

onMounted(() => { void load() })
// 从工作台通关后返回地图：KeepAlive 复用了旧实例，必须重新拉一次进度
onActivated(() => { if (loaded.value) void load(true) })
</script>

<template>
  <div class="world-page">
    <div v-if="loading" class="card sk-card">
      <div class="skeleton sk-line" style="width:30%" />
      <div class="skeleton sk-line" style="width:64%;margin-top:10px" />
      <div class="skeleton sk-block" style="margin-top:18px;height:180px" />
    </div>

    <div v-else-if="error || !detail" class="empty card error">
      <span class="ic"><Icon name="alert" :size="26" /></span>
      <span class="t">这个项目打不开</span>
      <span class="d">{{ error || '项目不存在，可能内容文件被移走了。' }}</span>
      <span class="cta">
        <button class="btn" @click="retryLoad"><Icon name="refresh" :size="14" /> 重试</button>
        <button class="btn ghost" @click="back"><Icon name="arrowLeft" :size="14" /> 回项目列表</button>
      </span>
    </div>

    <template v-else>
      <!-- ===== 顶部 HUD：常驻，不随地图滚（地图本身也不滚） ===== -->
      <header class="hud">
        <button class="hud-back" type="button" title="回项目列表" @click="back">
          <Icon name="arrowLeft" :size="15" />
          <span>项目列表</span>
        </button>
        <span class="hud-emoji" aria-hidden="true">{{ detail.emoji }}</span>
        <div class="hud-title">
          <div class="hud-titlerow">
            <h1>{{ detail.title }}</h1>
            <span v-if="detail.finished" class="pill ok"><Icon name="trophy" :size="11" /> 全部通关</span>
          </div>
          <p class="hud-tagline">{{ detail.tagline }}</p>
        </div>
        <span v-for="s in detail.stack" :key="s" class="pill lock hud-stack">{{ s }}</span>

        <div class="hud-progress">
          <div class="hud-prog-num">
            <b class="num">{{ doneCount }}</b><span class="faint num">/ {{ detail.levelCount }} 关</span>
          </div>
          <div class="bar accent"><i :style="{ width: `${pct}%` }" /></div>
        </div>

        <div class="seg hud-seg" role="tablist" aria-label="筛选关卡">
          <button type="button" :class="{ on: filter === 'all' }" @click="filter = 'all'">
            全部 <span class="n">{{ levels.length }}</span>
          </button>
          <button type="button" :class="{ on: filter === 'todo' }" @click="filter = 'todo'">
            没做 <span class="n">{{ todoCount }}</span>
          </button>
          <button type="button" :class="{ on: filter === 'done' }" @click="filter = 'done'">
            已通关 <span class="n">{{ doneCount }}</span>
          </button>
        </div>

        <button
          class="icon-btn hud-reset" type="button"
          :disabled="resetting || !hasAnyProgress"
          :title="hasAnyProgress ? '清空这个项目全部关卡的通关状态与草稿，从第 1 关重新开始' : '这个项目还没开始，不用重做'"
          @click="resetAll"
        >
          <Icon name="refresh" :size="15" />
        </button>
      </header>

      <!-- ===== 地图 ===== -->
      <main class="world">
        <div class="world-sky" aria-hidden="true" />

        <svg class="routes" :viewBox="`0 0 ${W} ${H}`" preserveAspectRatio="none" aria-hidden="true">
          <path v-if="roadD" :d="roadD" class="road" />
          <path
            v-for="(s, i) in segs" :key="i" :d="s.d"
            class="seg" :class="[s.state, { dim: dimmed(s.state) }]"
          />
        </svg>

        <!-- 起点 / 终点地标：地图要有「从哪出发、到哪算完」 -->
        <span
          v-if="placed.length" class="landmark start" aria-hidden="true"
          :style="{ left: Math.max(6, placed[0].x - 11) + '%', top: Math.max(5, placed[0].y - 12) + '%' }"
        >
          <Icon name="flag" :size="13" />
          <em>起点</em>
        </span>
        <span
          v-if="detail.finished && placed.length" class="landmark end done" aria-hidden="true"
          :style="{ left: Math.min(90, placed[placed.length - 1].x + 11) + '%', top: Math.max(5, placed[placed.length - 1].y - 12) + '%' }"
        >
          <Icon name="trophy" :size="13" />
          <em>通关</em>
        </span>
        <button
          v-for="p in placed" :key="p.lv.id"
          type="button"
          class="node" :class="[p.state, { dim: dimmed(p.state) }]"
          :style="{ left: p.x + '%', top: p.y + '%' }"
          :aria-label="`${p.lv.title}：${p.state === 'done' ? '已通关，点开看情报' : p.state === 'current' ? '现在这一关，点开看情报' : '未解锁，也可以先看情报'}`"
          @click="openGuid(p.lv)"
        >
          <span class="node-halo" aria-hidden="true" />
          <span class="node-disc">
            <span class="node-emoji" aria-hidden="true">{{ p.lv.emoji }}</span>
            <span class="node-state" aria-hidden="true">
              <Icon v-if="p.state === 'done'" name="check" :size="12" />
              <Icon v-else-if="p.state === 'locked'" name="lock" :size="11" />
              <Icon v-else name="play" :size="11" />
            </span>
          </span>
          <span class="node-no num">{{ p.lv.index + 1 }}</span>
          <span class="node-body">
            <span class="node-label">{{ p.lv.title }}</span>
            <span class="node-meta">
              <span class="num">{{ p.lv.xp }} XP</span>
              <span class="dot" aria-hidden="true">·</span>
              <span class="num">{{ p.lv.caseCount }}</span> 检查点
            </span>
          </span>
          <span v-if="p.state === 'current'" class="node-now">现在做这一关</span>
        </button>

        </main>

      <!-- 图例与提示放在地图之外：地图里每一平方都要留给路和关卡 -->
      <footer class="world-foot">
        <div class="wl-legend" aria-hidden="true">
          <span><i class="lg done" /> 已通关</span>
          <span><i class="lg current" /> 现在</span>
          <span><i class="lg locked" /> 未解锁</span>
        </div>
        <span class="grow" />
        <span class="world-hint">点任意关卡看情报 · 锁定关也能先查攻略</span>
      </footer>
    </template>
  </div>
</template>

<style scoped>
/* 整页占满、内部不滚：地图要一屏看完，出现滚动条就等于「世界比窗口大」*/
.world-page {
  flex: 1; min-height: 0; overflow: hidden;
  display: grid; grid-template-rows: auto minmax(0, 1fr) auto;
  gap: var(--sp-2);
  padding: var(--sp-4) var(--sp-5) var(--sp-4);
  background: var(--bg);
}
.sk-card { align-self: start; display: block; width: min(720px, 100%) }
.world-page > .empty { align-self: center; justify-self: center }

/* ---------------- HUD ---------------- */
.hud {
  display: flex; align-items: center; gap: var(--sp-3);
  padding: var(--sp-2) var(--sp-3);
  background: var(--surface); border: 1px solid var(--border); border-radius: var(--r-lg);
  box-shadow: var(--sh-1);
  min-height: 58px;
}
.hud-back {
  display: inline-flex; align-items: center; gap: 5px; flex: 0 0 auto;
  padding: 6px 10px 6px 8px; border-radius: var(--r-md);
  border: 1px solid var(--border); background: var(--surface-2); color: var(--text-dim);
  font: inherit; font-size: var(--fs-sm); cursor: pointer;
  transition: color var(--dur-fast), border-color var(--dur-fast), background-color var(--dur-fast);
}
.hud-back:hover { color: var(--text); border-color: color-mix(in oklab, var(--accent) 35%, var(--border)); background: var(--surface) }
.hud-emoji {
  width: 40px; height: 40px; flex: 0 0 40px;
  display: grid; place-content: center; font-size: 21px; line-height: 1;
  border-radius: var(--r-md);
  background: color-mix(in oklab, var(--accent) 9%, var(--surface-2));
  border: 1px solid var(--border);
}
.hud-title { min-width: 0; display: grid; gap: 1px; flex: 1 1 auto }
.hud-titlerow { display: flex; align-items: center; gap: var(--sp-2); min-width: 0 }
.hud-title h1 {
  margin: 0; font-size: var(--fs-md); font-weight: 680; letter-spacing: -.015em;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.hud-tagline {
  margin: 0; font-size: var(--fs-xs); color: var(--text-faint);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.hud-stack { flex: 0 0 auto }
.hud-progress { flex: 0 0 116px; display: grid; gap: 4px; margin-left: var(--sp-2) }
.hud-prog-num { display: flex; align-items: baseline; gap: 4px; font-size: var(--fs-xs); color: var(--text-dim) }
.hud-prog-num b { font-size: var(--fs-md); color: var(--text) }
.hud-progress .bar { height: 6px }
.hud-seg { flex: 0 0 auto }
.seg { display: inline-flex; gap: 2px; padding: 3px; background: var(--surface-2); border: 1px solid var(--border); border-radius: var(--r-pill) }
.seg button {
  border: 0; background: transparent; font: inherit; font-size: var(--fs-xs); color: var(--text-dim);
  padding: 4px 9px; border-radius: var(--r-pill); cursor: pointer;
  display: inline-flex; align-items: center; gap: 4px;
  transition: background-color var(--dur-fast), color var(--dur-fast);
}
.seg button:hover { color: var(--text) }
.seg button.on { background: var(--surface); color: var(--text); box-shadow: var(--sh-1); font-weight: 620 }
.seg .n { color: var(--text-faint); font-variant-numeric: tabular-nums }
.seg button.on .n { color: var(--accent-2) }
.hud-reset { flex: 0 0 auto; color: var(--bad); border-color: color-mix(in oklab, var(--bad) 26%, var(--border)) }
.hud-reset:hover:not(:disabled) { background: color-mix(in oklab, var(--bad) 8%, transparent); border-color: var(--bad) }
.hud-reset:disabled { color: var(--text-faint); border-color: var(--border) }

/* ---------------- 地图画布 ---------------- */
.world {
  position: relative; min-height: 0; overflow: hidden;
  border: 1px solid var(--border); border-radius: var(--r-xl);
  background:
    radial-gradient(circle at 14% 20%, color-mix(in oklab, var(--accent) 9%, transparent), transparent 46%),
    radial-gradient(circle at 86% 76%, color-mix(in oklab, var(--purple) 10%, transparent), transparent 44%),
    radial-gradient(circle at 58% 8%, color-mix(in oklab, var(--cyan) 7%, transparent), transparent 40%),
    linear-gradient(180deg, var(--surface-2), var(--surface));
  box-shadow: var(--sh-1);
  isolation: isolate;
}
/* 点阵网格 + 边缘淡出：给「地图纸」的质感，又不抢节点 */
.world::before {
  content: ''; position: absolute; inset: 0; z-index: 0; pointer-events: none;
  background-image: radial-gradient(color-mix(in oklab, var(--border-2) 62%, transparent) 1px, transparent 1px);
  background-size: 24px 24px;
  mask-image: radial-gradient(ellipse at center, #000 30%, transparent 78%);
  opacity: .5;
}
.world-sky {
  position: absolute; inset: 0; z-index: 0; pointer-events: none;
  background:
    radial-gradient(ellipse 60% 34% at 50% 108%, color-mix(in oklab, var(--accent) 7%, transparent), transparent 70%),
    radial-gradient(ellipse 44% 26% at 50% -8%, var(--world-fog), transparent 72%);
}

/* 路线层：非等比拉伸时用 non-scaling-stroke 保住线宽 */
.routes { position: absolute; inset: 0; width: 100%; height: 100%; z-index: 1; overflow: visible }
.road {
  fill: none; stroke: color-mix(in oklab, var(--surface-3) 92%, transparent);
  stroke-width: 26; stroke-linecap: round; stroke-linejoin: round;
  vector-effect: non-scaling-stroke;
}
.seg {
  fill: none; stroke-width: 5; stroke-linecap: round;
  vector-effect: non-scaling-stroke;
  transition: opacity var(--dur-fast);
}
.seg.done { stroke: color-mix(in oklab, var(--ok) 62%, transparent); stroke-width: 6; filter: drop-shadow(0 0 4px color-mix(in oklab, var(--ok) 35%, transparent)) }
.seg.current { stroke: var(--accent); stroke-dasharray: 2 11; stroke-width: 6 }
.seg.locked { stroke: color-mix(in oklab, var(--text-faint) 40%, transparent); stroke-dasharray: 2 13; stroke-width: 4 }
.seg.dim { opacity: .12 }

/* ---------------- 关卡节点 ---------------- */
.node {
  --node: 66px;
  position: absolute; z-index: 3;
  /* 定位锚点是「圆盘中心」：left 落在 x%，translate 拉回半宽，margin-top 抵掉圆盘半径。
     这样路径线正好穿过圆盘中心，标签挂在下面，不参与对齐计算。 */
  width: 176px; translate: -50% 0;
  margin-top: calc(var(--node) / -2);
  display: grid; justify-items: center; gap: 5px;
  padding: 0; border: 0; background: transparent;
  font: inherit; color: var(--text); cursor: pointer;
  transition: opacity var(--dur), filter var(--dur);
}
.node.dim { opacity: .26; filter: saturate(.35) }
.node-disc {
  position: relative;
  width: var(--node); height: var(--node);
  display: grid; place-content: center;
  border-radius: 50%;
  background: var(--surface);
  border: 2px solid var(--border-2);
  box-shadow: var(--sh-2);
  transition: transform var(--dur) var(--ease-out), border-color var(--dur-fast), box-shadow var(--dur-fast);
}
.node-emoji { font-size: calc(var(--node) * .42); line-height: 1 }
.node-state {
  position: absolute; right: -3px; bottom: -3px;
  width: 22px; height: 22px; display: grid; place-content: center;
  border-radius: 50%;
  background: var(--surface); color: var(--text-faint);
  border: 1px solid var(--border-2);
  box-shadow: var(--sh-1);
}

.node.done .node-disc {
  border-color: color-mix(in oklab, var(--ok) 55%, var(--border));
  background: color-mix(in oklab, var(--ok) 8%, var(--surface));
  box-shadow: 0 0 0 4px color-mix(in oklab, var(--ok) 10%, transparent), var(--sh-2);
}
.node.done .node-state { color: var(--ok); border-color: color-mix(in oklab, var(--ok) 40%, var(--border)); background: color-mix(in oklab, var(--ok) 12%, var(--surface)) }

.node.current .node-disc {
  border-color: var(--accent);
  background: color-mix(in oklab, var(--accent) 12%, var(--surface));
  box-shadow: 0 0 0 5px color-mix(in oklab, var(--accent) 14%, transparent), var(--sh-3);
}
.node.current .node-state { color: var(--accent-2); border-color: var(--accent); background: color-mix(in oklab, var(--accent) 14%, var(--surface)) }

.node.locked .node-disc {
  border-color: var(--border-2); border-style: dashed;
  background: color-mix(in oklab, var(--surface-3) 55%, var(--surface));
  box-shadow: none;
}
.node.locked .node-emoji { opacity: .5; filter: grayscale(1) }
.node.locked .node-state { color: var(--text-faint) }

/* 现在这一关：一圈呼吸的光环，是全图唯一的动效焦点 */
.node-halo {
  position: absolute; top: 0; left: 50%; translate: -50% 0;
  width: calc(var(--node) + 26px); height: calc(var(--node) + 26px);
  margin-top: -13px;
  border-radius: 50%;
  pointer-events: none;
  border: 1.5px solid transparent;
}
.node.current .node-halo {
  border-color: color-mix(in oklab, var(--accent) 45%, transparent);
  animation: halo 2.6s var(--ease-in-out) infinite;
}
@keyframes halo {
  0%, 100% { opacity: .5; scale: .96 }
  50% { opacity: 0; scale: 1.12 }
}
@media (prefers-reduced-motion: reduce) {
  .node.current .node-halo { animation: none; opacity: .5 }
}

.node:hover:not(.dim) .node-disc {
  transform: translateY(-2px) scale(1.06);
  border-color: var(--accent);
  box-shadow: 0 0 0 5px color-mix(in oklab, var(--accent) 13%, transparent), var(--sh-3);
}
.node:active:not(.dim) .node-disc { transform: scale(.98) }
.node:focus-visible { outline: 0 }
.node:focus-visible .node-disc { box-shadow: var(--ring), var(--sh-2) }

.node-no {
  position: absolute; top: -7px; left: calc(50% - var(--node) / 2 - 2px);
  width: 20px; height: 20px; display: grid; place-content: center;
  border-radius: 50%; background: var(--surface-3);
  font-size: var(--fs-xs); font-weight: 700; color: var(--text-dim);
  border: 1px solid var(--border);
}
.node.done .node-no { background: var(--ok); color: #fff; border-color: transparent }
.node.current .node-no { background: var(--accent); color: var(--on-accent); border-color: transparent }

.node-body { display: grid; gap: 1px; justify-items: center; max-width: 176px }
.node-label {
  font-size: var(--fs-sm); font-weight: 620; line-height: 1.32; text-align: center;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
  padding: 0 2px;
}
.node.done .node-label { color: var(--text) }
.node.locked .node-label { color: var(--text-faint); font-weight: 500 }
.node-meta { font-size: 10.5px; color: var(--text-faint); white-space: nowrap }
.node-meta .dot { opacity: .5; margin: 0 1px }
.node.current .node-meta { color: var(--accent-2) }

.node-now {
  font-size: 10.5px; font-weight: 650; color: var(--on-accent);
  padding: 1px 7px; border-radius: var(--r-pill);
  background: var(--accent);
  white-space: nowrap;
}

/* ---------------- 起终点地标 & 图例 ---------------- */
.landmark {
  position: absolute; z-index: 2; display: inline-flex; align-items: center; gap: 4px;
  translate: -50% -50%; white-space: nowrap;
  font-size: var(--fs-xs); font-weight: 650; letter-spacing: .04em;
  color: var(--text-faint); pointer-events: none;
}
.landmark em { font-style: normal }
.landmark.end.done { color: var(--ok) }

/* 页脚：图例 + 一句提示。地图里不再叠浮层，节点不会被挡住 */
.world-foot { display: flex; align-items: center; gap: var(--sp-3); padding: 0 var(--sp-2); min-height: 22px }
.wl-legend { display: inline-flex; align-items: center; gap: var(--sp-3); font-size: 10.5px; color: var(--text-faint) }
.wl-legend span { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap }
.wl-legend .lg { width: 8px; height: 8px; border-radius: 50%; display: inline-block }
.wl-legend .lg.done { background: color-mix(in oklab, var(--ok) 70%, transparent) }
.wl-legend .lg.current { background: var(--accent) }
.wl-legend .lg.locked { background: var(--border-2) }
.world-hint { font-size: 10.5px; color: var(--text-faint); white-space: nowrap }

/* ---------------- 响应式：窗口矮/窄时收节点，不产生滚动条 ---------------- */
@media (max-width: 980px) {
  .hud-stack { display: none }
  .hud-tagline { display: none }
}
@media (max-width: 760px) {
  .world-page { padding: var(--sp-3) }
  .hud { flex-wrap: wrap; min-height: 0 }
  .hud-progress { flex: 1 1 100%; margin-left: 0 }
  .hud-seg { order: 3 }
  .node { --node: 54px; width: 138px }
  .node-label { font-size: var(--fs-xs) }
  .node-meta { display: none }
  .world-hint { display: none }
  .landmark { display: none }
}
@media (max-height: 620px) {
  .node { --node: 52px; width: 130px }
  .node-meta { display: none }
  .node-label { font-size: var(--fs-xs) }
}
</style>