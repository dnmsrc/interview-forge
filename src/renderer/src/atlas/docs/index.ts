/**
 * 富文档索引（试点阶段只有一条）
 * ----------------------------------------------------------------------------
 * 为什么先只挂一个节点：讲解从「一段纯文本」变成「带代码、图示、可运行示例的
 * Markdown」是内容层的重做，1176 个节点全量写一遍成本极高。先用最基础、最典型
 * 的「文档骨架与渲染模式」验证阅读体验（排版 / 全屏 / 动手改代码），
 * 用户确认后再按主干逐批补。
 *
 * 命名与 FE_NOTES 一样按节点名索引：名字是树上唯一的稳定键，id 由路径哈希生成，
 * 改结构就会变，不适合当内容的主键。
 */
import docSkeleton from './doc-skeleton.md?raw'

export const RICH_DOCS: Record<string, string> = {
  文档骨架与渲染模式: docSkeleton
}

/** 取某个节点的富文档；没有就返回空串，调用方回落到原来的纯文本正文 */
export const richDocOf = (name: string): string => RICH_DOCS[name] ?? ''