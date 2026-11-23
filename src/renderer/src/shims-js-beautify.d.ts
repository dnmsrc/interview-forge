/**
 * js-beautify 的浏览器侧纯库入口（不含 CLI 的 fs/glob 依赖）。
 *
 * 只用它排版 JS，所以只声明这一个函数。单独成文件（而不是塞进 env.d.ts）：
 * env.d.ts 顶部有 import，是模块文件，里面的 declare module 会被当成
 * 「对已存在模块的增强」——解析不到的裸包路径不会被它接住。
 */
declare module 'js-beautify/js/lib/beautify.js' {
  export function js_beautify(source: string, options?: Record<string, unknown>): string
}