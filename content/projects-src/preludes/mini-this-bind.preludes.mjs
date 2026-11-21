/**
 * mini-this-bind 的进关第一屏。
 *
 * 第 1 关：方法被「拿出来」单独调用，this 就没了；
 * 第 2 关：把它交出去当回调，麻烦升级成「交出去之前就得钉死」。
 */

export const preludes = {
  lv1: {
    question: '把方法从对象上「拿出来」再调用，凭什么 this 就没了？',
    route: '这条路怎么一步步逼到「临时挂载」',
    scene: {
      title: '同一个函数，两个调用处',
      code: `const counter = {
  n: 0,
  inc() { return ++this.n }
}

const inc = counter.inc   // 只是把函数取出来，没有调用
inc()                     // 这一次调用，左边没有对象

log(counter.n)            // 0 —— counter 根本没被加`,
      view: [
        { label: 'counter.n', value: '0' },
        { label: 'inc() 里的 this', value: '不是 counter', stale: true, tag: '对不上' },
      ],
      note: 'this 不属于函数，属于「这一次调用」：谁在调用点左边，谁就是 this。',
    },
    ask: [
      '有什么办法能指定「这一次让谁当 this」？',
      '如果想让 1 或 "x" 这种原始值当 this，做得到吗？',
    ],
    approach: [
      {
        idea: '把方法复制到目标对象上，再 obj.inc() 调用',
        flaw: '能跑，但每换一次上下文就得复制一次；而且你正在改别人的对象结构，用完还得删 —— 删漏了就永久多一个键。',
      },
      {
        idea: '用箭头函数包一层：() => counter.inc()',
        flaw: '箭头函数没有自己的 this，包完用的还是外层；而且它把「哪个对象」写死在代码里了，不是通用能力。',
      },
      {
        idea: '临时把函数挂在目标对象上，以方法形式调用，再删掉',
        flaw: '这就是 call 的实现。两个细节决定它对不对：临时键要用随机名（避免覆盖目标对象原有属性），删除必须放 finally（函数抛错时也要清）。',
      },
    ],
    landing: '所以这一关先做 myCall（换 this 的那个核心动作），再让 myApply 只负责一件事：把数组摊开。',
  },

  lv2: {
    question: '把方法交出去当回调，为什么构造函数写不进实例？',
    route: '这条路怎么一步步逼到「闭包 + new 后门」',
    scene: {
      title: '同一个 bind 函数，两种用法',
      code: `// 用第 1 关写好的 myCall，拼一个「朴素版 bind」
Function.prototype.naiveBind = function (thisArg, ...preset) {
  const fn = this
  return function (...later) {
    return fn.myCall(thisArg, ...preset, ...later)
  }
}

function Point(x) { this.x = x }

const other = { x: '沾光了' }
const Bound = Point.naiveBind(other, 2)

const p = new Bound()
log(p.x)          // undefined —— 实例是空的
log(other.x)      // 2         —— 构造参数写到了别的对象上`,
      view: [
        { label: 'p.x', value: 'undefined', stale: true, tag: '没写进去' },
        { label: 'other.x', value: '2 · 被写坏' },
      ],
      note: '朴素版 bind 把 this 钉死了，可 new 的语义是「this 必须是新实例」—— 两条规则撞在一起。',
    },
    ask: [
      'bind 和 call 的区别，只是「返不返回函数」吗？',
      '被 new 调用时，钉死的 this 该不该让位？让位之后 instanceof 还成立吗？',
    ],
    approach: [
      {
        idea: '在每个调用点写 self = this 或 fn.call(this)',
        flaw: '漏一处就丢一次 this，而且每个调用点都要记得 —— 这类「靠人记」的约束在团队里活不过三个月。',
      },
      {
        idea: '用箭头函数定义方法，this 跟着定义处走',
        flaw: '能修好回调，但箭头函数不能 new、也拿不到动态 this，不通用；而且这等于改了方法本身的写法，不是「绑定」的能力。',
      },
      {
        idea: 'bind：返回一个闭包，把 thisArg 关在里面',
        flaw: '这就是这一关的做法。闭包里记住 fn 与 thisArg，调用时把预设参数拼在前面；但这时 new 还用不了 —— 必须先分流。',
      },
      {
        idea: '用 new.target 分流，再把原型接上',
        flaw: '被 new 调用时 new.target 有值，此时 this 已经是新实例，绑定的 thisArg 让位；还要让 bound.prototype = Object.create(fn.prototype)，否则 new 出来的实例 instanceof 原构造函数是 false。',
      },
    ],
    landing: '所以这一关先做闭包版 bind（钉死 this + 预设参数），再补 new.target 那条后门和原型链。',
  },
}