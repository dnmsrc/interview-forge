/**
 * mini-this-bind —— 手写 call / apply / bind：this 是谁，由调用方式决定。
 *
 * 两关的分界：
 *   第 1 关：call / apply —— 一次性把 this 换掉，区别只在参数怎么传；
 *   第 2 关：bind —— 返回一个把 this 钉死的函数，以及 new 调用时那条「后门」。
 *
 * 全部同步，判题不依赖定时器。
 */
import { preludes } from './preludes/mini-this-bind.preludes.mjs'

/* ============================================================ 第 1 关 */
const L1S1 = `{
  check('myCall 把 this 换成传进来的对象', () => {
    const obj = { name: 'a', hello() { return this.name } }
    same(obj.hello.myCall({ name: 'b' }), 'b')
  })
  check('myCall 后面的参数依次传给原函数', () => {
    function add(a, b) { return this.base + a + b }
    same(add.myCall({ base: 10 }, 1, 2), 13)
  })
  check('调用结束后不在目标对象上留临时属性', () => {
    const target = { base: 1 }
    function f() { return this.base }
    const before = Object.keys(target).length
    f.myCall(target)
    same(Object.keys(target).length, before)
  })
  check('没传 thisArg 时退到全局对象', () => {
    function who() { return this }
    ok(who.myCall(null) === globalThis || who.myCall(undefined) === globalThis, 'null/undefined 应该指向全局对象')
  })
}`

const L1S2 = `{
  check('myApply 把数组摊开传参', () => {
    function add(a, b) { return this.base + a + b }
    same(add.myApply({ base: 10 }, [1, 2]), 13)
  })
  check('myApply 不传第二个参数也能调用', () => {
    function who() { return this.base }
    same(who.myApply({ base: 7 }), 7)
  })
  check('myApply 不改动传进来的参数数组', () => {
    const args = [1, 2]
    function sum(a, b) { return a + b }
    same(sum.myApply(null, args), 3)
    same(args.length, 2)
    same(args[0], 1)
  })
}`

const L1C1 = `// 第一版：只做 myCall。
// 思路是「把函数临时挂在目标对象上，以方法的形式调用」——调用那一刻 this 就是目标对象。
Function.prototype.myCall = function (thisArg, ...args) {
  const target = thisArg === null || thisArg === undefined ? globalThis : Object(thisArg)

  const key = '__myCall_' + Math.random().toString(36).slice(2)
  target[key] = this
  try {
    return target[key](...args)
  } finally {
    delete target[key]
  }
}`

const L1C2 = `Function.prototype.myCall = function (thisArg, ...args) {
  const target = thisArg === null || thisArg === undefined ? globalThis : Object(thisArg)

  const key = '__myCall_' + Math.random().toString(36).slice(2)
  target[key] = this
  try {
    return target[key](...args)
  } finally {
    delete target[key]
  }
}

// myApply 只和 myCall 差一件事：参数是一个数组（或类数组），不是散开的实参。
// 所以实现上是「摊开之后交给 myCall」，而不是再写一遍临时属性的那套。
Function.prototype.myApply = function (thisArg, args) {
  const list = args === null || args === undefined ? [] : Array.from(args)
  return this.myCall(thisArg, ...list)
}`

/* ============================================================ 第 2 关 */
const L2S1 = `{
  check('绑死的 this：怎么调都还是它', () => {
    const obj = { name: 'bound' }
    function who() { return this.name }
    const fn = who.myBind(obj)
    same(fn(), 'bound')
    same(fn.myCall({ name: '别的' }), 'bound')
    same(fn.myApply({ name: '另一个' }), 'bound')
  })
  check('预设参数在前，调用参数在后', () => {
    function join(a, b, c) { return [a, b, c].join('-') }
    const fn = join.myBind(null, 1, 2)
    same(fn(3), '1-2-3')
  })
  check('返回值原样透传，多次调用互不影响', () => {
    function mul(a, b) { return a * b }
    const fn = mul.myBind(null, 2)
    same(fn(3), 6)
    same(fn(4), 8)
  })
}`

const L2S2 = `{
  check('new 调用时忽略绑定的 this，属性落在新实例上', () => {
    const other = { x: '不该到这里' }
    function Point(x) { this.x = x }
    const Bound = Point.myBind(other, 2)
    const p = new Bound()
    ok(p !== other, 'new 出来的不能是绑定的那个对象')
    same(p.x, 2, '构造参数没传进原函数')
  })
  check('实例的 instanceof 两边都成立', () => {
    function Point(x) { this.x = x }
    const Bound = Point.myBind(null)
    const p = new Bound(1)
    ok(p instanceof Point, 'instanceof 原构造函数应为真')
    ok(p instanceof Bound, 'instanceof 绑定函数也应为真')
  })
  check('new 与普通调用可以并存', () => {
    function Tag(name) { this.name = name }
    const ctx = { name: 'ctx' }
    const Bound = Tag.myBind(ctx)
    same(new Bound('实例').name, '实例')
    same(Bound.myCall({ name: 'x' }), undefined, '普通调用不该 new')
  })
}`

// 每一关的代码都必须是「独立可跑的一整段」：第 2 关要把第 1 关的两个方法一起带上
// （判题沙箱里不会替你把上一关的代码拼过来）。
const L2C1 = `${L1C2}

Function.prototype.myBind = function (thisArg, ...preset) {
  const fn = this
  // 返回的函数要「记住」两件事：原函数、绑定的 this；不是立刻执行
  return function (...later) {
    return fn.myCall(thisArg, ...preset, ...later)
  }
}`

const L2C2 = `${L1C2}

Function.prototype.myBind = function (thisArg, ...preset) {
  const fn = this

  function bound(...later) {
    const args = preset.concat(later)
    // new 调用时 this 已经是新实例，此时绑定的 thisArg 必须让位；
    // 普通调用时 this 是 undefined（未绑定），用它才不对，所以按 new.target 分流。
    if (new.target) return fn.myApply(this, args)
    return fn.myApply(thisArg, args)
  }

  // 原型接上：new 出来的实例要能 instanceof 原构造函数，
  // 也要能 instanceof 绑定函数本身（它自己的 prototype 指向这层桥）。
  bound.prototype = Object.create(fn.prototype)
  return bound
}`

/* ============================================================ 关卡对象 */
const LV1 = {
  id: 'lv1',
  title: 'call / apply：把 this 借过来',
  emoji: '🪢',
  xp: 30,
  goal: '实现 Function.prototype.myCall 与 myApply：在指定对象上调用函数，参数分别用「散开」和「数组」两种方式传。',
  why: 'this 不是函数自己的属性，是**调用那一刻**才确定的：谁调用的、怎么调用的，决定 this 是谁。call/apply 的全部作用就是「替调用方指定这一次的 this」。写一遍就知道，它没有什么黑魔法——把函数临时挂到目标对象上，再以方法形式调用，就够了。',
  nodes: ['fe.js.oop.this'],
  prelude: preludes.lv1,
  thinking: [
    {
      title: '① 先想清楚 call 到底在改什么',
      md: '`fn.call(obj)` 的效果等价于「让 obj 临时拥有 fn 这个方法，然后 obj.fn()」。所以第一版实现根本不需要反射或者内部钩子：把函数挂到目标对象上，用方法调用触发 this 绑定，最后删掉。\n\n这条思路的价值在于它直接解释了 this 的规则——this 由「调用表达式左边那个对象」决定，而 call 就是在人为制造一个「左边」。'
    },
    {
      title: '② 临时属性的两个坑：撞名与不删',
      md: '临时键名用固定的 `__fn__` 会撞上目标对象本来就有的属性，覆盖别人的数据。用随机串能把概率压到很低，但更重要的是**用 try/finally 保证删除**：函数内部抛错时，那行 delete 也得执行，否则目标对象上永远挂着一个函数，下一次序列化 / 遍历就多出来一个键。\n\n这个「临时挂载 → 调用 → 必须清理」的结构，和 Vue 响应式里 activeEffect 的设—跑—清是同一个形状：状态在临界区里临时改，退出必须还原。'
    },
    {
      title: '③ myApply 为什么不重写一遍',
      md: 'apply 和 call 的唯一差别是参数形态：一个是散开的实参，一个是数组。实现上只要把数组摊开交给 call 就行，重复写一遍「临时属性」那套只会多一处能写错的地方。\n\n真实里 `Array.from(args)` 这一步也不是多余：apply 允许传类数组（arguments、NodeList），不摊开就直接当参数用会错。'
    }
  ],
  prereq: [
    {
      title: 'this 的四条绑定规则',
      md: '同一个函数，this 是谁取决于怎么调用：\n\n1. `obj.fn()` —— 隐式绑定，this 是 obj；\n2. `fn()` 裸调用 —— this 是 undefined（严格模式）或全局对象（非严格）；\n3. `new Fn()` —— this 是新建的实例；\n4. `fn.call(obj)` / `apply` / `bind` —— 显式绑定，this 是传进去的那个。\n\n优先级从高到低：new > 显式 > 隐式 > 默认。所以 `new (fn.bind(obj))()` 里 obj 会被忽略。'
    },
    {
      title: 'Function.prototype 为什么能挂方法',
      md: 'JS 里函数也是对象，它继承自 `Function.prototype`。所有函数共享这一条原型链，所以往 `Function.prototype` 上挂一个属性，**所有函数**立刻都能调用它。\n\n这也是 polyfill 的常见写法：`Function.prototype.myCall = function () {}`。注意此时 `this` 就是被调用的那个函数本身——这正是 myCall 能拿到「要调用的函数」的原因。'
    }
  ],
  api: [
    {
      name: 'myCall / myApply',
      sig: 'fn.myCall(thisArg, ...args)；fn.myApply(thisArg, argsArray)',
      args: 'thisArg：这一次想指定的 this，null/undefined 退到全局对象，原始值要装箱；args / argsArray：依次传给 fn 的参数。',
      returns: 'fn 的返回值，原样透传；调用结束后 thisArg 上不留任何临时属性。',
      example: 'function add(a, b) { return this.base + a + b }\nadd.myCall({ base: 10 }, 1, 2)     // 13\nadd.myApply({ base: 10 }, [1, 2])  // 13'
    }
  ],
  usage: '// 借用别人的方法，不复制代码：\nconst slice = Array.prototype.slice\nconst head = slice.myCall(arguments, 0, 1)\n// 想让工具函数读到某个上下文里的字段：\nformat.myCall(ctx, user)',
  hints: [
    '第 1 步：把函数挂到 Object(thisArg) 上（null/undefined 用 globalThis），以方法形式调用，finally 里 delete。',
    '第 2 步：myApply 里先把数组 Array.from 摊开，再交给 this.myCall。'
  ],
  concepts: [
    {
      title: '为什么原始值要 Object() 装箱',
      md: '非严格模式下，`fn.call(1)` 里的 this 是 Number 包装对象，不是数字 1。这就是为什么实现里要写 `Object(thisArg)`：临时属性只能挂在对象上，原始值没有属性槽。\n\n严格模式下这个装箱不会发生，this 就是 1 本身。所以一个 polyfill 想同时贴近两种模式，通常按非严格模式的语义来写——它至少不会崩。'
    }
  ],
  stages: [
    {
      n: 1,
      title: '先做 myCall：临时挂载，调用，清掉',
      think: '第一版不追求完整，只要能把 this 换对、参数传对、临时属性清掉。这三件事成立，call 的语义就成立。',
      hint: 'thisArg 为 null/undefined 时用 globalThis，否则 Object(thisArg)；生成随机键挂 this，以 target[key](...args) 调用，finally 里 delete。',
      code: L1C1,
      test: L1S1,
      diag: [
        '直接调用 this(...args)：this 还是调用处的那个，等于没换。',
        '临时键用固定名字，覆盖了目标对象原有的同名属性。',
        '忘了删临时属性，目标对象上永远多一个函数键。',
        '没处理 null/undefined，往 null 上挂属性直接抛错。'
      ]
    },
    {
      n: 2,
      title: 'myApply：把数组摊开，复用 myCall',
      think: '参数形态不同而已，没必要重写挂载逻辑。把数组摊开再交给 myCall，实现只有一行。',
      hint: 'args 为 null/undefined 时当空数组；用 Array.from 摊开类数组；return this.myCall(thisArg, ...list)。',
      code: L1C2,
      test: L1S2,
      diag: [
        '把数组整体当成一个参数传进去（a 收到了 [1,2]）。',
        '不传第二个参数时直接崩（args.length 读取 undefined）。',
        '重复写了一遍临时挂载逻辑，两处行为开始分叉。'
      ]
    }
  ],
  /**
   * 骨架只放「输入 → 预期」，不放步骤清单。
   *
   * 老版本这里是两行 TODO，其中 TODO 2 讲的是 myApply——可这一关第 1 步只做 myCall，
   * myApply 是第 2 步的事。第 1 步的人看到「把数组摊开交给 myCall」，会以为现在就要写两个。
   * 分阶段之后骨架只描述第 1 步的契约，第 2 步从第 1 步的快照接着写。
   */
  skeleton: `/* 输入 → 预期，中间那一段就是你写的。

   const obj = { name: 'a', hello() { return this.name } }
   obj.hello.myCall({ name: 'b' })
                              → 'b'     调用那一刻，this 是传进来的那个对象

   function add(a, b) { return this.base + a + b }
   add.myCall({ base: 10 }, 1, 2)
                              → 13      后面的参数原样传给原函数

   const target = { base: 1 }
   f.myCall(target)           → 调用结束后，target 上不多出任何键

   who.myCall(null)           → 没传对象时，this 退回全局对象
*/
Function.prototype.myCall = function (thisArg, ...args) {

}`,
  solution: L1C2,
  finalCode: L1C2,
  tests: `${L1S1}\n${L1S2}`
}

const LV2 = {
  id: 'lv2',
  title: 'bind：把 this 钉死，还留一条 new 的后门',
  emoji: '📌',
  xp: 30,
  goal: '实现 Function.prototype.myBind：返回一个新函数，this 被固定、预设参数排在调用参数前面；并且当它被 new 调用时，绑定的 this 让位给新实例。',
  why: 'bind 比 call 多两件事：它不执行，只返回一个「记住 this 的函数」；而且这个函数被 new 调用时，绑定的 this 必须失效——否则构造函数里的 this.x 会写到绑定对象上，实例永远是空的。这条后门是 bind 与 call 最关键的区别。',
  nodes: ['fe.js.oop.this', 'fe.js.oop.prototype'],
  prelude: preludes.lv2,
  thinking: [
    {
      title: '① bind 返回的不是结果，是「约定」',
      md: '`fn.bind(obj)` 与 `fn.call(obj)` 最容易混：后者立刻执行并返回 fn 的返回值，前者什么都不执行，只返回一个新函数，里面记着「以后谁调我都算 obj 调」。\n\n所以实现本质是闭包：把 fn 和 thisArg 关进返回函数的作用域里。这也解释了为什么 bind 之后的函数还能继续被 bind —— 它只是一层层闭包，最外层生效。'
    },
    {
      title: '② 为什么预设参数要拼在前面',
      md: '`fn.bind(obj, 1)(2)` 的语义是 fn(1, 2)，不是 fn(2, 1)。预设参数是「已经定下来的那部分」，调用时给的参数只能往后排。\n\n实现上就是 `preset.concat(later)` 或者 `[...preset, ...later]`，后者更清楚。忘了拼接顺序，测试里参数全错位，但报错信息往往只显示「期望 3 实际 2」，很难一眼看出是哪个参数串了。'
    },
    {
      title: '③ new 的后门：new.target 这条判断',
      md: '被 new 调用的函数里，this 是刚创建的空实例，而它已经被赋了 bound.prototype 作为原型。这时如果把 args 应用回绑定对象，构造逻辑就写错地方了。\n\n所以必须分两条路：`new.target` 有值说明是构造调用，this 用新实例；否则用 thisArg。这一步做完还不够——还得让 `instanceof` 正确，办法是把 bound.prototype 设成 `Object.create(fn.prototype)`，这样 new 出来的实例能一路找到原构造函数。'
    }
  ],
  prereq: [
    {
      title: 'new 到底做了四件事',
      md: '`new Fn(1)` 大致等于：\n\n1. 建一个空对象，原型指向 `Fn.prototype`；\n2. 把这个对象当 this，执行 Fn；\n3. 如果 Fn 返回了对象，就用返回的对象；否则用第 1 步那个；\n4. 把这个对象作为 new 表达式的结果。\n\nbind 要处理的正是第 1、2 步：绑定的函数被 new 时，第 1 步建的原型来自 bound.prototype，第 2 步的 this 是新实例——所以 thisArg 必须被忽略。'
    },
    {
      title: 'new.target：判断「这次是不是 new 调用」',
      md: '函数内部可以用 `new.target`：被 new 调用时它是一个函数（就是被 new 的那个），普通调用时是 `undefined`。\n\n它比「判断 this 是不是某个类的实例」可靠得多，也是实现 bind polyfill 最简单的一条路：一个 if 就能把构造调用和普通调用分开。注意它只存在于函数体内，箭头函数里没有自己的 new.target（继承外层）。'
    }
  ],
  api: [
    {
      name: 'myBind',
      sig: 'fn.myBind(thisArg, ...preset) => 新函数',
      args: 'thisArg：以后谁来当 this（new 调用时失效）；preset：预先固定的参数，排在调用参数之前。',
      returns: '新函数。普通调用时 this 恒为 thisArg；被 new 调用时 this 是新实例，且实例 instanceof 原构造函数为真。',
      example: 'function Point(x) { this.x = x }\nconst Bound = Point.myBind({ note: "无关" }, 2)\nnew Bound().x        // 2\nnew Bound() instanceof Point  // true'
    }
  ],
  usage: '// React 类组件时代的标准写法：把回调的 this 钉在组件上\nthis.handleClick = this.handleClick.bind(this)\n// 预设参数做偏函数：\nconst logError = log.bind(console, "[error]")',
  hints: [
    '第 1 步：返回 function(...later) { return fn.myCall(thisArg, ...preset, ...later) }，先让「钉死 this + 参数前置」成立。',
    '第 2 步：在返回函数里用 new.target 分流，并把 bound.prototype = Object.create(fn.prototype)。'
  ],
  concepts: [
    {
      title: 'bind 之后还能再 bind 吗',
      md: '可以，但只有最外层生效：`fn.bind(a).bind(b)` 里的 b 永远不会成为 this，因为内层闭包里已经把 thisArg 写死成 a。\n\n同理 `new (fn.bind(a))()` 里 a 也会被忽略。这两条都能用「优先级：new > 显式绑定」解释——bind 产生的是显式绑定，而 new 优先级更高。'
    }
  ],
  stages: [
    {
      n: 1,
      title: '返回一个「记住 this」的函数',
      think: '先把闭包那层搭起来：不执行，只返回；this 固定，预设参数拼在前面。这一步不需要考虑 new。',
      hint: 'return function (...later) { return fn.myCall(thisArg, ...preset, ...later) }，注意预设参数在前。',
      code: L2C1,
      test: L2S1,
      diag: [
        '把返回的函数写成了箭头函数：它没有自己的 this，绑定的语义变得含糊。',
        '参数拼接顺序反了（调用参数排到了预设参数前面）。',
        '闭包只记住了 preset，忘了把 thisArg 一起关进去。'
      ]
    },
    {
      n: 2,
      title: 'new 调用时，绑定的 this 让位',
      think: '最后补 new 这条后门。判断靠 new.target，原型靠 Object.create 接上——两件事缺一个，instanceof 或属性落点就会错。',
      hint: 'function bound(...later) { const args = preset.concat(later); if (new.target) return fn.myApply(this, args); return fn.myApply(thisArg, args) }；再写 bound.prototype = Object.create(fn.prototype)。',
      code: L2C2,
      test: L2S2,
      diag: [
        '没判断 new.target：构造函数把属性写到了绑定的那个对象上，实例是空的。',
        'bound.prototype 没接上，new 出来的实例 instanceof 原构造函数为 false。',
        '把 bound.prototype 直接赋成 fn.prototype，实例与原型链共享，原型上一改全会受影响。'
      ]
    }
  ],
  /**
   * 骨架只描述第 1 步（钉死 this + 预设参数），「被 new 调用」留到第 2 步。
   *
   * 老版本两个 TODO 一起摆在起点：第 1 步的人照 TODO 2 去写 new 那套，会先卡在
   * instanceof 上——而这一步根本还不验它。
   */
  skeleton: `/* 这一步只做「返回一个把 this 钉死的函数」，被 new 调用那一套下一步再说。

   输入 → 预期
   const obj = { name: 'bound' }
   function who() { return this.name }
   const fn = who.myBind(obj)
   fn()                       → 'bound'
   fn.myCall({ name: '别的' })→ 'bound'   再换 this 也撬不动了

   function join(a, b, c) { return [a, b, c].join('-') }
   join.myBind(null, 1, 2)(3) → '1-2-3'   预设参数在前，调用参数在后

   function mul(a, b) { return a * b }
   const double = mul.myBind(null, 2)
   double(3), double(4)       → 6 然后 8   每次调用互不影响
*/
Function.prototype.myBind = function (thisArg, ...preset) {

}`,
  solution: L2C2,
  finalCode: L2C2,
  tests: `${L2S1}\n${L2S2}`
}

export default {
  id: 'mini-this-bind',
  version: 3,
  title: '手写 call / apply / bind',
  emoji: '🪢',
  domain: 'fe',
  xp: 60,
  tagline: '2 关：先让 call/apply 把 this 换对，再做 bind 的闭包与「被 new 时 this 让位」这条后门。',
  stack: ['JavaScript'],
  intro: 'this 指向是 JS 里最容易被背成口诀、却最容易写错的东西。这个项目不背口诀：直接动手把 call / apply / bind 实现一遍——临时挂载为什么能换掉 this、临时属性为什么必须用 finally 清、bind 为什么是闭包、被 new 时那条后门为什么非留不可。写完这四条，this 的规则就不再是记忆，而是你自己推出来的。',
  outcome: '你能实现 call / apply / bind 并解释每一步的必要性：为什么临时键要随机、为什么删除要放 finally、为什么 apply 复用 call、为什么 bind 被 new 调用时要忽略绑定的 this、instanceof 为什么靠 Object.create 接原型。',
  levels: [LV1, LV2]
}