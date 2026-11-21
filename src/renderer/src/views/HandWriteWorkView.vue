<script setup lang="ts">
/**
 * 手写代码 · 工作台（老程序员陪练）。
 *
 * 这一页替换掉原来的「关卡地图 → 通电台」两步。布局是刻意的：
 *
 *   左上 编辑器 —— 他写代码的地方，唯一的输入口
 *   左下 运行响应 —— 跑教练给的场景，把「他的代码在这个输入下会怎样」摆出来
 *   右侧 教练 —— 老周。只给场景、只指出哪儿崩、只讲知识点，不给实现
 *
 * 三块的关系是「同一个循环」：写 → 跑 → 看结果 → 追问 → 拿到新场景 → 再写。
 * 所以左边的运行按钮和右边的场景卡片跑的是同一个引擎，结果也进同一个面板：
 * 如果两处各跑各的，用户会分不清「刚才那个红是哪儿来的」。
 *
 * 没有关卡、没有「通过」：这一版故意不设检查点。教练判断「够不够」，
 * 用户自己决定什么时候算写完。进度不再存在项目闯关里。
 */
import { computed, nextTick, onActivated, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import CodeEditor from '../components/CodeEditor.vue'
import Icon from '../components/Icon.vue'
import { toast } from '../lib/ui'
import { ipc } from '../lib/ipc'
import { diagnoseSyntax } from '@shared/code-diagnose.mjs'
import type { CoachMsg, CoachRun, CoachSession, CoachState } from '@shared/api'

type SyntaxDiag = NonNullable<ReturnType<typeof diagnoseSyntax>>

const route = useRoute()
const router = useRouter()
const id = computed(() => String(route.params.id ?? ''))

const loading = ref(true)
const error = ref('')
const session = ref<CoachSession | null>(null)
const code = ref('')
const driver = ref('')
const msgs = ref<CoachMsg[]>([])
const state = ref<CoachState>({ tried: [], found: [], next: '' })
const run = ref<CoachRun | null>(null)
const syntax = ref<SyntaxDiag | null>(null)
const draft = ref('')
const asking = ref(false)
const running = ref(false)
const resetArm = ref(false)
const tab = ref<'cases' | 'out'>('cases')
const editorMin = 360

const scrollEl = ref<HTMLElement | null>(null)
const editorRef = ref<InstanceType<typeof CodeEditor> | null>(null)

const profile = computed(() => session.value?.profile ?? null)
const entry = computed(() => profile.value?.entry ?? '')

/* ---------------- 加载 ---------------- */

async function load() {
  loading.value = true
  error.value = ''
  try {
    const s = await ipc.handwrite.coachOpen(id.value)
    if (!s) {
      error.value = '这道题还没有配工作台契约（content/handwrite 里的 coach 段）'
      return
    }
    session.value = s
    code.value = s.code
    driver.value = s.driver
    msgs.value = s.msgs
    state.value = s.state
    run.value = s.lastRun
    // 打开时先扫一遍：上次留下的代码里要是有语法错，进来就看得见，不用等跑一次
    syntax.value = diagnoseSyntax(s.code)
    await scrollBottom()
  } catch (e: unknown) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
}

/* ---------------- 编辑器：实时语法 + 自动保存 ---------------- */

let syntaxTimer: ReturnType<typeof setTimeout> | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null

watch(code, (v) => {
  // 语法检查走本地扫描（不加 IPC）：要的是「打字时就红」，等一次往返就慢了
  if (syntaxTimer) clearTimeout(syntaxTimer)
  syntaxTimer = setTimeout(() => { syntax.value = diagnoseSyntax(v) }, 220)
  // 保存走防抖：每敲一个字发一次 IPC 没必要，但切走页面时必须已经存下
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => { void ipc.handwrite.coachCode(id.value, v).catch(() => {}) }, 800)
})

const marks = computed(() => {
  const out: { line: number; kind?: 'err' | 'warn' }[] = []
  if (syntax.value?.line) out.push({ line: syntax.value.line, kind: 'err' })
  const at = run.value?.error?.line
  if (at && !out.some((m) => m.line === at)) out.push({ line: at, kind: 'err' })
  return out
})

const syntaxText = computed(() => {
  const s = syntax.value
  if (!s) return ''
  return `${s.line ? `第 ${s.line} 行` : '语法'}：${s.title}`
})

function jump(line: number) {
  editorRef.value?.focusLine?.(line)
}

/* ---------------- 运行 ---------------- */

async function doRun(script: string) {
  if (running.value) return
  running.value = true
  try {
    const r = await ipc.handwrite.coachRun(id.value, code.value, script)
    run.value = r
    driver.value = script
    // 有断言结果的轮次默认看「场景」，只有输出时看「输出」——别让人多点一次
    tab.value = r.cases.length ? 'cases' : 'out'
    toast.ok(r.ms ? `跑完了 · ${r.ms}ms` : '跑完了')
  } catch (e: unknown) {
    toast.err(`运行失败：${e instanceof Error ? e.message : String(e)}`)
  } finally {
    running.value = false
  }
}

/** 顶部/面板的运行按钮：重跑最近一次场景 */
function runNow() {
  if (!driver.value.trim()) {
    toast.info('还没有场景可跑：先在右边问一句「什么样才算写对了」')
    return
  }
  void doRun(driver.value)
}

/* ---------------- 对话 ---------------- */

async function scrollBottom() {
  await nextTick()
  const el = scrollEl.value
  if (!el) return
  el.scrollTop = el.scrollHeight
  // 消息里可能有刚插入的场景卡片/代码块，下一帧高度才定；只滚一次会停在半截
  requestAnimationFrame(() => { if (el) el.scrollTop = el.scrollHeight })
}

async function ask(text?: string) {
  const q = (text ?? draft.value).trim()
  if (!q || asking.value || !profile.value) return
  draft.value = ''
  // 先把自己的话推进去：等模型期间界面不能像没反应
  msgs.value.push({ id: -Date.now(), role: 'user', text: q, scenario: null, run: null, at: nowText() })
  asking.value = true
  void scrollBottom()
  try {
    const r = await ipc.handwrite.coachAsk(id.value, q, code.value, driver.value)
    msgs.value.push(r.msg)
    state.value = r.state
    if (r.msg.scenario) driver.value = r.msg.scenario
    if (r.run) {
      run.value = r.run
      tab.value = r.run.cases.length ? 'cases' : 'out'
    }
    if (r.guard === 'leak') toast.info('刚才它想直接贴实现，被我拦下了——按它给的场景自己写')
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e)
    msgs.value.push({
      id: -Date.now(), role: 'coach',
      text: `（这次没连上模型：${msg}）\n\n模型端点可以在设置页里配或换一个；配好之后再问一遍就行，代码和对话都还在。`,
      scenario: null, run: null, at: nowText()
    })
    if (/端点|endpoint/i.test(msg)) toast.err('没连上模型：去「设置」加一个 OpenAI 兼容端点')
  } finally {
    asking.value = false
    void scrollBottom()
  }
}

/** 聊天里那个场景卡片上的「跑这段」 */
function runMsgScenario(m: CoachMsg) {
  if (m.scenario) void doRun(m.scenario)
}

/** 第一次进来、还没聊过：一个按钮代替「我不知道该问什么」 */
function askForScenario() {
  void ask(`什么样才算${entry.value}写对了？先给我一个场景，我自己跑一遍看看。`)
}

/* ---------------- 清空 ---------------- */

async function reset() {
  if (!resetArm.value) {
    resetArm.value = true
    setTimeout(() => { resetArm.value = false }, 4000)
    return
  }
  resetArm.value = false
  try {
    await ipc.handwrite.coachReset(id.value)
    await load()
    toast.ok('已经清空，从空壳重新开始')
  } catch (e: unknown) {
    toast.err(`清空失败：${e instanceof Error ? e.message : String(e)}`)
  }
}

/* ---------------- 小工具 ---------------- */

function nowText() {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

function clock(at: string) {
  return at.length >= 16 ? at.slice(11, 16) : ''
}

/** 正文按 ``` 切成「文字 / 代码」，代码段用等宽块显示（教练讲知识点时会贴小例子） */
function partsOf(text: string) {
  const out: { t: 'text' | 'code'; v: string }[] = []
  const re = /```[a-zA-Z0-9]*\n?([\s\S]*?)```/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    if (m.index > last) out.push({ t: 'text', v: text.slice(last, m.index) })
    out.push({ t: 'code', v: m[1] })
    last = m.index + m[0].length
  }
  if (last < text.length) out.push({ t: 'text', v: text.slice(last) })
  return out.filter((p) => p.v.trim())
}

const greenCount = computed(() => (run.value?.cases ?? []).filter((c) => c.ok).length)
const redCount = computed(() => (run.value?.cases ?? []).filter((c) => !c.ok).length)
const hasRun = computed(() => !!run.value && (!!run.value.error || run.value.cases.length > 0 || run.value.logs.length > 0))

onMounted(() => { void load() })
// KeepAlive 回来时只在「题目换了」的情况下重载（同一个题不该把对话重新拉一遍）
onActivated(() => { if (session.value && session.value.profile.id !== id.value) void load() })
onBeforeUnmount(() => {
  if (syntaxTimer) clearTimeout(syntaxTimer)
  if (saveTimer) clearTimeout(saveTimer)
  // 离开页面立刻落一次盘，不等防抖
  if (session.value) void ipc.handwrite.coachCode(id.value, code.value).catch(() => {})
})
</script>

<template>
  <div class="work">
    <!-- 顶栏：题目 + 接口约定。接口这行不能省——AI 的场景按这个名字调用，
         用户改了函数名就会满屏 "is not defined"，那时候他不会想到是名字的问题 -->
    <header class="whead">
      <button class="icon-btn" title="返回列表" aria-label="返回手写题列表" @click="router.back()">
        <Icon name="arrowLeft" :size="16" />
      </button>
      <div class="wtitle">
        <h1>{{ profile?.title ?? '手写代码' }}</h1>
        <p class="wbrief">{{ profile?.brief }}</p>
      </div>
      <div v-if="profile" class="wsig">
        <span class="wsig-label">接口约定</span>
        <code>{{ profile.signature }}</code>
      </div>
      <span class="grow" />
      <span v-if="state.tried.length || state.found.length" class="micro faint hidden-sm">
        场景 {{ state.tried.length }} · 指出问题 {{ state.found.length }}
      </span>
      <button class="btn ghost" :class="{ arm: resetArm }" @click="reset">
        <Icon name="refresh" :size="14" /> {{ resetArm ? '再点一次就清空' : '从头再来' }}
      </button>
    </header>

    <div v-if="loading" class="loading card">载入工作台…</div>
    <div v-else-if="error" class="loading card error">
      <b>工作台没打开</b>
      <span>{{ error }}</span>
      <button class="btn" @click="load">重试</button>
    </div>

    <div v-else class="wbody">
      <!-- ============ 左：编辑器 + 运行响应 ============ -->
      <section class="wmain">
        <div class="pane ed">
          <div class="pane-head">
            <span class="pane-t">编辑器</span>
            <span v-if="syntaxText" class="syntax-chip" :title="syntax?.fix ?? ''">
              <Icon name="alert" :size="12" /> {{ syntaxText }}
            </span>
            <span v-else class="micro faint ok-chip"><Icon name="check" :size="12" /> 语法没问题</span>
            <span class="grow" />
            <span class="micro faint">Ctrl + Enter 运行</span>
          </div>
          <div class="ed-scroll">
            <CodeEditor
              ref="editorRef"
              v-model="code"
              :min-height="editorMin"
              :marks="marks"
              @run="runNow"
            />
          </div>
        </div>

        <div class="pane resp">
          <div class="pane-head">
            <span class="pane-t">运行响应</span>
            <div class="seg tiny-seg">
              <button type="button" :class="{ on: tab === 'cases' }" @click="tab = 'cases'">
                场景 <span v-if="run?.cases.length" class="n">{{ greenCount }}/{{ run.cases.length }}</span>
              </button>
              <button type="button" :class="{ on: tab === 'out' }" @click="tab = 'out'">
                输出 <span v-if="run?.logs.length" class="n">{{ run.logs.length }}</span>
              </button>
            </div>
            <span class="grow" />
            <span v-if="run" class="micro faint num">{{ run.ms }}ms</span>
            <button class="btn sm" :disabled="running || !driver.trim()" @click="runNow">
              <Icon name="play" :size="12" /> {{ running ? '跑着…' : '运行' }}
            </button>
          </div>

          <div class="resp-body">
            <!-- 空态：第一次进来这里什么都没有，得告诉他「这里会有什么」 -->
            <div v-if="!hasRun" class="resp-empty">
              <Icon name="zap" :size="20" />
              <div>
                <b>这里跑的是「场景」，不是你的代码本身</b>
                <p>
                  场景是教练给的一小段调用：拿具体输入喂你写的 {{ entry }}，把结果和期望摆出来对比。
                  你没有场景时，这里就没东西可跑——去右边问一句就行。
                </p>
                <button class="btn" @click="askForScenario">让老周给一个场景</button>
              </div>
            </div>

            <template v-else>
              <div v-if="run?.error" class="errbox">
                <div class="err-t">{{ run.error.diag?.title ?? run.error.message }}</div>
                <p v-if="run.error.diag?.reason" class="err-reason">{{ run.error.diag.reason }}</p>
                <p v-if="run.error.diag?.fix" class="err-fix"><b>怎么改</b> {{ run.error.diag.fix }}</p>
                <p v-if="run.error.line" class="err-at">
                  第 {{ run.error.line }} 行
                  <button type="button" @click="jump(run.error!.line!)">跳到这一行</button>
                </p>
                <details v-if="!run.error.diag">
                  <summary>V8 的原话</summary>
                  <pre>{{ run.error.message }}</pre>
                </details>
              </div>

              <!-- 场景：每条断言一行。绿的也要列出来——「这几种情况都扛住了」和「只剩这一种没过」
                   是两种完全不同的进度感受 -->
              <div v-if="tab === 'cases'" class="cases">
                <div v-if="!run?.cases.length" class="cases-none">
                  {{ run?.error ? '代码没跑起来，断言一条都没执行到。' : '这段场景里没有写断言（same / ok）——只看输出就行。' }}
                </div>
                <div v-for="(c, i) in run?.cases ?? []" :key="i" class="case" :class="{ ok: c.ok }">
                  <span class="case-ic"><Icon :name="c.ok ? 'check' : 'close'" :size="12" /></span>
                  <div class="case-body">
                    <span class="case-name">{{ c.name }}</span>
                    <span v-if="c.message" class="case-msg">{{ c.message }}</span>
                  </div>
                  <button v-if="c.line" type="button" class="case-line" @click="jump(c.line!)">第 {{ c.line }} 行</button>
                </div>
              </div>

              <!-- 输出：就是 console 的样子。打印的东西原样给，不加工 -->
              <div v-else class="out">
                <div v-if="!run?.logs.length" class="cases-none">这段场景里没有 console 输出。</div>
                <div v-for="(l, i) in run?.logs ?? []" :key="i" class="logline" :class="l.level">
                  <span class="lv">{{ l.level }}</span>
                  <span class="tx">{{ l.text }}</span>
                </div>
              </div>

              <!-- 跑的是哪段脚本：材料面板里要能看见，不然「这个结果是哪来的」说不清 -->
              <details v-if="driver" class="drv">
                <summary>这次跑的场景脚本</summary>
                <pre>{{ driver }}</pre>
              </details>
            </template>
          </div>
        </div>
      </section>

      <!-- ============ 右：老周 ============ -->
      <aside class="pane coach">
        <div class="coach-head">
          <span class="avatar">周</span>
          <div class="coach-id">
            <b>老周</b>
            <span>陪你写 · 只给思路，不替你看答案</span>
          </div>
        </div>

        <div ref="scrollEl" class="msgs">
          <div v-for="m in msgs" :key="m.id" class="msg" :class="m.role">
            <div class="bubble">
              <template v-for="(p, i) in partsOf(m.text)" :key="i">
                <pre v-if="p.t === 'code'" class="bubble-code">{{ p.v }}</pre>
                <span v-else class="bubble-text">{{ p.v }}</span>
              </template>
            </div>

            <!-- 场景卡片：聊天里也要给全（用户要求「你得在聊天中把这部分代码输出给我」），
                 并且能直接跑——不然他还得复制粘贴到别处 -->
            <div v-if="m.scenario" class="scenario">
              <div class="sc-head">
                <span><Icon name="zap" :size="12" /> 场景脚本</span>
                <span class="grow" />
                <button type="button" class="btn xs" :disabled="running" @click="runMsgScenario(m)">
                  <Icon name="play" :size="11" /> 跑这段
                </button>
              </div>
              <pre class="sc-code">{{ m.scenario }}</pre>
              <div v-if="m.run" class="sc-run">
                <template v-if="m.run.error">
                  <span class="sc-bad">{{ m.run.error.diag?.title ?? m.run.error.message }}</span>
                </template>
                <template v-else>
                  <span v-if="m.run.cases.length" class="sc-mix">
                    <b class="g">{{ m.run.cases.filter((c) => c.ok).length }}</b> 条扛住 ·
                    <b v-if="m.run.cases.some((c) => !c.ok)" class="r">{{ m.run.cases.filter((c) => !c.ok).length }}</b>
                    <span v-if="!m.run.cases.some((c) => !c.ok)">全绿</span><span v-else> 条没过</span>
                  </span>
                  <span v-else class="micro faint">没有断言，只有输出</span>
                </template>
              </div>
            </div>
            <span class="msg-at">{{ clock(m.at) }}</span>
          </div>

          <div v-if="asking" class="typing">
            <span class="dots"><i /><i /><i /></span> 老周正在看你的代码…
          </div>
        </div>

        <div class="composer">
          <textarea
            v-model="draft"
            rows="2"
            placeholder="卡在哪就问什么。回车发送，Shift+回车换行"
            @keydown.enter.exact.prevent="ask()"
          />
          <button class="btn" :disabled="asking || !draft.trim()" @click="ask()">发送</button>
        </div>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.work { flex: 1; min-height: 0; display: flex; flex-direction: column }

/* ---------- 顶栏 ---------- */
.whead {
  flex: 0 0 auto; display: flex; align-items: center; gap: var(--sp-3);
  padding: var(--sp-2) var(--sp-4); border-bottom: 1px solid var(--border);
  background: var(--surface);
}
.wtitle { min-width: 0 }
.wtitle h1 { margin: 0; font-size: var(--fs-md); font-weight: 650; letter-spacing: -.01em }
.wbrief { margin: 2px 0 0; font-size: var(--fs-xs); color: var(--text-dim); line-height: 1.4 }
.wsig { display: flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: var(--r-pill); background: var(--surface-2); border: 1px solid var(--border); flex: 0 1 auto; min-width: 0 }
.wsig-label { font-size: 10.5px; color: var(--text-faint); white-space: nowrap }
.wsig code { font-family: var(--mono); font-size: 11.5px; color: var(--accent-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis }
.btn.arm { color: var(--bad); border-color: color-mix(in oklab, var(--bad) 35%, var(--border)) }

.loading { margin: var(--sp-6); display: grid; gap: var(--sp-2); justify-items: start }
.loading.error { color: var(--bad) }

/* ---------- 主体两栏 ---------- */
.wbody {
  flex: 1; min-height: 0; display: grid;
  grid-template-columns: minmax(0, 1.32fr) minmax(360px, 1fr);
  gap: var(--sp-3); padding: var(--sp-3);
}
.wmain { min-height: 0; display: grid; grid-template-rows: minmax(0, 1fr) minmax(210px, 46%); gap: var(--sp-3) }

.pane { min-height: 0; display: flex; flex-direction: column; background: var(--surface); border: 1px solid var(--border); border-radius: var(--r-lg); overflow: hidden }
.pane-head {
  flex: 0 0 auto; display: flex; align-items: center; gap: var(--sp-2);
  padding: 6px 10px; border-bottom: 1px solid var(--border); background: var(--surface-2);
}
.pane-t { font-size: var(--fs-xs); font-weight: 650; color: var(--text-dim); letter-spacing: .02em }
.syntax-chip {
  display: inline-flex; align-items: center; gap: 4px; max-width: 52%;
  padding: 2px 8px; border-radius: var(--r-pill); font-size: 11px;
  background: color-mix(in oklab, var(--bad) 10%, transparent);
  color: var(--bad); border: 1px solid color-mix(in oklab, var(--bad) 24%, transparent);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.ok-chip { display: inline-flex; align-items: center; gap: 4px; color: var(--ok) }
.ed-scroll { flex: 1; min-height: 0; overflow: auto }

/* ---------- 运行响应 ---------- */
.tiny-seg { padding: 2px }
.tiny-seg button { padding: 3px 9px; font-size: 11.5px }
.resp-body { flex: 1; min-height: 0; overflow: auto; padding: 10px 12px; font-size: 12.5px }
.resp-empty { display: flex; gap: var(--sp-3); color: var(--text-dim); padding: var(--sp-2) }
.resp-empty > .ic { color: var(--text-faint) }
.resp-empty b { display: block; color: var(--text); font-size: var(--fs-base); margin-bottom: 4px }
.resp-empty p { margin: 0 0 var(--sp-3); line-height: 1.6; max-width: 62ch }

.errbox {
  border: 1px solid color-mix(in oklab, var(--bad) 26%, var(--border));
  background: color-mix(in oklab, var(--bad) 5%, var(--surface));
  border-radius: var(--r-md); padding: var(--sp-3);
  display: grid; gap: 6px; margin-bottom: var(--sp-3);
}
.err-t { font-weight: 650; color: var(--bad); font-size: var(--fs-base) }
.err-reason { margin: 0; color: var(--text-dim); line-height: 1.6 }
.err-fix { margin: 0; line-height: 1.6 }
.err-fix b { color: var(--accent-2); margin-right: 4px }
.err-at { margin: 0; font-size: var(--fs-xs); color: var(--text-faint) }
.err-at button { margin-left: 6px; border: 0; background: none; color: var(--accent); cursor: pointer; font-size: var(--fs-xs); padding: 0; text-decoration: underline }
.errbox pre { margin: 6px 0 0; white-space: pre-wrap; font-family: var(--mono); font-size: 11.5px; color: var(--text-dim) }
.errbox summary { font-size: var(--fs-xs); color: var(--text-faint); cursor: pointer }

.cases { display: grid; gap: 4px }
.cases-none { color: var(--text-faint); font-size: var(--fs-xs); padding: 6px 2px }
.case {
  display: flex; align-items: flex-start; gap: 7px; padding: 6px 8px;
  border-radius: var(--r-sm); border: 1px solid color-mix(in oklab, var(--bad) 22%, var(--border));
  background: color-mix(in oklab, var(--bad) 4%, var(--surface));
}
.case.ok { border-color: color-mix(in oklab, var(--ok) 22%, var(--border)); background: color-mix(in oklab, var(--ok) 4%, var(--surface)) }
.case-ic { flex: 0 0 auto; width: 16px; height: 16px; display: grid; place-content: center; border-radius: 50%; margin-top: 1px }
.case .case-ic { color: var(--bad) }
.case.ok .case-ic { color: var(--ok) }
.case-body { min-width: 0; display: grid; gap: 2px; flex: 1 1 auto }
.case-name { font-size: 12.5px; line-height: 1.45 }
.case-msg { font-family: var(--mono); font-size: 11px; color: var(--text-dim); white-space: pre-wrap; word-break: break-word }
.case-line { flex: 0 0 auto; border: 0; background: none; color: var(--accent); font-size: 10.5px; cursor: pointer; padding: 0; text-decoration: underline }

.out { display: grid; gap: 2px; font-family: var(--mono); font-size: 11.5px }
.logline { display: flex; gap: 8px; padding: 2px 0; align-items: flex-start }
.logline .lv { flex: 0 0 34px; color: var(--text-faint); font-size: 10px; text-transform: uppercase; letter-spacing: .04em; padding-top: 1px }
.logline .tx { white-space: pre-wrap; word-break: break-word; color: var(--text-dim) }
.logline.warn .tx { color: var(--warn) }
.logline.error .tx { color: var(--bad) }

.drv { margin-top: var(--sp-3); border-top: 1px dashed var(--border); padding-top: 6px }
.drv summary { font-size: var(--fs-xs); color: var(--text-faint); cursor: pointer }
.drv pre { margin: 6px 0 0; white-space: pre-wrap; font-family: var(--mono); font-size: 11.5px; color: var(--text-dim); background: var(--surface-2); padding: 8px; border-radius: var(--r-sm) }

/* ---------- 教练 ---------- */
.coach-head { flex: 0 0 auto; display: flex; align-items: center; gap: var(--sp-2); padding: 8px 12px; border-bottom: 1px solid var(--border); background: var(--surface-2) }
.avatar {
  width: 28px; height: 28px; border-radius: 50%; display: grid; place-content: center;
  background: linear-gradient(140deg, var(--accent), var(--purple)); color: #fff;
  font-size: 12px; font-weight: 700;
}
.coach-id { display: grid; gap: 1px; min-width: 0 }
.coach-id b { font-size: var(--fs-base) }
.coach-id span { font-size: 10.5px; color: var(--text-faint) }

.msgs { flex: 1; min-height: 0; overflow: auto; padding: 12px; display: flex; flex-direction: column; gap: 12px }
.msg { display: flex; flex-direction: column; gap: 5px; max-width: 94% }
.msg.user { align-self: flex-end; align-items: flex-end }
.msg.coach { align-self: flex-start }
.bubble {
  padding: 8px 11px; border-radius: var(--r-md); font-size: 12.5px; line-height: 1.65;
  border: 1px solid var(--border); background: var(--surface-2); color: var(--text);
  word-break: break-word;
}
.msg.user .bubble { background: var(--accent); color: var(--on-accent); border-color: transparent }
.bubble-text { white-space: pre-wrap }
.bubble-code {
  margin: 6px 0; padding: 8px 10px; white-space: pre-wrap; word-break: break-word;
  font-family: var(--mono); font-size: 11.5px; background: var(--surface-3); color: var(--text);
  border-radius: var(--r-sm); border: 1px solid var(--border);
}
.msg-at { font-size: 10px; color: var(--text-faint) }

.scenario { border: 1px solid color-mix(in oklab, var(--accent) 24%, var(--border)); border-radius: var(--r-md); background: var(--surface); overflow: hidden }
.sc-head { display: flex; align-items: center; gap: 5px; padding: 5px 9px; background: color-mix(in oklab, var(--accent) 7%, var(--surface-2)); font-size: 11px; color: var(--accent-2); font-weight: 600 }
.sc-code { margin: 0; padding: 8px 10px; white-space: pre-wrap; word-break: break-word; font-family: var(--mono); font-size: 11.5px; line-height: 1.5; color: var(--text); background: var(--surface) }
.sc-run { padding: 6px 9px; border-top: 1px solid var(--border); font-size: 11px; background: var(--surface-2) }
.sc-bad { color: var(--bad) }
.sc-mix { color: var(--text-dim) }
.sc-mix .g { color: var(--ok) }
.sc-mix .r { color: var(--bad) }

.typing { display: flex; align-items: center; gap: 7px; font-size: 11.5px; color: var(--text-faint); padding: 2px 4px }
.dots { display: inline-flex; gap: 3px }
.dots i { width: 4px; height: 4px; border-radius: 50%; background: var(--text-faint); animation: blink 1.1s infinite }
.dots i:nth-child(2) { animation-delay: .18s }
.dots i:nth-child(3) { animation-delay: .36s }
@keyframes blink { 0%, 60%, 100% { opacity: .25 } 30% { opacity: 1 } }

.composer { flex: 0 0 auto; display: flex; gap: var(--sp-2); align-items: flex-end; padding: 8px 10px; border-top: 1px solid var(--border); background: var(--surface-2) }
.composer textarea {
  flex: 1 1 auto; min-width: 0; resize: none; padding: 7px 9px; font-family: var(--font);
  font-size: 12.5px; line-height: 1.5; border-radius: var(--r-md); background: var(--surface);
  border: 1px solid var(--border); color: var(--text);
}
.composer textarea:focus { outline: none; border-color: var(--accent); box-shadow: var(--ring-soft) }

@media (max-width: 1120px) {
  .wbody { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1.4fr) minmax(0, 1fr); overflow: auto }
  .wmain { grid-template-rows: minmax(0, 1fr) minmax(180px, 38%) }
  .hidden-sm { display: none }
}
</style>