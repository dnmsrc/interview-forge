/**
 * 「这一关接着上一关的代码往下写」的登记表。
 *
 * 手写题的主线是「同一条实现，一关补一个坑」：深拷贝第 1 关写出来的那个 deepClone，
 * 本身就是第 2 关要拿去接 WeakMap 的输入。可每关的起步代码是内容里逐关写死的，
 * 第 2 关的骨架只能把「第 1 关的参考解」抄一遍——于是人一进第 2 关，眼前是别人写的代码，
 * 自己刚通过的那份不见了，第一反应就是「我第一关写的白写了？」。
 *
 * 所以这里登记「这一关的起点 = 上一关通过时写的那份代码」。只登记真的累积式演进的关系；
 * 工具箱式项目（js-core-toolkit 的深拷贝 / 事件总线 / 柯里化三关各自独立）不能进这张表，
 * 否则第 2 关会拿到第 1 关的函数，开局就错。
 *
 * 为什么先放在代码里而不是 content/projects/*.json：
 * 内容字段要由主进程下发，改一次就得重启应用；放在共享声明里，renderer 热更即可生效。
 * 等应用重启时再把它搬成 content 里的 `levels[].skeletonFrom: "prev"`，本文件删掉即可，
 * 判定函数 startsFromPrev 的形状是照着那个语义写的。
 */
export const LEVEL_START_FROM_PREV: readonly string[] = [
  // 手写深拷贝：第 2 关的输入就是第 1 关写完的那个 deepClone（加上 WeakMap 才算过）
  'mini-deep-clone/lv2'
]

/** 这一关是不是「接着上一关的代码往下写」 */
export function startsFromPrev(projectId: string | null | undefined, levelId: string | null | undefined): boolean {
  if (!projectId || !levelId) return false
  return LEVEL_START_FROM_PREV.includes(`${projectId}/${levelId}`)
}