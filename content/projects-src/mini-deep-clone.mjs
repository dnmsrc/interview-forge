/**
 * mini-deep-clone —— 手写深拷贝：先能拷，再拷得对。
 *
 * 两关的分界不是「功能多少」，是两个真实事故：
 *   第 1 关：改副本把原对象也改了（浅拷贝），以及把原型链上的东西一起抄过去；
 *   第 2 关：对象里有循环引用（直接爆栈）和共享引用（被拆成两份，改一个另一个不变）。
 *
 * 全部是同步纯函数，判题不依赖定时器。
 */
import { preludes } from './preludes/mini-deep-clone.preludes.mjs'

/* ============================================================ 第 1 关 */
const L1S1 = `{
  check('原始值原样返回', () => {
    same(deepClone(1), 1)
    same(deepClone('abc'), 'abc')
    same(deepClone(true), true)
    same(deepClone(null), null)
    same(deepClone(undefined), undefined)
  })
  check('对象是副本：改副本不影响原对象', () => {
    const src = { name: 'a', n: 1 }
    const copy = deepClone(src)
    ok(copy !== src, '副本不能是同一个引用')
    copy.n = 2
    same(src.n, 1)
  })
  check('数组拷成数组', () => {
    const src = [1, 2, 3]
    const copy = deepClone(src)
    ok(Array.isArray(copy), '数组必须还是数组')
    ok(copy !== src, '数组也要是新数组')
    copy.push(4)
    same(src.length, 3)
  })
  check('嵌套三层也拷到最深处', () => {
    const src = { a: { b: { c: { d: 1 } } } }
    const copy = deepClone(src)
    copy.a.b.c.d = 9
    same(src.a.b.c.d, 1)
    ok(copy.a !== src.a && copy.a.b !== src.a.b && copy.a.b.c !== src.a.b.c, '每一层都必须是新对象')
  })
}`

const L1S2 = `{
  check('原型链上的属性不该拷进副本', () => {
    const proto = { inherited: '不该出现' }
    const src = Object.create(proto)
    src.own = '要出现'
    const copy = deepClone(src)
    same(copy.own, '要出现')
    ok(!('inherited' in copy), '继承来的属性被 for...in 一起抄走了')
  })
  check('值为 undefined 的键要保留', () => {
    const src = { a: undefined, b: 1 }
    const copy = deepClone(src)
    ok('a' in copy, 'a 这个键丢失了')
    ok('b' in copy, 'b 这个键丢失了')
  })
  check('嵌套层里的原型属性同样不能进来', () => {
    const inner = Object.create({ leak: true })
    inner.keep = 1
    const copy = deepClone({ inner })
    ok(!('leak' in copy.inner), '内层对象也把继承属性抄进来了')
    same(copy.inner.keep, 1)
  })
}`

const L1C1 = `function deepClone(value) {
  if (value === null || typeof value !== 'object') return value

  const out = Array.isArray(value) ? [] : {}
  for (const key in value) {
    out[key] = deepClone(value[key])
  }
  return out
}`

const L1C2 = `function deepClone(value) {
  if (value === null || typeof value !== 'object') return value

  const out = Array.isArray(value) ? [] : {}
  // Object.keys 只给「自己的、可枚举的」键；for...in 会把原型链上的也带出来
  for (const key of Object.keys(value)) {
    out[key] = deepClone(value[key])
  }
  return out
}`

/* ============================================================ 第 2 关 */
const L2S1 = `{
  check('自引用不会爆栈，副本指回自己', () => {
    const src = { n: 1 }
    src.self = src
    const copy = deepClone(src)
    ok(copy !== src, '副本不能是原对象')
    ok(copy.self === copy, '副本的 self 应该指回副本自己')
  })
  check('同一个对象被两个键引用，副本里仍是一份', () => {
    const shared = { x: 1 }
    const src = { p: shared, q: shared }
    const copy = deepClone(src)
    ok(copy.p !== shared, '不能把原对象塞进副本')
    ok(copy.p === copy.q, '共享引用被拆成两份了')
  })
  check('子指父的深层循环也能拷', () => {
    const src = { name: 'root' }
    src.child = { parent: src }
    const copy = deepClone(src)
    ok(copy.child.parent === copy, '子节点的 parent 应该指回副本')
    ok(copy.child !== src.child, '子节点也必须是新的')
  })
}`

const L2S2 = `{
  check('Date 拷成新的 Date，时间相同', () => {
    const when = new Date(1700000000000)
    const copy = deepClone({ when })
    ok(copy.when !== when, 'Date 必须是新对象')
    ok(copy.when instanceof Date, 'Date 不能变成普通对象')
    same(copy.when.getTime(), 1700000000000)
  })
  check('RegExp 的 source / flags / lastIndex 都保住', () => {
    const re = /ab+c/gi
    re.lastIndex = 3
    const copy = deepClone({ re })
    ok(copy.re !== re, 'RegExp 必须是新对象')
    ok(copy.re instanceof RegExp, 'RegExp 不能变成普通对象')
    same(copy.re.source, 'ab+c')
    same(copy.re.flags, 'gi')
    same(copy.re.lastIndex, 3)
  })
  check('循环引用和特殊类型可以同时存在', () => {
    const src = { when: new Date(1) }
    src.self = src
    const copy = deepClone(src)
    ok(copy.self === copy, '循环引用没处理')
    ok(copy.when !== src.when, 'Date 被当成普通对象拆了')
    same(copy.when.getTime(), 1)
  })
}`

const L2C1 = `function deepClone(value, memo = new WeakMap()) {
  if (value === null || typeof value !== 'object') return value
  // 拷过就直接给同一个副本：循环引用和共享引用都靠这一句
  if (memo.has(value)) return memo.get(value)

  const out = Array.isArray(value) ? [] : {}
  memo.set(value, out)

  for (const key of Object.keys(value)) {
    out[key] = deepClone(value[key], memo)
  }
  return out
}`

const L2C2 = `function deepClone(value, memo = new WeakMap()) {
  if (value === null || typeof value !== 'object') return value
  // 特殊对象不能按普通对象拆：拆出来只剩空壳
  if (value instanceof Date) return new Date(value.getTime())
  if (value instanceof RegExp) {
    const re = new RegExp(value.source, value.flags)
    re.lastIndex = value.lastIndex
    return re
  }
  if (memo.has(value)) return memo.get(value)

  const out = Array.isArray(value) ? [] : {}
  memo.set(value, out)

  for (const key of Object.keys(value)) {
    out[key] = deepClone(value[key], memo)
  }
  return out
}`

/* ============================================================ 关卡对象 */
const LV1 = {
  id: 'lv1',
  title: '先把对象和数组分开处理',
  emoji: '🧊',
  xp: 30,
  goal: '写出 deepClone(value)：返回一个全新对象，改副本里的任何一层都不影响原对象；原始值原样返回。',
  why: '深拷贝的第一步不是「递归」，是分清三种东西：原始值（直接返回）、数组（要拷成数组）、普通对象（要开新对象）。分不清这三种，写出来的东西要么把数组变成 {"0":1} 这种怪胎，要么在递归里把原始值也拆一遍。',
  nodes: ['fe.js.basics.types'],
  prelude: preludes.lv1,
  thinking: [
    {
      title: '① 先问「什么算拷贝成功」',
      md: '「深拷贝」听起来是技术词，落到可判定的标准只有两条：一是副本与原对象不共享任何一层的引用；二是改副本不影响原对象。所以第一遍我不去想循环引用那些高级情况，先让这两条在「对象 / 数组 / 嵌套」三种形状上都成立。\n\n判断依据是我自己写一段改副本的代码：能改到原对象上，就说明这一层还是共享的。这样一来「深不深」不用靠感觉，靠一段断言。'
    },
    {
      title: '② 为什么用 typeof 判原始值，而不是只判 null',
      md: '最常见的写法是 `if (typeof value !== "object") return value`，但 `typeof null` 恰好等于 `"object"`——顺手就会在 null 上开一个新对象。所以第一行必须先挡 null。\n\n反过来，函数用 typeof 会得到 `"function"`，按「非 object 就原样返回」处理，正好符合直觉：函数不深拷。这就是 typeof 这条判断顺带解决掉的第二种情况，不用单独写分支。'
    },
    {
      title: '③ 为什么第二步才处理「只拷自己的属性」',
      md: '第一遍我用 for...in，因为它最短。但 for...in 会把原型链上的可枚举属性一起遍历出来——用 Object.create(proto) 造出来的对象，拷完会凭空多出几个原对象根本没有的键。这类 bug 在测试里静默通过（值都对），只在内存和相等判断上慢慢咬人。\n\n所以第二步把 for...in 换成 Object.keys：它只给自己的、可枚举的键，一行改动，语义从「这个对象能看见的东西」收紧成「这个对象自己定义的东西」。'
    }
  ],
  prereq: [
    {
      title: '原始类型与引用类型',
      md: 'JS 的值分两类：原始类型（number / string / boolean / null / undefined / symbol / bigint）赋值是复制值；引用类型（对象、数组、函数）赋值是复制**指向同一块内存的引用**。\n\n所以 `const b = a` 之后改 `b.x`，`a.x` 也变了——不是 JS 有 bug，是 b 和 a 指的是同一个对象。所谓「深拷贝」，就是沿着引用一层层往下走，直到走到的全是原始类型，再把这一整棵树用新对象搭起来。\n\n判断一个值是不是引用类型：`value !== null && typeof value === "object"`（注意 `typeof null === "object"` 这个历史坑）。'
    }
  ],
  api: [
    {
      name: 'deepClone',
      sig: 'deepClone(value) => 任意值',
      args: 'value：要拷贝的值。原始类型、普通对象、数组、以及它们的嵌套混合。',
      returns: '一份副本：对象/数组的每一层都是新对象，原始值原样返回；修改副本不影响原对象。',
      example: 'const src = { a: { b: 1 } }\nconst copy = deepClone(src)\ncopy.a.b = 2\n// src.a.b 仍是 1'
    }
  ],
  usage: '// 配置对象交给别人前先拷一份，别让调用方改到你的默认值：\nconst options = deepClone(DEFAULTS)\n// 表单「重置」：拿初始快照覆盖当前值，快照本身不能被改：\nform.value = deepClone(initialSnapshot)',
  hints: [
    '第 1 步：先拦 null，再拦非 object；数组用 Array.isArray 单独开 []。',
    '第 2 步：把 for...in 换成 Object.keys，只拷对象自己的键（原型链上的不要）。'
  ],
  concepts: [
    {
      title: '浅拷贝的三种写法，各自漏在哪',
      md: '`Object.assign({}, obj)` 和 `{ ...obj }` 只拷第一层：嵌套对象仍是共享引用，改深层照样影响原对象。\n\n`Array.prototype.slice()` / `[...arr]` 同理，只对数组第一层有效。\n\n它们的共同点是「只抄表面」——适合「我只要换掉顶层某个字段」这种场景；一旦数据是树形的（配置、表单快照、接口返回值），就必须深拷。'
    }
  ],
  stages: [
    {
      n: 1,
      title: '原始值、对象、数组，三条路分开走',
      think: '先让三种形状各自的拷贝都成立。这一步故意用最短的 for...in，因为要先把「递归」这条路走通，再去修它的瑕疵。',
      hint: '第一行挡 null 与非 object；用 Array.isArray 决定开 [] 还是 {}；对每个 key 递归调用自己。',
      code: L1C1,
      test: L1S1,
      diag: [
        '没挡 null：typeof null === "object"，在 null 上开了新对象。',
        '数组没有单独处理，被拷成了 {"0":1,"1":2} 这种普通对象。',
        '递归时漏了子层：只拷了第一层，深层仍是共享引用。',
        '把原始值也拆了：字符串/数字被当成对象处理，返回空壳。'
      ]
    },
    {
      n: 2,
      title: '只拷「自己的」属性',
      think: '第一步的 for...in 会把原型链上的可枚举属性也遍历出来。这一步把语义收紧：只拷对象自己定义的、可枚举的键。',
      hint: 'Object.keys(value) 只返回自己的可枚举键；用 for...of 遍历它，其余不动。',
      code: L1C2,
      test: L1S2,
      diag: [
        '还在用 for...in：原型链上的 inherited 被一起拷进了副本。',
        '用了 Object.getOwnPropertyNames：把不可枚举属性也拷了，语义过宽。',
        '内层对象没走同一条递归路径，原型属性又从内层漏进来。'
      ]
    }
  ],
  /**
   * 骨架只放「输入 → 预期」，不放步骤清单。
   *
   * 以前这里是两行 TODO：「原始值 / null 直接返回；数组开 []，对象开 {}」——那是把答案
   * 拆成半句话写在代码里，既没说清返回什么，又把第 2 步的做法（Object.keys）提前写进了
   * 第 1 步的伞骨（第 1 步故意先用 for...in 让它跑起来）。分阶段之后，「这一步做什么」
   * 由 stages 给（左栏当前步的卡片 + 验收条件），骨架只负责说清「吃进什么、吐出什么」。
   */
  skeleton: `/* 输入 → 预期，中间那一段就是你写的。

   deepClone(1)               → 1
   deepClone(null)            → null
   deepClone('abc')           → 'abc'
   deepClone([1, 2])          → 新数组；copy.push(3) 之后原数组还是 [1, 2]
   deepClone({ a: { b: 1 } }) → 新对象；copy.a.b = 9 之后原对象还是 1
                                （每一层都得是新的：copy.a !== src.a）
*/
function deepClone(value) {

}`,
  solution: L1C2,
  finalCode: L1C2,
  tests: `${L1S1}\n${L1S2}`
}

const LV2 = {
  id: 'lv2',
  title: '循环引用与「自己人」',
  emoji: '🔁',
  xp: 30,
  goal: '让 deepClone 能对付循环引用和共享引用（拷过的对象不再拷第二遍），并且 Date / RegExp 不能被当成普通对象拆掉。',
  why: '第 1 关的递归有个前提：这棵树不能有环。真实数据里环到处都是——父节点里有子节点，子节点里又指回父节点；两个字段指向同一个对象（共享引用）。不加记录，前者直接爆栈，后者会拷出两个互不相干的副本。',
  nodes: ['fe.js.basics.types', 'fe.js.es6.modern'],
  prelude: preludes.lv2,
  thinking: [
    {
      title: '① 爆栈不是「递归太深」，是「没有终点」',
      md: '第一次遇到 `Maximum call stack size exceeded`，我以为是递归层数多，把循环改成迭代也不行。真正的原因是图里有环：A 里面有 B，B 里又有 A，递归永远走不到叶子。\n\n所以修法不是「少递归」，而是**记住走过的节点**：拷过的对象存起来，下次再遇到直接返回上次那份副本。这一句同时解决两件事——环有终点，共享引用也不会被拆成两份。'
    },
    {
      title: '② 为什么用 WeakMap 记账，不是普通对象',
      md: '用 Map 也能跑通，但它的键是强引用：只要这份拷贝还活着，原对象就永远回收不掉。深拷贝常用于「大配置、大响应体」这种一次性数据，原对象拷完就该被 GC 收走，被记账表拴住等于慢性泄漏。\n\nWeakMap 的键是弱引用，原对象没人用了，这条记录自动消失。代价是它不能遍历——但我们只需要按对象查「拷过没有」，正好。'
    },
    {
      title: '③ Date / RegExp 为什么必须先认出来',
      md: '它们也是 `typeof === "object"`，会被普通对象那条路接走：遍历它们的可枚举键，通常一个都没有，于是返回一个空对象 `{}`。同时 `instanceof Date` 在副本上变成 false，下游一调用 `.getTime()` 就崩。\n\n这两种对象内部状态在不可枚举的内部槽里，只能靠构造新实例来拷：`new Date(value.getTime())`、`new RegExp(value.source, value.flags)`。RegExp 还要顺手把 `lastIndex` 带上，否则带 g 标志的正则从副本上接着匹配会错位。'
    }
  ],
  prereq: [
    {
      title: 'WeakMap：以对象为键的记账表',
      md: '`new WeakMap()` 的键必须是对象，值任意。它和 Map 的差别只有一条但很关键：**键是弱引用**——除了这张表，没人再引用这个键对象时，这条记录会被垃圾回收一并清掉。\n\n所以 WeakMap 适合「给对象挂私房数据」：缓存、元信息、以及深拷贝里的「这个对象我拷过了、副本是哪个」。用法就三个方法：`set(key, val)` / `get(key)` / `has(key)`，不可遍历、没有 size。',
    },
    {
      title: 'Date 与 RegExp 的内部状态不在属性上',
      md: '`new Date(0)` 的时间值、`/ab/g` 的 source 和 flags，都存在对象的**内部槽**里，不是可枚举属性——`Object.keys(new Date())` 返回空数组。\n\n所以「遍历键 + 递归」这条路对它们完全失效，只能显式构造：`new Date(d.getTime())` 保住时间，`new RegExp(re.source, re.flags)` 保住模式，再补一句 `lastIndex` 保住带 g 时的匹配位置。同理，Map / Set 也要走各自的构造路径（这一关只覆盖 Date / RegExp）。'
    }
  ],
  api: [
    {
      name: 'deepClone（第 2 关版）',
      sig: 'deepClone(value, memo?) => 任意值',
      args: 'value：要拷贝的值，允许有循环引用与共享引用；memo：内部用的 WeakMap，调用方不用传。',
      returns: '副本。循环引用在副本里仍然闭合（copy.self === copy）；Date/RegExp 保持类型。',
      example: 'const src = { when: new Date(1) }\nsrc.self = src\nconst copy = deepClone(src)\n// copy.self === copy\n// copy.when instanceof Date'
    }
  ],
  usage: '// 接口返回值里常有 parent/children 互相指的结构：\nconst tree = deepClone(payload)\n// 编辑表单时要保留原始快照用于对比，快照必须和时间对象一起保住：\nconst snapshot = deepClone({ when: new Date(), form: { ... } })',
  hints: [
    '第 1 步：给 deepClone 加第二个参数 memo（WeakMap）；先查 memo，没有就 set，再递归。',
    '第 2 步：在查 memo 之前先认 Date / RegExp，用各自的构造函数造新实例。'
  ],
  concepts: [
    {
      title: '共享引用被拆成两份，为什么是 bug',
      md: '如果同一个对象在源数据里出现两次（比如两个字段指向同一份缓存），深拷贝后变成两个互不相干的副本，改其中一个另一个不变——原本「它们是一个东西」的语义就丢了。\n\n这在状态管理里会直接表现成「改了 A，B 没跟着变」。所以「共享引用在副本里仍是同一份」不是锦上添花，是深拷贝的正确性要求之一；WeakMap 记账顺手就满足了。'
    }
  ],
  stages: [
    {
      n: 1,
      title: '用 WeakMap 记住「拷过谁」',
      think: '先把环解开：递归前查表，查到了就返回已经做好的副本；没查到就先把空壳登记进去，再填内容。注意登记要发生在填内容**之前**，否则自引用那一步又进递归了。',
      hint: 'deepClone(value, memo = new WeakMap())：先查 memo.has；再 new 出 out 并 memo.set(value, out)；最后才遍历填字段。',
      code: L2C1,
      test: L2S1,
      diag: [
        '先填内容再登记：自引用那一路又递归进去，照样爆栈。',
        '用 Map 但每次调用都新建：同一个调用里的共享引用被拆成两份。',
        '把 memo 当成参数让调用方自己传，递归里漏传一层就断链。'
      ]
    },
    {
      n: 2,
      title: 'Date / RegExp 不能按普通对象拆',
      think: '环解决了，接着处理「拆了会坏」的类型。它们内部状态不可枚举，只能靠构造函数重建；注意这一步要放在查 memo 之前——否则同一个 Date 会被 memo 当成普通对象存成空壳。',
      hint: '在 typeof 判断之后立刻用 instanceof 认 Date 与 RegExp，分别用 new Date(value.getTime()) 和 new RegExp(source, flags) 重建，最后补 lastIndex。',
      code: L2C2,
      test: L2S2,
      diag: [
        '没有识别 Date：副本变成 {}，getTime 调用直接崩。',
        'RegExp 重建时漏了 flags，gi 变成普通匹配；或漏了 lastIndex，带 g 的匹配错位。',
        'Date 判断放在 memo 之后：同一个 Date 第二次遇到时拿到空壳副本。'
      ]
    }
  ],
  /**
   * 第 2 关的起点是第 1 关写完的那份，不是一张白纸——真实面试里追问也是「在你这版上加」。
   *
   * 直接跑就会爆栈（数据里有环），这一步要修的正是这个；Date / RegExp 是第 2 步的事，
   * 骨架和样例都不提，免得人以为这一关要先做完两件事。
   */
  skeleton: `/* 这份是第 1 关写完的拷贝：嵌套能拷，遇到「指回自己」的引用就爆栈。

   这一步的输入 → 预期
   const a = { n: 1 }; a.self = a
   deepClone(a)               → copy.self === copy（副本指回自己，而不是抛错）

   const s = { x: 1 }; const src = { p: s, q: s }
   deepClone(src)             → copy.p === copy.q
                                （源里是同一份，副本里也还是同一份）

   src.child = { parent: src }
   deepClone(src)             → copy.child.parent === copy

   先跑一次看它红在哪里，再改下面这份代码。
*/
function deepClone(value) {
  if (value === null || typeof value !== 'object') return value

  const out = Array.isArray(value) ? [] : {}
  for (const key of Object.keys(value)) {
    out[key] = deepClone(value[key])
  }
  return out
}`,
  solution: L2C2,
  finalCode: L2C2,
  tests: `${L2S1}\n${L2S2}`
}

export default {
  id: 'mini-deep-clone',
  version: 3,
  title: '手写深拷贝：从能拷到拷得对',
  emoji: '🧊',
  domain: 'fe',
  xp: 60,
  tagline: '2 关：先让对象/数组/嵌套各自拷成新副本，再处理循环引用、共享引用和 Date/RegExp 这些「拆了就坏」的类型。',
  stack: ['JavaScript'],
  intro: '深拷贝是面试里最容易被追问的手写题：第一版十行就能写出来，然后面试官加一句「有循环引用呢」，第二版再加一句「Date 呢」。这个项目把这三步拆成两关，每一步都能跑测试看红绿，写完你能说清为什么需要 WeakMap、为什么 Date 不能当普通对象拆。',
  outcome: '你能写出一个能处理嵌套、循环引用、共享引用、Date 与 RegExp 的深拷贝，并说清浅拷贝三种写法各自漏在哪、WeakMap 记账为什么不能换成 Map。',
  levels: [LV1, LV2]
}