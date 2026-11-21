/**
 * 给三道手写题补 coach 段（工作台的题目契约）。
 *
 * 为什么要单独一段、而不是从 project 关卡里抽：
 * 关卡模式给的是「这一步写什么」，陪练模式只需要三样东西——函数叫什么、
 * 一句话要达成什么、最后什么样算写完。抽出来的话，AI 会顺着关卡的分步讲，
 * 又把用户拉回「一关一关验收」的老路。
 *
 * 这个脚本只跑一次（内容侧），幂等：重复执行只是覆盖 coach 字段。
 */
import { readFileSync, writeFileSync } from 'node:fs'

const DIR = 'content/handwrite'

const COACH = {
  'fe-deep-clone': {
    entry: 'deepClone',
    signature: 'deepClone(value)',
    brief: '拿到一个对象，还它一个「内容一样、但改副本不会影响原对象」的新对象。',
    goal: '嵌套对象与数组要真的拷开（改副本不影响原对象）；循环引用不能爆栈、同一个对象被两个键引用时副本里仍是一份；Date / RegExp 保持各自类型而不是被拆成空对象；原始值直接返回。',
    start: `function deepClone(value) {
  // 这里还什么都算不上。先在右边问：什么样才算「拷干净」？想清楚再下手
}
`
  },
  'fe-this-bind': {
    entry: 'myCall',
    signature: 'myCall(fn, thisArg, ...args) · myApply(fn, thisArg, args) · myBind(fn, thisArg, ...args)',
    brief: '手写 call / apply / bind：让函数按你指定的对象作为 this 执行，bind 还要能预置参数。',
    goal: 'myCall 把 this 换成 thisArg 并把剩余参数原样传进去；myApply 接收数组并摊开；myBind 返回一个新函数、预置参数拼在调用参数前面；被 bind 过的函数再用 new 调用时，绑定好的 this 要让位给新创建的对象，且构造函数返回对象时以返回值为准；thisArg 为 null/undefined 时退到全局对象，原始值要装箱。',
    start: `function myCall(fn, thisArg, ...args) {
  // 先让 this 真的变成 thisArg，再谈别的
}

function myApply(fn, thisArg, args) {
  // 只比 myCall 多做一件事
}

function myBind(fn, thisArg, ...preset) {
  // 返回一个新函数；它被 new 调用时不能把 this 钉死
}
`
  },
  'fe-reactivity-from-scratch': {
    entry: 'reactive',
    signature: 'reactive(target) · effect(fn)',
    brief: '写一个最小响应式内核：reactive 返回的对象，读写都会经过你的代码；effect 里的函数用到哪些数据，那些数据一变它就自动重新执行。',
    goal: 'reactive 读到的值与写入都落到原对象上，in / Object.keys / delete 行为不变；effect 首次立刻执行，并记住执行期间读过哪些属性；属性被写入后，读过它的 effect 重新执行；写入相同的值不重复触发；effect 里分支切换后，上一轮读过但这一轮不再读的依赖要清掉，不能残留触发；effect 嵌套时「当前正在收集谁」要能正确还原；触发时机可以交给调度器决定。',
    start: `function reactive(target) {
  // 先别写。先问：什么样才算一个「响应式」？它和普通对象的区别在哪一行代码上
}

function effect(fn) {
  // 谁在读、什么时候该重新跑，都归你管
}
`
  }
}

let changed = 0
for (const [id, coach] of Object.entries(COACH)) {
  const p = `${DIR}/${id}.json`
  const j = JSON.parse(readFileSync(p, 'utf8'))
  // 插在 project 之后：读文件的人先看到「这题对应哪个项目」，再看到「工作台要交付什么」
  const out = {}
  for (const k of Object.keys(j)) {
    if (k === 'coach') continue
    out[k] = j[k]
    if (k === 'project') out.coach = coach
  }
  if (!out.coach) out.coach = coach
  writeFileSync(p, JSON.stringify(out, null, 2) + '\n', 'utf8')
  changed++
  console.log('coach:', id, '→', coach.entry)
}
console.log(`已更新 ${changed} 个内容文件`)