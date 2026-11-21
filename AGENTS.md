# 项目开发规则（给 agent 与协作者）

## 一、绝不抢用户焦点（硬性）

用户经常在全屏游戏里，等我的验证结果。任何创建可见窗口的动作都会把他顶回桌面，
这是**不可接受的副作用**，不是「小打扰」。

- agent 起实例一律静默：`npm run dev:bg -- --hidden`
  - 窗口完全不显示（任务栏也没有），只留 CDP；渲染和 `Page.captureScreenshot` 照常工作
  - 依据：`src/main/index.ts` 的 `paintWhenInitiallyHidden: true` + `webContents.setBackgroundThrottling(false)`
- 跑 QA 脚本前加 `QA_QUIET=1`：否则 `scripts/qa/cdp.mjs` 会 `Page.bringToFront`，
  那一下就等于把游戏顶出去
- 只有「用户自己想看/想手动操作」时才用 `--focus`；是否要可见窗口，由用户决定，不要替他决定
- 交付视觉结果靠 CDP 截图，不要靠人肉盯着窗口说「你看」

## 二、验证 UI 时不要重启实例

- 改 renderer（`*.vue`、样式、router、store）：Vite HMR 立刻生效，**不重启**
- 改 `src/main`、`src/preload`：`scripts/dev.mjs` 已经给 electron-vite 加上 `-w`，会自动重建并重启 Electron；
  重启会重建窗口，所以先确认实例是 `--hidden` 起的，否则那一次重启就会弹窗
  - 反例（真实踩过）：`electron-vite` 的 `dev` 默认**只**让 renderer 走 HMR、不监听 main/preload。
    没加 `-w` 时改主进程代码，`out/main` 不重建，页面继续跑旧主进程——表现为「代码明明改了，
    行为一点没变」。判断方法很简单：看 `out/main/index.js` 的 mtime，没变就是没重建
- 动手前先查有没有实例：`netstat -ano | findstr :9222`。有就复用，没有才起
- 起多个实例用 `--instance=N`（CDP 端口 = 9222 + N - 1）
- **别用 `taskkill /T` 杀 CDP 端口对应的 PID**：Electron 的进程树互相咬着，`/T` 会连带杀掉
  别的实例的 renderer（实测把用户的可见窗口一起带走了）。要重启就按 PID 精确杀 electron 主进程 + dev.mjs + electron-vite 三个，再重起

## 三、常用命令

```bash
npm run dev:bg -- --hidden            # agent 默认：不显示窗口 + CDP 9222
npm run dev:bg -- --instance=2 --hidden
npm run dev:bg -- --focus             # 可见窗口（用户要看时）
npm run dev                           # 前台开发（用户自己用，会正常抢焦点）

QA_QUIET=1 node scripts/qa/r58-bench.mjs   # 任意 QA 脚本
npm run typecheck
```

## 四、截图验证的写法

```js
import { Cdp, sleep } from './scripts/qa/cdp.mjs'
const cdp = await Cdp.connect()   // QA_QUIET=1 时不会抢前台
await cdp.metrics(1444, 881)
await cdp.nav('/handwrite/xxx/lv2')
await sleep(2400)
await cdp.shot('data/qa/xxx.png')
await cdp.close()
```