<script setup lang="ts">
/**
 * 手写代码 · 筛选页。
 *
 * 这一页只回答一个问题：「有哪些可以从空白开始手写的题」。
 * 所以只有两件东西：一排大类筛选、以及每道题一张卡片。
 *
 * 标签是受控枚举（stack / topic 两级，见 shared/api.ts 的 HandWriteTag）：
 * 紫色是「哪个技术」（Vue、JavaScript），青色是「哪个主题」（响应式、调度）。
 * 两个维度都能拿来筛选，所以不许写成「Proxy 拦截与懒代理」这种只有作者自己看得懂的句子。
 *
 * 卡片可以点进去：一道题直接进工作台（空白编辑器 + bot 陪练）。
 * 没有关卡了，所以卡片底部量的是「花了多久、写没写成」，不是「我到第几关」。
 */
import { computed, onActivated, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import Icon from '../components/Icon.vue'
import { toast, DIFF_LABEL } from '../lib/ui'
import { ipc } from '../lib/ipc'
import type { HandWriteCard } from '@shared/api'

/** 大类顺序固定（与知识图谱、项目闯关同一套）：位置每次打开都一样才找得到 */
const DOMAINS = ['fe', 'be', 'cs', 'ai', 'eng'] as const
const DOMAIN_NAME: Record<string, string> = { fe: '前端', be: '后端', cs: '公共基础', ai: 'AI Agent', eng: '工程难题' }

const rows = ref<HandWriteCard[]>([])
const loading = ref(true)
const error = ref('')
const loaded = ref(false)
/** 'all' 或某个大类 */
const active = ref<string>('all')
const router = useRouter()

async function load() {
  loading.value = true
  error.value = ''
  try {
    rows.value = await ipc.handwrite.list()
    loaded.value = true
  } catch (e: unknown) {
    error.value = e instanceof Error ? e.message : String(e)
    toast.err(`手写题列表加载失败：${error.value}`)
  } finally {
    loading.value = false
  }
}

const countOf = (d: string) => rows.value.filter((r) => r.domain === d).length
const shown = computed(() => (active.value === 'all' ? rows.value : rows.value.filter((r) => r.domain === active.value)))

/** 难度配色：送分/常规是绿的，中档蓝、较难橙、压轴红 —— 与题库里的难度色一致 */
function diffClass(d: number) {
  return d >= 5 ? 'bad' : d === 4 ? 'warn' : d === 3 ? 'info' : 'ok'
}

/** 用时写法：一句话、不精确到秒——他是来看「我在这上面花了多久」的 */
function fmtTime(ms: number) {
  const min = Math.floor(ms / 60000)
  if (!ms) return '还没开始'
  if (min < 1) return '不到 1 分钟'
  if (min < 60) return `${min} 分钟`
  const h = Math.floor(min / 60)
  return `${h} 小时 ${min % 60} 分钟`
}

/**
 * 卡片底部那一行只回答「这道题我现在是什么状态」。
 * 不再有第几关/共几关——一道题就是一个工作台，衡量的是花了多久、写没写成。
 */
function statusText(c: HandWriteCard) {
  if (c.passedAt) return c.elapsedMs ? `写成了 · 共花 ${fmtTime(c.elapsedMs)}` : '写成了'
  return c.elapsedMs ? `写了 ${fmtTime(c.elapsedMs)}` : '还没开始'
}

/** 进这道题的工作台：一道题一个页面，没有关卡地图这一步 */
function open(c: HandWriteCard) {
  void router.push({ name: 'handwrite-work', params: { id: c.id } })
}

onMounted(() => { void load() })
// 从工作台回来时要能看见用时/写成的变化（KeepAlive 复用实例，onMounted 不再跑）
onActivated(() => { if (loaded.value) void load() })
</script>

<template>
  <div class="page page-narrow">
    <header class="page-head">
      <h1>手写代码</h1>
    </header>

    <div v-if="loading" class="card sk-card">
      <div class="skeleton sk-line" style="width:38%" />
      <div class="skeleton sk-block" style="margin-top:14px;height:120px" />
    </div>

    <div v-else-if="error" class="empty card error">
      <span class="ic"><Icon name="alert" :size="26" /></span>
      <span class="t">手写题列表没加载出来</span>
      <span class="d">{{ error }}</span>
      <span class="cta"><button class="btn" @click="load"><Icon name="refresh" :size="14" /> 重试</button></span>
    </div>

    <template v-else-if="rows.length">
      <!-- 筛选条：只分大类。空分类也留着，否则用户不知道「后端」这一类存在、只是还没题 -->
      <div class="hfilter">
        <div class="seg" role="tablist" aria-label="按大类筛选">
          <button type="button" :class="{ on: active === 'all' }" @click="active = 'all'">
            全部 <span class="n">{{ rows.length }}</span>
          </button>
          <button
            v-for="d in DOMAINS" :key="d" type="button"
            :class="{ on: active === d }" @click="active = d"
          >
            {{ DOMAIN_NAME[d] }} <span class="n">{{ countOf(d) }}</span>
          </button>
        </div>
        <span class="grow" />
        <span class="micro faint">{{ shown.length }} 道题</span>
      </div>

      <div v-if="shown.length" class="hlist">
        <article
          v-for="c in shown" :key="c.id"
          class="card hcard lift"
          tabindex="0" role="link"
          :aria-label="`打开「${c.title}」的工作台`"
          @click="open(c)"
          @keydown.enter.prevent="open(c)"
          @keydown.space.prevent="open(c)"
        >
          <div class="hcard-top">
            <div class="hmain">
              <h3 class="htitle">{{ c.title }}</h3>
              <p v-if="c.source" class="hsrc">出自 {{ c.source }}</p>
              <p class="htag">{{ c.tagline }}</p>
            </div>
            <span class="pill" :class="diffClass(c.difficulty)">{{ DIFF_LABEL[c.difficulty] || `难度 ${c.difficulty}` }}</span>
          </div>

          <!-- 标签两维度：紫=技术栈，青=主题。都能拿去筛，所以只用枚举值 -->
          <div v-if="c.tags.length" class="htags">
            <span
              v-for="t in c.tags.slice(0, 4)" :key="t.id"
              class="pill" :class="t.kind === 'stack' ? 'purple' : 'cyan'"
              :title="t.kind === 'stack' ? '技术栈' : '主题'"
            >{{ t.label }}</span>
            <span v-if="c.tags.length > 4" class="pill lock" :title="c.tags.slice(4).map((t) => t.label).join('、')">
              +{{ c.tags.length - 4 }}
            </span>
          </div>

          <div class="hprog">
            <span class="hstat" :class="{ ok: !!c.passedAt }">
              <Icon :name="c.passedAt ? 'check' : 'clock'" :size="13" />
              {{ statusText(c) }}
            </span>
            <Icon class="hgo" name="arrowRight" :size="14" />
          </div>
        </article>
      </div>

      <div v-else class="empty card">
        <span class="ic"><Icon name="code" :size="26" /></span>
        <span class="t">{{ DOMAIN_NAME[active] ?? '这一类' }}还没有手写题</span>
        <span class="d">现在只有前端一道。别的大类等题编出来再补，不在这里放半成品。</span>
        <span class="cta"><button class="btn ghost" @click="active = 'all'"><Icon name="layers" :size="14" /> 看全部</button></span>
      </div>
    </template>

    <div v-else class="empty card">
      <span class="ic"><Icon name="code" :size="26" /></span>
      <span class="t">还没有手写题</span>
      <span class="d">往 content/handwrite 目录放一个 json，重启应用后就会出现在这里。</span>
      <span class="cta"><button class="btn ghost" @click="load"><Icon name="refresh" :size="14" /> 重新检查</button></span>
    </div>
  </div>
</template>

<style scoped>
.sk-card { display: block }

/* ---------- 筛选条 ---------- */
.hfilter { display: flex; align-items: center; gap: var(--sp-3); flex-wrap: wrap }
.hfilter .seg { flex-wrap: wrap }

/* ---------- 卡片墙 ---------- */
.hlist { display: grid; grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); gap: var(--sp-3) }
.hcard { display: flex; flex-direction: column; gap: var(--sp-3); padding: var(--sp-4); cursor: pointer }
.hcard:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px }
.hcard-top { display: flex; align-items: flex-start; gap: var(--sp-3); min-width: 0 }
.hmain { min-width: 0; display: grid; gap: 4px; flex: 1 1 auto }
.htitle { margin: 0; font-size: var(--fs-base); font-weight: 650; letter-spacing: -.01em }
/* 「出自哪」比「写什么」更重要：先让人对上这是哪个系统的原理，再看细节 */
.hsrc { margin: 0; color: var(--accent); font-size: var(--fs-xs); font-weight: 550 }
.htag {
  margin: 0; color: var(--text-dim); font-size: var(--fs-xs); line-height: 1.55;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
.htags { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; min-height: 22px }
.hprog { display: flex; align-items: center; gap: var(--sp-2); margin-top: auto }
/* 状态行：用时/写成。写成了才是绿的，没写成不用颜色催他 */
.hstat { display: inline-flex; align-items: center; gap: 5px; font-size: var(--fs-xs); color: var(--text-dim) }
.hstat.ok { color: color-mix(in oklab, var(--ok) 78%, var(--text-dim)); font-weight: 550 }
.hprog .num { flex: 0 0 auto }
/* 右箭头只在 hover 时变亮：平时它是「这里能点」的静态提示，不抢进度数字的注意力 */
.hgo { flex: 0 0 auto; color: var(--text-faint); transition: color var(--dur-fast) var(--ease-out), transform var(--dur-fast) var(--ease-out) }
.hcard:hover .hgo { color: var(--accent); transform: translateX(2px) }

@media (max-width: 640px) {
  .hlist { grid-template-columns: minmax(0, 1fr) }
}
</style>