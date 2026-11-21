<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '../components/Icon.vue'
import KnowledgeDrawer from '../components/KnowledgeDrawer.vue'
import { toast, renderMd } from '../lib/ui'
import { ipc } from '../lib/ipc'
import { highlightCode } from '../lib/highlight'
import type { ProjectDetail, ProjectLevelCard, ProjectNodeRef } from '@shared/api'

/**
 * 关卡情报页（进关前的「作战简报」）。
 *
 * 为什么需要这一页：
 * 工作台一进去就是「当前这一步做什么」，前置知识、思维链、API 契约全折叠在左栏深处。
 * 但真正决定「这一关我能不能开打」的三件事——boss 是什么（目标与检查点）、
 * 我需要先会什么（前置知识点）、攻略怎么走（分步提示）——本该在动手之前就能看完。
 * 地图上点节点先进这里，而不是直接掉进编辑器，也就是打游戏先看任务简报再进本。
 *
 * 为什么锁定关卡也允许进：
 * 「查攻略」不该被锁。下一关要什么前置知识，正是现在该去补的；等通关才让看就晚了。
 * 页面上会如实说「第 N 关还没通关」，但不挡着人看内容。
 *
 * 布局：整页固定，只有右侧资料区内部滚动（细滚动条），顶部返回条永不随内容滚走。
 * 内容按 tab 分页而不是一条长滚动：一屏里能同时看到 boss 卡与当前主题，
 * 换 tab 比翻三段滚动条快，也不会出现「读了半屏才想起前置知识在更下面」。
 */
const route = useRoute()
const router = useRouter()
const projectId = computed(() => String(route.params.projectId ?? ''))
const levelId = computed(() => String(route.params.levelId ?? ''))

const detail = ref<ProjectDetail | null>(null)
const loading = ref(true)
const loadError = ref('')

const level = computed<ProjectLevelCard | null>(
  () => detail.value?.levels.find((l) => l.id === levelId.value) ?? null
)
const total = computed(() => detail.value?.levels.length ?? 0)
const prevLevel = computed(() => {
  const l = level.value
  if (!l) return null
  return detail.value?.levels[l.index - 1] ?? null
})
const nextLevel = computed(() => {
  const l = level.value
  if (!l) return null
  return detail.value?.levels[l.index + 1] ?? null
})

/** 与地图上同一套三态：已通关 / 现在能打 / 还没解锁 */
const state = computed<'done' | 'current' | 'locked'>(() => {
  const l = level.value
  if (!l) return 'locked'
  return l.done ? 'done' : l.unlocked ? 'current' : 'locked'
})

const stages = computed(() => level.value?.stages ?? [])
const staged = computed(() => stages.value.length > 0)
const prereq = computed(() => level.value?.prereq ?? [])
const nodeCards = computed(() => level.value?.nodeCards ?? [])
const api = computed(() => level.value?.api ?? [])
const hints = computed(() => level.value?.hints ?? [])
const steps = computed(() => level.value?.steps ?? [])
const thinking = computed(() => level.value?.thinking ?? [])

/** 已过步骤集合：左栏的进度刻度、敌情里的检查点清单都读它 */
const stageDone = computed(() => new Set(level.value?.stageDone ?? []))

/* ---------------- tab ---------------- */

type Tab = 'enemy' | 'prep' | 'play' | 'api'
const tab = ref<Tab>('enemy')

const tabs = computed(() => {
  const l = level.value
  if (!l) return []
  return [
    { id: 'enemy' as Tab, label: '敌情', icon: 'target', n: staged.value ? stages.value.reduce((s, x) => s + x.caseCount, 0) : l.caseCount },
    { id: 'prep' as Tab, label: '前置准备', icon: 'layers', n: nodeCards.value.length + prereq.value.length },
    { id: 'play' as Tab, label: '打法攻略', icon: 'route', n: staged.value ? stages.value.length : steps.value.length },
    { id: 'api' as Tab, label: '交付契约', icon: 'code', n: api.value.length }
  ].filter((t) => t.n > 0 || t.id === 'enemy')
})

/** 键盘左/右键切 tab：读资料时手不用离开键盘去点 */
function onKey(e: KeyboardEvent) {
  if (e.metaKey || e.ctrlKey || e.altKey) return
  if (e.key === 'Escape') { back(); return }
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
  const list = tabs.value
  const i = list.findIndex((t) => t.id === tab.value)
  if (i < 0) return
  const nextI = (i + (e.key === 'ArrowRight' ? 1 : -1) + list.length) % list.length
  tab.value = list[nextI].id
}

/* ---------------- 知识点抽屉 ---------------- */

const kbOpen = ref(false)
const kbNodeId = ref<string | null>(null)
const kbNodeTitle = ref<string | null>(null)

function openKnowledge(n: ProjectNodeRef) {
  kbNodeId.value = n.id
  kbNodeTitle.value = n.title
  kbOpen.value = true
}

/* ---------------- 数据 ---------------- */

async function load() {
  if (!projectId.value || !levelId.value) {
    loading.value = false
    return
  }
  loading.value = true
  loadError.value = ''
  try {
    detail.value = await ipc.project.detail(projectId.value)
  } catch (e: unknown) {
    loadError.value = e instanceof Error ? e.message : String(e)
    toast.err(`关卡情报加载失败：${loadError.value}`)
  } finally {
    loading.value = false
  }
}

function back() {
  void router.push(`/projects/${projectId.value}`)
}

function enterLevel() {
  const l = level.value
  if (!l || !l.unlocked) return
  void router.push(`/projects/${projectId.value}/${l.id}`)
}

function openOther(lv: ProjectLevelCard | null) {
  if (!lv) return
  void router.push(`/projects/${projectId.value}/${lv.id}/guide`)
}

const codeHtml = (s: string): string => highlightCode(s, 'js')

/** 检查点总数：分阶段关卡把每步的用例数加起来 */
const checkCount = computed(() =>
  staged.value ? stages.value.reduce((s, x) => s + x.caseCount, 0) : (level.value?.caseCount ?? 0)
)

onMounted(() => {
  void load()
  window.addEventListener('keydown', onKey)
})
onUnmounted(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <div class="guide-page">
    <!-- ===== 顶部条：常驻，不随内容滚动 ===== -->
    <header class="gbar">
      <button class="gbar-back" type="button" title="返回关卡地图（Esc）" @click="back">
        <Icon name="arrowLeft" :size="15" />
        <span>关卡地图</span>
        <kbd class="kbd">Esc</kbd>
      </button>
      <div class="gbar-crumb">
        <span class="gbar-emoji" aria-hidden="true">{{ detail?.emoji ?? '⚡' }}</span>
        <span class="gbar-proj">{{ detail?.title ?? '载入中…' }}</span>
        <span v-if="level" class="gbar-slash">/</span>
        <span v-if="level" class="gbar-lv num">第 {{ level.index + 1 }} 关</span>
      </div>
      <span class="grow" />
      <span v-if="level" class="pill" :class="state === 'done' ? 'ok' : state === 'current' ? 'info' : 'lock'">
        <Icon :name="state === 'done' ? 'check' : state === 'current' ? 'play' : 'lock'" :size="11" />
        {{ state === 'done' ? '已通关' : state === 'current' ? '现在这一关' : '未解锁' }}
      </span>
      <button class="btn ghost gbar-nb" type="button" :disabled="!prevLevel" title="上一关情报" @click="openOther(prevLevel)">
        <Icon name="arrowLeft" :size="13" />
      </button>
      <button class="btn ghost gbar-nb" type="button" :disabled="!nextLevel" title="下一关情报" @click="openOther(nextLevel)">
        <Icon name="arrowRight" :size="13" />
      </button>
      <button class="btn gbar-go" type="button" :disabled="!level?.unlocked" @click="enterLevel">
        {{ state === 'done' ? '回看这一关' : state === 'locked' ? '先过上一关' : '开始挑战' }}
        <Icon name="arrowRight" :size="14" />
      </button>
    </header>

    <div v-if="loading" class="gcenter">
      <div class="card sk-card">
        <div class="skeleton sk-line" style="width:36%" />
        <div class="skeleton sk-line" style="width:82%;margin-top:12px" />
        <div class="skeleton sk-block" style="margin-top:16px;height:220px" />
      </div>
    </div>

    <div v-else-if="loadError || !level" class="gcenter">
      <div class="empty card">
        <span class="ic"><Icon name="alert" :size="26" /></span>
        <span class="t">这一关的情报打不开</span>
        <span class="d">{{ loadError || '关卡不存在，可能内容文件已经更新。' }}</span>
        <span class="cta">
          <button class="btn" @click="load"><Icon name="refresh" :size="14" /> 重试</button>
          <button class="btn ghost" @click="back"><Icon name="arrowLeft" :size="14" /> 回关卡地图</button>
        </span>
      </div>
    </div>

    <div v-else class="gbody">
      <!-- ===== 左：BOSS 卡 ===== -->
      <aside class="brief" :class="state">
        <div class="boss">
          <div class="boss-ring" aria-hidden="true" />
          <div class="boss-disc">
            <span class="boss-emoji" aria-hidden="true">{{ level.emoji }}</span>
          </div>
          <span class="boss-no num">第 {{ level.index + 1 }} / {{ total }} 关</span>
        </div>

        <div class="boss-id">
          <span v-if="level.chapter" class="boss-chapter">
            <Icon name="layers" :size="11" /> {{ level.chapter.title }}
          </span>
          <h1>{{ level.title }}</h1>
        </div>

        <div class="boss-goal">
          <span class="cap"><Icon name="target" :size="12" /> 这一关要做到</span>
          <p>{{ level.goal }}</p>
        </div>

        <!-- 检查点刻度：一格 = 一个检查点，亮几格就是过到哪。比一句「共 6 个」好读 -->
        <div class="boss-track">
          <div class="track-head">
            <span class="cap">检查点</span>
            <span class="grow" />
            <b class="num">{{ checkCount }}</b>
          </div>
          <div class="track-cells">
            <template v-if="staged">
              <!-- 一格 = 一个检查点，按步骤分组：格子总数与上面那个数字对得上，
                   组内全亮 = 这一步过了。只画 3 格（每种一步一格）会和「检查点 6」互相矛盾。 -->
              <span
                v-for="st in stages" :key="st.n" class="cell-group"
                :title="`第 ${st.n} 步「${st.title}」·${st.caseCount} 个检查点`"
              >
                <i
                  v-for="k in Math.max(1, st.caseCount)" :key="k" class="cell"
                  :class="{ lit: stageDone.has(st.n) || level.done }"
                />
              </span>
            </template>
            <span v-else class="cell" :class="{ lit: level.done }" />
          </div>
          <div class="foot">
            <span v-if="level.done" class="ok-line"><Icon name="check" :size="11" /> 全部通过</span>
            <span v-else-if="staged" class="micro faint">已过 {{ stageDone.size }} / {{ stages.length }} 步</span>
            <span v-else class="micro faint">一次跑完全部检查点才算通关</span>
          </div>
        </div>

        <div class="boss-stats">
          <div class="bstat">
            <b class="num">{{ level.xp }}</b>
            <span>XP</span>
          </div>
          <div class="bstat">
            <b class="num">{{ staged ? stages.length : steps.length }}</b>
            <span>{{ staged ? '步' : 'TODO' }}</span>
          </div>
          <div class="bstat">
            <b class="num">{{ level.attempts }}</b>
            <span>尝试</span>
          </div>
        </div>

        <div class="boss-state">
          <template v-if="state === 'done'">
            <Icon name="check" :size="14" class="st-ic ok" />
            <span>这一关已经通过过。可以回看当时的代码，也能从头再做一遍。</span>
          </template>
          <template v-else-if="state === 'current'">
            <Icon name="zap" :size="14" class="st-ic ac" />
            <span>现在就打这一关。右边「前置准备」先过一遍，开打后不容易卡在第 2 步。</span>
          </template>
          <template v-else>
            <Icon name="lock" :size="14" class="st-ic dim" />
            <span>
              第 {{ level.index }} 关还没通关，这一关暂时打不开。攻略照看不误——
              前置知识可以先补起来。
            </span>
          </template>
        </div>

        <button v-if="nextLevel" type="button" class="next-peek" @click="openOther(nextLevel)">
          <span class="np-cap">下一关</span>
          <span class="np-title"><em aria-hidden="true">{{ nextLevel.emoji }}</em>{{ nextLevel.title }}</span>
          <Icon name="arrowRight" :size="13" class="np-go" />
        </button>

        <div class="boss-actions">
          <button class="btn primary wide" type="button" :disabled="!level.unlocked" @click="enterLevel">
            <Icon name="play" :size="14" />
            {{ state === 'done' ? '回看这一关' : state === 'locked' ? '通关上一关后解锁' : '开始挑战' }}
          </button>
          <button v-if="state === 'locked' && prevLevel" class="btn ghost wide" type="button" @click="openOther(prevLevel)">
            <Icon name="arrowLeft" :size="13" /> 先看第 {{ prevLevel.index + 1 }} 关
          </button>
        </div>
      </aside>

      <!-- ===== 右：资料区 ===== -->
      <section class="intel card">
        <nav class="tabs" role="tablist" aria-label="关卡资料">
          <button
            v-for="t in tabs" :key="t.id" type="button" class="tab" role="tab"
            :aria-selected="tab === t.id" :class="{ on: tab === t.id }"
            @click="tab = t.id"
          >
            <Icon :name="t.icon" :size="13" />
            <span>{{ t.label }}</span>
            <span class="n num">{{ t.n }}</span>
          </button>
          <span class="grow" />
          <span class="tab-hint micro faint">← → 切换</span>
        </nav>

        <div class="tabbody">
          <!-- ---------------- 敌情 ---------------- -->
          <template v-if="tab === 'enemy'">
            <section class="sec">
              <h3><Icon name="book" :size="13" /> 为什么做这一关</h3>
              <div v-if="level.why" class="md" v-html="renderMd(level.why)" />
              <p v-else class="faint">内容没有写「为什么」，直接看目标与检查点。</p>
            </section>

            <section class="sec">
              <h3><Icon name="target" :size="13" /> 检查点清单</h3>
              <ol v-if="staged" class="checks">
                <li v-for="st in stages" :key="st.n" :class="{ done: stageDone.has(st.n) || level.done }">
                  <span class="ch-n num">{{ st.n }}</span>
                  <div class="ch-main">
                    <b>{{ st.title }}</b>
                    <span class="ch-meta">{{ st.caseCount }} 个检查点</span>
                  </div>
                  <span class="ch-state">
                    <Icon v-if="stageDone.has(st.n) || level.done" name="check" :size="12" />
                    <span v-else class="micro faint">待过</span>
                  </span>
                </li>
              </ol>
              <p v-else class="checks-note">
                共 <b class="num">{{ checkCount }}</b> 个检查点，一次跑全绿才算通关。
                具体断言在本地跑，不在页面上公开——否则看一眼就抄完了。
              </p>
            </section>

            <section v-if="level.task" class="sec">
              <h3><Icon name="pen" :size="13" /> 交付什么</h3>
              <div class="md" v-html="renderMd(level.task)" />
            </section>
          </template>

          <!-- ---------------- 前置准备 ---------------- -->
          <template v-else-if="tab === 'prep'">
            <section class="sec">
              <h3><Icon name="brain" :size="13" /> 这一关讲透的知识点 <span class="sec-n">{{ nodeCards.length }}</span></h3>
              <p class="sec-desc">
                大类标签与知识图谱同一套字面量（Vue / JavaScript / 响应式…）。
                点任意一条打开知识讲解，看完再回来。
              </p>
              <div v-if="nodeCards.length" class="knodes">
                <button v-for="n in nodeCards" :key="n.id" type="button" class="knode" :title="`${n.title}（点开看讲解）`" @click="openKnowledge(n)">
                  <span class="knode-tags">
                    <em v-if="n.stackLabel" class="kt stack">{{ n.stackLabel }}</em>
                    <em v-if="n.topicLabel" class="kt topic">{{ n.topicLabel }}</em>
                  </span>
                  <span class="knode-title">{{ n.title }}</span>
                  <Icon name="chevron" :size="13" class="knode-go" />
                </button>
              </div>
              <p v-else class="faint">这一关还没有在内容里声明知识点（nodes）。</p>
            </section>

            <section class="sec">
              <h3><Icon name="layers" :size="13" /> 动手前先看懂这些 <span class="sec-n">{{ prereq.length }}</span></h3>
              <p class="sec-desc">不读完这几张卡，往往写不过第 2 步。它们不是知识点目录，是这一关的地基。</p>
              <div v-if="prereq.length" class="lessons">
                <article v-for="(p, i) in prereq" :key="i" class="lesson">
                  <h4 class="lesson-h"><span class="lesson-n num">{{ i + 1 }}</span>{{ p.title }}</h4>
                  <div class="md lesson-md" v-html="renderMd(p.md)" />
                </article>
              </div>
              <p v-else class="faint">这一关没有单列前置知识——直接看「打法攻略」即可。</p>
            </section>
          </template>

          <!-- ---------------- 打法攻略 ---------------- -->
          <template v-else-if="tab === 'play'">
            <section v-if="staged" class="sec">
              <h3><Icon name="route" :size="13" /> 分 {{ stages.length }} 步走</h3>
              <p class="sec-desc">
                每写完一步就能跑一次，绿了再进下一步。这里给的是「要做成什么样」，不是完整代码——
                完整代码要自己写出来才看得到。
              </p>
              <ol class="stage-list">
                <li v-for="st in stages" :key="st.n" :class="{ done: stageDone.has(st.n) || level.done }">
                  <span class="st-n num">{{ st.n }}</span>
                  <div class="st-main">
                    <div class="st-head">
                      <b>{{ st.title }}</b>
                      <span v-if="stageDone.has(st.n) || level.done" class="st-flag ok"><Icon name="check" :size="11" /> 已通过</span>
                      <span class="st-cases micro faint">{{ st.caseCount }} 检查点</span>
                    </div>
                    <p class="st-hint">{{ st.hint }}</p>
                    <details v-if="st.think" class="acc st-acc">
                      <summary>为什么要这么做</summary>
                      <div class="acc-body"><div class="md" v-html="renderMd(st.think)" /></div>
                    </details>
                    <details v-if="st.vocab.length" class="acc st-acc">
                      <summary>这一步要用的词（{{ st.vocab.length }}）</summary>
                      <div class="acc-body">
                        <div v-for="(v, k) in st.vocab" :key="k" class="vocab-item">
                          <h5>{{ v.term }}</h5>
                          <div class="md" v-html="renderMd(v.md)" />
                        </div>
                      </div>
                    </details>
                  </div>
                </li>
              </ol>
            </section>

            <section v-else-if="steps.length" class="sec">
              <h3><Icon name="route" :size="13" /> 分 {{ steps.length }} 步走</h3>
              <ol class="stage-list">
                <li v-for="(s, i) in steps" :key="s.todo">
                  <span class="st-n num">{{ i + 1 }}</span>
                  <div class="st-main">
                    <div class="st-head"><b>{{ s.title }}</b><span class="st-cases micro faint">{{ s.todo }}</span></div>
                    <p class="st-hint">{{ s.how }}</p>
                  </div>
                </li>
              </ol>
            </section>

            <section v-if="thinking.length" class="sec">
              <h3><Icon name="sparkles" :size="13" /> 我会怎么想这件事</h3>
              <p class="sec-desc">不是知识点，是动手前和动手时的判断顺序——为什么先做这步、为什么排除另一种写法。</p>
              <article v-for="(t, i) in thinking" :key="i" class="thought">
                <h4 class="thought-h"><span class="thought-n num">{{ i + 1 }}</span>{{ t.title }}</h4>
                <div class="md" v-html="renderMd(t.md)" />
              </article>
            </section>

            <section v-if="hints.length" class="sec">
              <h3><Icon name="alert" :size="13" /> 卡住时再看 <span class="sec-n">{{ hints.length }}</span></h3>
              <details v-for="(h, i) in hints" :key="i" class="acc hint-item">
                <summary>提示 {{ i + 1 }}</summary>
                <div class="acc-body hint-text">{{ h }}</div>
              </details>
            </section>

            <p v-if="!staged && !steps.length && !thinking.length && !hints.length" class="faint">
              这一关没有写攻略，进关后按左栏的当前步骤走。
            </p>
          </template>

          <!-- ---------------- 交付契约 ---------------- -->
          <template v-else-if="tab === 'api'">
            <section class="sec">
              <h3><Icon name="code" :size="13" /> 你要交付的东西长这样</h3>
              <p class="sec-desc">函数名、参数、返回值、调用示例——只写「写一个 reactive」不够。</p>
              <article v-for="a in api" :key="a.name" class="api">
                <div class="api-head">
                  <span class="api-name">{{ a.name }}</span>
                </div>
                <pre class="snippet"><code v-html="codeHtml(a.sig)" /></pre>
                <dl class="api-dl">
                  <dt>参数</dt><dd>{{ a.args }}</dd>
                  <dt>返回</dt><dd>{{ a.returns }}</dd>
                </dl>
                <div class="api-ex">
                  <span class="micro faint">调用起来是这样：</span>
                  <pre class="snippet"><code v-html="codeHtml(a.example)" /></pre>
                </div>
              </article>
              <p v-if="!api.length" class="faint">这一关没有写接口契约，检查点在测试里体现。</p>
            </section>
          </template>
        </div>
      </section>
    </div>

    <KnowledgeDrawer v-model:open="kbOpen" :node-id="kbNodeId" :node-title="kbNodeTitle" />
  </div>
</template>

<style scoped>
/* 整页固定高度：只有右侧资料区内部滚动，顶部条永远在 */
.guide-page {
  flex: 1; min-height: 0; overflow: hidden;
  display: grid; grid-template-rows: auto minmax(0, 1fr);
  background: var(--bg);
}
.gcenter { display: grid; place-items: center; align-content: center; padding: var(--sp-8) var(--sp-5) }
.gcenter .card { width: min(560px, 100%) }
.sk-card { display: block }

/* ---------------- 顶部条 ---------------- */
.gbar {
  display: flex; align-items: center; gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-4);
  min-height: 54px;
  background: var(--glass);
  backdrop-filter: blur(12px) saturate(1.3);
  border-bottom: 1px solid var(--border);
}
.gbar-back {
  display: inline-flex; align-items: center; gap: 6px; flex: 0 0 auto;
  padding: 5px 8px 5px 6px; margin-left: -4px;
  border: 1px solid transparent; border-radius: var(--r-md);
  background: transparent; color: var(--text-dim);
  font: inherit; font-size: var(--fs-sm); cursor: pointer;
  transition: color var(--dur-fast), background-color var(--dur-fast), border-color var(--dur-fast);
}
.gbar-back:hover { color: var(--text); background: var(--surface-2); border-color: var(--border) }
.gbar-back .kbd { margin-left: 2px }
.gbar-crumb { display: flex; align-items: center; gap: 6px; min-width: 0; color: var(--text-faint); font-size: var(--fs-sm) }
.gbar-emoji { font-size: 15px; line-height: 1 }
.gbar-proj { color: var(--text-dim); font-weight: 550; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 220px }
.gbar-slash { opacity: .5 }
.gbar-lv { color: var(--text); font-weight: 620 }
.gbar-nb { padding: 5px 7px }
.gbar-go {
  flex: 0 0 auto; margin-left: var(--sp-2);
  color: var(--accent-2); border-color: color-mix(in oklab, var(--accent) 38%, var(--border));
  background: color-mix(in oklab, var(--accent) 7%, var(--surface));
}
.gbar-go:hover:not(:disabled) { background: color-mix(in oklab, var(--accent) 13%, var(--surface)) }
.gbar-go:disabled { color: var(--text-faint); border-color: var(--border); background: var(--surface-2) }

/* ---------------- 两栏 ---------------- */
.gbody {
  min-height: 0;
  display: grid; grid-template-columns: minmax(300px, 360px) minmax(0, 1fr);
  gap: var(--sp-3);
  padding: var(--sp-3) var(--sp-4) var(--sp-4);
}

/* ---------------- 左：BOSS 卡 ---------------- */
.brief {
  position: relative; min-height: 0; overflow: hidden auto;
  display: flex; flex-direction: column; gap: var(--sp-3);
  padding: var(--sp-5) var(--sp-4) var(--sp-4);
  border: 1px solid var(--border); border-radius: var(--r-xl);
  background:
    radial-gradient(ellipse 120% 60% at 50% -10%, color-mix(in oklab, var(--accent) 12%, transparent), transparent 70%),
    linear-gradient(180deg, var(--surface), color-mix(in oklab, var(--surface-2) 55%, var(--surface)));
  box-shadow: var(--sh-1);
  scrollbar-width: none;
}
.brief::-webkit-scrollbar { width: 0; height: 0 }
.brief.done {
  background:
    radial-gradient(ellipse 120% 60% at 50% -10%, color-mix(in oklab, var(--ok) 11%, transparent), transparent 70%),
    linear-gradient(180deg, var(--surface), color-mix(in oklab, var(--surface-2) 55%, var(--surface)));
}
.brief.locked { background: linear-gradient(180deg, var(--surface), var(--surface-2)) }
.brief > * { min-width: 0; flex: 0 0 auto }

.boss { position: relative; display: grid; justify-items: center; gap: 8px; padding-top: 2px }
.boss-ring {
  position: absolute; top: -4px; left: 50%; translate: -50% 0;
  width: 108px; height: 108px; border-radius: 50%;
  border: 1px dashed color-mix(in oklab, var(--accent) 30%, transparent);
  opacity: .5;
}
.brief.current .boss-ring {
  border-style: solid;
  border-color: color-mix(in oklab, var(--accent) 45%, transparent);
  animation: spin 16s linear infinite;
  border-top-color: transparent; border-bottom-color: transparent;
}
.brief.done .boss-ring { border-color: color-mix(in oklab, var(--ok) 34%, transparent) }
@keyframes spin { to { rotate: 360deg } }
@media (prefers-reduced-motion: reduce) { .brief.current .boss-ring { animation: none } }

.boss-disc {
  width: 92px; height: 92px; display: grid; place-content: center;
  border-radius: 50%;
  border: 2px solid color-mix(in oklab, var(--accent) 34%, var(--border));
  background: color-mix(in oklab, var(--accent) 9%, var(--surface));
  box-shadow: var(--sh-2);
}
.brief.done .boss-disc { border-color: color-mix(in oklab, var(--ok) 45%, var(--border)); background: color-mix(in oklab, var(--ok) 9%, var(--surface)) }
.brief.locked .boss-disc { border-color: var(--border-2); border-style: dashed; background: var(--surface-2); box-shadow: none }
.brief.locked .boss-emoji { filter: grayscale(1); opacity: .55 }
.boss-emoji { font-size: 40px; line-height: 1 }
.boss-no { font-size: var(--fs-xs); color: var(--text-faint); letter-spacing: .04em }

.boss-id { display: grid; gap: 5px; justify-items: center; text-align: center }
.boss-chapter {
  display: inline-flex; align-items: center; gap: 4px;
  font-size: var(--fs-xs); color: var(--purple);
  padding: 1px 8px; border-radius: var(--r-pill);
  background: color-mix(in oklab, var(--purple) 10%, transparent);
}
.boss-id h1 { margin: 0; font-size: var(--fs-xl); line-height: 1.3; letter-spacing: -.02em }

.boss-goal {
  padding: var(--sp-3);
  border: 1px solid color-mix(in oklab, var(--accent) 22%, var(--border));
  border-left: 3px solid var(--accent);
  border-radius: var(--r-md);
  background: color-mix(in oklab, var(--accent) 5%, transparent);
}
.boss-goal .cap {
  display: inline-flex; align-items: center; gap: 4px;
  font-size: 10.5px; font-weight: 650; letter-spacing: .06em;
  color: var(--accent-2); text-transform: uppercase;
}
.boss-goal p { margin: 5px 0 0; font-size: var(--fs-sm); line-height: 1.7; font-weight: 550 }

.boss-track { display: grid; gap: 6px }
.track-head { display: flex; align-items: baseline; gap: 6px; font-size: var(--fs-xs); color: var(--text-dim) }
.track-head .cap { font-weight: 620 }
.track-head b { font-size: var(--fs-sm); color: var(--text) }
.track-cells { display: flex; gap: 5px; flex-wrap: nowrap }
.cell-group { display: flex; gap: 2px; flex: 1 1 auto; min-width: 0 }
.cell {
  display: block; flex: 1 1 0; min-width: 4px; height: 6px; border-radius: 2px;
  background: var(--surface-3);
  border: 1px solid var(--border);
}
.cell.lit { background: color-mix(in oklab, var(--ok) 70%, transparent); border-color: transparent }
.foot { min-height: 15px }

/* 三格统计：数字要大，标签要小，扫一眼就知道这关多大 */
.boss-stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: var(--sp-2) }
.bstat {
  display: grid; justify-items: center; gap: 1px;
  padding: 6px 4px;
  border: 1px solid var(--border); border-radius: var(--r-md);
  background: color-mix(in oklab, var(--surface-2) 60%, transparent);
}
.bstat b { font-size: var(--fs-lg); line-height: 1.1; color: var(--text) }
.bstat span { font-size: 10.5px; color: var(--text-faint) }

.boss-state {
  display: flex; align-items: flex-start; gap: 7px;
  padding: 8px 10px;
  border: 1px dashed var(--border-2); border-radius: var(--r-md);
  font-size: var(--fs-xs); line-height: 1.65; color: var(--text-dim);
  background: color-mix(in oklab, var(--surface-2) 40%, transparent);
}
.st-ic { margin-top: 2px; flex: 0 0 auto }
.st-ic.ok { color: var(--ok) }
.st-ic.ac { color: var(--accent-2) }
.st-ic.dim { color: var(--text-faint) }

.boss-actions { display: grid; gap: 6px; padding-top: 2px }
/* 下一关预告：填掉 BOSS 卡下半部的空，也让人知道通关后要去哪 */
.next-peek {
  margin-top: auto;
  display: flex; align-items: center; gap: 7px; width: 100%;
  padding: 8px 10px; text-align: left;
  border: 1px dashed var(--border-2); border-radius: var(--r-md);
  background: transparent; color: var(--text-dim); font: inherit; cursor: pointer;
  transition: border-color var(--dur-fast), background-color var(--dur-fast), color var(--dur-fast);
}
.next-peek:hover { border-color: color-mix(in oklab, var(--accent) 40%, var(--border-2)); background: var(--surface-2); color: var(--text) }
.next-peek:focus-visible { box-shadow: var(--ring) }
.np-cap { flex: 0 0 auto; font-size: 10px; letter-spacing: .05em; color: var(--text-faint); text-transform: uppercase }
.np-title { flex: 1; min-width: 0; font-size: var(--fs-xs); white-space: nowrap; overflow: hidden; text-overflow: ellipsis }
.np-title em { font-style: normal; margin-right: 4px }
.np-go { flex: 0 0 auto; color: var(--text-faint) }
.next-peek:hover .np-go { color: var(--accent-2) }
.wide { width: 100%; justify-content: center }

/* ---------------- 右：资料区 ---------------- */
.intel {
  min-height: 0; display: grid; grid-template-rows: auto minmax(0, 1fr);
  padding: 0; overflow: hidden;
  border: 1px solid var(--border); border-radius: var(--r-xl);
  background: var(--surface); box-shadow: var(--sh-1);
}
.tabs {
  display: flex; align-items: center; gap: 2px;
  padding: 0 var(--sp-3);
  border-bottom: 1px solid var(--border);
  background: color-mix(in oklab, var(--surface-2) 55%, var(--surface));
  min-height: 46px;
}
.tab {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 13px 12px 11px;
  border: 0; border-bottom: 2px solid transparent;
  background: transparent; color: var(--text-dim);
  font: inherit; font-size: var(--fs-sm); cursor: pointer;
  transition: color var(--dur-fast), border-color var(--dur-fast);
}
.tab:hover { color: var(--text) }
.tab.on { color: var(--text); font-weight: 650; border-bottom-color: var(--accent) }
.tab.on svg { color: var(--accent-2) }
.tab .n { font-size: 10.5px; color: var(--text-faint); font-variant-numeric: tabular-nums }
.tab-hint { margin-right: 4px; padding-left: var(--sp-2) }

/* 资料区内部滚动：滚动条细到几乎看不见，但滚轮与触控板照常 */
.tabbody {
  min-height: 0; overflow-y: auto;
  padding: var(--sp-4) var(--sp-5) var(--sp-6);
  display: grid; gap: var(--sp-5); align-content: start;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in oklab, var(--text-faint) 30%, transparent) transparent;
}
.tabbody::-webkit-scrollbar { width: 6px }
.tabbody::-webkit-scrollbar-thumb { background: color-mix(in oklab, var(--text-faint) 26%, transparent); border-radius: var(--r-pill); border: 0 }
.tabbody::-webkit-scrollbar-track { background: transparent }

.sec { display: grid; gap: 8px; min-width: 0 }
.sec + .sec { padding-top: var(--sp-4); border-top: 1px solid var(--border) }
.sec h3 {
  margin: 0; display: flex; align-items: center; gap: 6px;
  font-size: var(--fs-sm); font-weight: 680; color: var(--text);
}
.sec h3 svg { color: var(--accent-2) }
.sec-n { font-size: 10.5px; font-weight: 600; color: var(--text-faint); padding: 0 5px; border-radius: var(--r-pill); background: var(--surface-2) }
.sec-desc { margin: 0; font-size: var(--fs-xs); color: var(--text-faint); line-height: 1.65 }

/* 检查点清单 */
.checks { margin: 0; padding: 0; list-style: none; display: grid; gap: 6px }
.checks li {
  display: flex; align-items: center; gap: 9px;
  padding: 8px 10px;
  border: 1px solid var(--border); border-radius: var(--r-md);
  background: var(--surface-2);
}
.checks li.done { border-color: color-mix(in oklab, var(--ok) 30%, var(--border)); background: color-mix(in oklab, var(--ok) 5%, var(--surface)) }
.ch-n {
  width: 20px; height: 20px; flex: 0 0 20px; display: grid; place-content: center;
  border-radius: 50%; background: var(--surface-3);
  font-size: 10.5px; font-weight: 700; color: var(--text-dim);
}
.checks li.done .ch-n { background: color-mix(in oklab, var(--ok) 20%, transparent); color: var(--ok) }
.ch-main { display: grid; gap: 1px; min-width: 0 }
.ch-main b { font-size: var(--fs-sm); font-weight: 600 }
.ch-meta { font-size: 10.5px; color: var(--text-faint) }
.ch-state { margin-left: auto; color: var(--ok); display: inline-flex }
.checks-note { margin: 0; font-size: var(--fs-sm); line-height: 1.75; color: var(--text-dim) }

/* 知识点卡：大类标签在前，细标题在后 */
.knodes { display: grid; gap: 6px; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)) }
.knode {
  display: flex; align-items: center; gap: 8px;
  padding: 9px 10px; text-align: left;
  border: 1px solid var(--border); border-radius: var(--r-md);
  background: var(--surface-2); color: var(--text);
  font: inherit; cursor: pointer;
  transition: border-color var(--dur-fast), background-color var(--dur-fast), transform var(--dur-fast) var(--ease-out);
}
.knode:hover { border-color: color-mix(in oklab, var(--accent) 40%, var(--border)); background: var(--surface); transform: translateY(-1px) }
.knode:focus-visible { box-shadow: var(--ring) }
.knode-tags { display: inline-flex; gap: 3px; flex: 0 0 auto }
.kt {
  font-style: normal; font-size: 10px; font-weight: 650;
  padding: 1px 6px; border-radius: var(--r-pill);
  letter-spacing: .01em; white-space: nowrap;
}
.kt.stack { background: color-mix(in oklab, var(--accent) 14%, transparent); color: var(--accent-2) }
.kt.topic { background: color-mix(in oklab, var(--purple) 12%, transparent); color: var(--purple) }
.knode-title {
  font-size: var(--fs-sm); min-width: 0; flex: 1; line-height: 1.4;
  /* 图谱标题本来就长（「effect 与 dep：从 Set 到双链表演进」），一行截断会读不出讲什么。
     两行封顶：再长也不是这页要解决的问题，点进去有完整讲解。 */
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
  overflow: hidden;
}
.knode-go { color: var(--text-faint); flex: 0 0 auto }
.knode:hover .knode-go { color: var(--accent-2) }

/* 前置知识卡：左轨紫色，和「知识点」区分开 */
.lessons { display: grid; gap: 8px }
.lesson {
  padding: var(--sp-3) var(--sp-4);
  border: 1px solid var(--border); border-left: 3px solid color-mix(in oklab, var(--purple) 55%, var(--border));
  border-radius: var(--r-md);
  background: color-mix(in oklab, var(--purple) 3.5%, var(--surface));
}
.lesson-h { margin: 0 0 6px; display: flex; align-items: baseline; gap: 7px; font-size: var(--fs-base); font-weight: 650 }
.lesson-n {
  width: 18px; height: 18px; flex: 0 0 18px; display: inline-grid; place-items: center;
  border-radius: 50%; background: color-mix(in oklab, var(--purple) 16%, transparent);
  font-size: 10px; color: var(--purple); font-weight: 700;
}
.lesson-md :deep(p:first-child) { margin-top: 0 }
.lesson-md :deep(p:last-child) { margin-bottom: 0 }

/* 分步攻略 */
.stage-list { margin: 0; padding: 0; list-style: none; display: grid; gap: 8px }
.stage-list li {
  display: flex; align-items: flex-start; gap: 10px;
  padding: var(--sp-3);
  border: 1px solid var(--border); border-radius: var(--r-md);
  background: var(--surface-2);
}
.stage-list li.done { border-color: color-mix(in oklab, var(--ok) 26%, var(--border)); background: color-mix(in oklab, var(--ok) 4%, var(--surface)) }
.st-n {
  width: 24px; height: 24px; flex: 0 0 24px; display: grid; place-content: center;
  border-radius: 8px; background: var(--surface); border: 1px solid var(--border);
  font-size: var(--fs-xs); font-weight: 700; color: var(--text-dim);
}
.stage-list li.done .st-n { background: color-mix(in oklab, var(--ok) 14%, transparent); color: var(--ok); border-color: transparent }
.st-main { display: grid; gap: 5px; min-width: 0; flex: 1 }
.st-head { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap }
.st-head b { font-size: var(--fs-sm); font-weight: 620 }
.st-flag { display: inline-flex; align-items: center; gap: 3px; margin-left: auto; font-size: 10.5px; font-weight: 650; color: var(--ok) }
.st-hint { margin: 0; font-size: var(--fs-sm); line-height: 1.7; color: var(--text-dim) }
.st-acc { margin-top: 2px }
.acc { border: 1px solid var(--border); border-radius: var(--r-sm); background: var(--surface) }
.acc > summary {
  padding: 6px 10px; cursor: pointer; font-size: var(--fs-xs); color: var(--text-dim);
  list-style: none; display: flex; align-items: center; gap: 5px;
}
.acc > summary::-webkit-details-marker { display: none }
.acc > summary::before { content: '▸'; color: var(--text-faint); font-size: 9px; transition: rotate var(--dur-fast) }
.acc[open] > summary::before { rotate: 90deg }
.acc-body { padding: 0 10px 8px; border-top: 1px solid var(--border); margin-top: 2px; padding-top: 8px }
.hint-item { margin-bottom: 6px }
.hint-text { font-size: var(--fs-sm); line-height: 1.7 }
.vocab-item + .vocab-item { margin-top: 8px; padding-top: 8px; border-top: 1px dashed var(--border) }
.vocab-item h5 { margin: 0 0 3px; font-size: var(--fs-sm); font-family: var(--mono); color: var(--accent-2) }
.thought { padding: 10px 12px; border: 1px solid var(--border); border-radius: var(--r-md); background: var(--surface-2) }
.thought + .thought { margin-top: 8px }
.thought-h { margin: 0 0 6px; display: flex; align-items: baseline; gap: 7px; font-size: var(--fs-sm); font-weight: 650 }
.thought-n { font-size: 10px; color: var(--text-faint) }

/* 接口契约 */
.api {
  padding: var(--sp-3) var(--sp-4);
  border: 1px solid var(--border); border-radius: var(--r-md);
  background: var(--surface-2);
}
.api + .api { margin-top: 8px }
.api-head { margin-bottom: 6px }
.api-name { font-size: var(--fs-sm); font-weight: 700; font-family: var(--mono); color: var(--accent-2) }
.snippet {
  margin: 0; padding: 10px 12px; overflow: auto;
  background: var(--surface); border: 1px solid var(--border); border-radius: var(--r-sm);
  font-family: var(--mono); font-size: 12px; line-height: 1.65;
  max-height: 220px;
}
.snippet code { font-family: inherit; white-space: pre }
.api-dl { display: grid; grid-template-columns: 34px minmax(0, 1fr); gap: 4px 8px; margin: 8px 0 0; font-size: var(--fs-xs); line-height: 1.6 }
.api-dl dt { color: var(--text-faint) }
.api-dl dd { margin: 0; color: var(--text-dim) }
.api-ex { margin-top: 8px; display: grid; gap: 4px }
.ok-line { display: inline-flex; align-items: center; gap: 4px; font-size: var(--fs-xs); color: var(--ok); font-weight: 600 }

/* ---------------- 响应式 ---------------- */
@media (max-width: 1080px) {
  .gbody { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr) }
  .brief { overflow: visible; display: grid; grid-template-columns: 92px minmax(0, 1fr); align-items: center; gap: var(--sp-3); padding: var(--sp-3) var(--sp-4) }
  .boss { padding-top: 0 }
  .boss-ring { width: 88px; height: 88px; top: 0 }
  .boss-disc { width: 72px; height: 72px }
  .boss-emoji { font-size: 30px }
  .boss-no { display: none }
  .boss-goal, .boss-stats, .boss-state, .boss-actions, .boss-track { grid-column: 1 / -1 }
  .boss-id { justify-items: start; text-align: left; grid-column: 2 }
  .boss { grid-column: 1 }
  .brief { grid-template-rows: auto auto auto auto auto auto }
}
@media (max-width: 760px) {
  .gbar { flex-wrap: wrap; padding: var(--sp-2) }
  .gbar-crumb { order: 3; flex: 1 1 100% }
  .gbar-nb { display: none }
  .gbody { padding: var(--sp-2) }
  .tabbody { padding: var(--sp-3) }
  .tab-hint { display: none }
  .knodes { grid-template-columns: minmax(0, 1fr) }
}
@media (max-height: 700px) {
  .boss-disc { width: 68px; height: 68px }
  .boss-ring { width: 82px; height: 82px }
  .boss-emoji { font-size: 28px }
  .boss-id h1 { font-size: var(--fs-lg) }
}
</style>