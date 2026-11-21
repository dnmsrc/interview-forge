import type { ProjectDetail, ProjectLevelCard } from '@shared/api'
import { startsFromPrev } from '@shared/level-start'

/**
 * 这一关的编辑器该从哪份代码开始。
 *
 * 只有两条来源，第三样都是幻觉：
 * 1) 这一关自己有草稿 → 用草稿。那是「我上次写到的样子」，比任何起点都更该回到眼前；
 * 2) 没草稿、且这一关登记了「接着上一关写」→ 用上一关通过时的那份代码。
 *
 * 为什么不能无条件继承上一关：工具箱式项目每关是新函数（EventEmitter / curry），
 * 拿上一关的代码当起点等于开局就错。所以继承是登记制，登记表在 shared/level-start。
 *
 * 两个判定都不看「草稿存不存在」，只看「它是不是本关骨架」——因为进关那一刻
 * 编辑器一被赋值，防抖保存就会把当时的内容写成草稿，于是「有没有草稿」恒为真。
 * 真正要回答的是「这一关的代码是不是还等于它的起点」，那只能比内容。
 */
export interface LevelStart {
  /** 编辑器里该出现的内容 */
  code: string
  /**
   * 非 null 表示这份代码的源头是上一关通关时写的那份：
   * 界面要如实标明，否则人只会怀疑「我的代码被换了」或者「系统给了答案」。
   */
  from: ProjectLevelCard | null
}

const blank = (s: string | null | undefined): boolean => !s || !s.trim()
/** 只比「有没有真的动过」：缩进、空行、行尾空白都不该让一份代码变成「另一份」 */
const norm = (s: string): string => s.replace(/\s+/g, ' ').trim()

export function levelStart(proj: ProjectDetail | null, lv: ProjectLevelCard): LevelStart {
  const skeleton = lv.skeleton ?? ''
  const draft = lv.draft ?? ''
  const self: LevelStart = { code: draft || skeleton, from: null }

  if (!startsFromPrev(proj?.id, lv.id)) return self

  const prev = proj?.levels.find((l) => l.index === lv.index - 1) ?? null
  // 上一关没通关就不该继承：那份代码还没被验证过，拿它当起点是在替人押注
  if (!prev || !prev.done) return self
  const prevCode = prev.draft
  if (blank(prevCode) || prevCode === prev.skeleton) return self

  const ownDraft = !blank(draft) && draft !== skeleton
  // 自己有草稿、且已经不是从上一关那份原样搬过来的 → 这段是他自己写的，来源就是他自己
  if (ownDraft && norm(draft) !== norm(prevCode)) return self

  return { code: prevCode, from: prev }
}