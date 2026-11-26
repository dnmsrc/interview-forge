/**
 * 记忆衰减 → 视觉节律（Atlas 遗忘动画的唯一规则来源）
 * ----------------------------------------------------------------------------
 * 数据从哪来：node_mastery 已经有后端算好的 FSRS 聚合（services/mastery.ts）：
 *   retention    FSRS 幂律曲线 R = (1 + t/(9S))^-1 的聚合值（0..1）
 *   next_review  该考点最早一道题的到期日
 *   mastery_level 0 未接触 / 1 学习中 / 2 已掌握 / 3 已生疏
 *
 * 为什么不在这里另写一套遗忘公式：两套模型必然漂移，会出现「图上说忘了、
 * 后端说还稳」的矛盾。这里只做「把后端的状态翻译成亮度与频率」这一件事，
 * 判定语义完全跟随后端。
 *
 * 为什么要让高强度节点也有微弱波动：完全静止的点在一屏里像贴图，
 * 「记忆是活的」这件事只能靠缓慢起伏传达；但刚复习过的点不该抢注意力，
 * 所以幅度压到 5%（肉眼几乎只觉其呼吸，不觉得它在闪）。
 */

export const MASTERY_LEVEL = { untouched: 0, learning: 1, mastered: 2, stale: 3 } as const

export type MemBucket = 'unknown' | 'fresh' | 'stable' | 'fading' | 'forgotten'

export interface MemInput {
  /** FSRS 聚合保留率；<=0 视为还没有数据（不是「全忘了」） */
  retention: number
  /** mastery_level */
  level: number
  /** next_review，'YYYY-MM-DD' 或 ISO */
  nextReview?: string | null
}

export interface MemState {
  bucket: MemBucket
  /** 有效保留率（unknown 时为 0） */
  retention: number
  /** 明暗波动幅度：0 = 完全静止，0.34 = 明显呼吸 */
  amp: number
  /** 波动频率 Hz（越低越慢、越像呼吸） */
  freq: number
  /** 暖色偏移 0..1：越大越像「该复习」的警报 */
  warn: number
  /** 距下次复习的天数；负数=已过期，null=没有排程 */
  dueIn: number | null
  /** 一句话说明，直接显示在详情卡与提示里 */
  label: string
}

const DAY = 86400000

/** 解析成当地时间 0 点的时间戳；解析失败返回 null */
function parseDay(s: string | null | undefined): number | null {
  if (!s) return null
  const t = Date.parse(s.length <= 10 ? `${s}T00:00:00` : s)
  return Number.isNaN(t) ? null : t
}

/** 距目标日还有几天（按自然日取整，负数=已过期） */
export function daysUntil(nextReview: string | null | undefined, now = Date.now()): number | null {
  const due = parseDay(nextReview)
  if (due === null) return null
  const today = new Date(now)
  const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
  return Math.round((due - todayStart) / DAY)
}

const pct = (r: number) => Math.round(r * 100)

/** 档位 → 视觉参数。顺序即强度：fresh > stable > fading > forgotten */
const TUNING: Record<
  Exclude<MemBucket, 'unknown'>,
  { amp: number; freq: number; warn: number }
> = {
  fresh: { amp: 0.05, freq: 0.1, warn: 0 },
  stable: { amp: 0.12, freq: 0.14, warn: 0.16 },
  fading: { amp: 0.22, freq: 0.2, warn: 0.46 },
  forgotten: { amp: 0.34, freq: 0.28, warn: 0.82 }
}

/**
 * 把后端的记忆状态翻译成视觉节律。
 * @param now 注入时间便于测试；默认当前时刻
 */
export function memoryState(m: MemInput, now = Date.now()): MemState {
  const raw = Number(m.retention)
  const valid = Number.isFinite(raw) && raw > 0
  const r = valid ? Math.max(0, Math.min(1, raw)) : 0
  const level = Number(m.level) || 0
  const dueIn = daysUntil(m.nextReview, now)

  // 没有任何 FSRS 数据：不猜「忘了」，按稳定处理——猜错会让整棵树一起闪
  if (!valid) {
    return {
      bucket: 'unknown',
      retention: 0,
      amp: 0.08,
      freq: 0.12,
      warn: 0.12,
      dueIn,
      label: dueIn === null ? '记忆状态未记录' : dueIn < 0 ? '待复习' : '暂无复习排程'
    }
  }

  let bucket: Exclude<MemBucket, 'unknown'> =
    level === MASTERY_LEVEL.stale || r < 0.5
      ? 'forgotten'
      : r < 0.75
        ? 'fading'
        : r < 0.9
          ? 'stable'
          : 'fresh'

  // 排程已过期：即便 FSRS 的 retention 还高，也该提醒——用户是照着复习卡在过日子
  if (dueIn !== null && dueIn < 0) {
    if (bucket === 'fresh') bucket = 'stable'
    else if (bucket === 'stable') bucket = 'fading'
    // 过期超过 3 天直接进 forgotten，与后端 overdueGraceDays 的宽限语义对齐
    if (dueIn <= -3) bucket = 'forgotten'
  }

  const tune = TUNING[bucket]
  const label =
    bucket === 'forgotten'
      ? `记忆 ${pct(r)}% · 快忘了，优先复习`
      : bucket === 'fading'
        ? `记忆 ${pct(r)}% · 该复习了`
        : bucket === 'stable'
          ? `记忆 ${pct(r)}%`
          : `记忆 ${pct(r)}% · 刚巩固过`

  return { bucket, retention: r, amp: tune.amp, freq: tune.freq, warn: tune.warn, dueIn, label }
}

/** 档位排序用的严重度，列表按它从重到轻排 */
export const MEM_SEVERITY: Record<MemBucket, number> = {
  forgotten: 0,
  fading: 1,
  stable: 2,
  fresh: 3,
  unknown: 4
}

/** 「今天/明天/N 天后/已过期 N 天」 */
export function dueText(dueIn: number | null): string {
  if (dueIn === null) return '未排程'
  if (dueIn === 0) return '今天复习'
  if (dueIn === 1) return '明天复习'
  if (dueIn > 1) return `${dueIn} 天后复习`
  return `已过期 ${-dueIn} 天`
}