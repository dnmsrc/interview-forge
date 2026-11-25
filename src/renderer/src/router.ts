import { createRouter, createWebHashHistory } from 'vue-router'

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'home', component: () => import('./views/HomeView.vue'), meta: { title: '今日', icon: '🔥' } },
    // 手写代码：卡片墙 → 点进去直接进工作台（老程序员陪练）
    { path: '/handwrite', name: 'handwrite', component: () => import('./views/HandWriteView.vue'), meta: { title: '手写代码', icon: '⌨️' } },
    { path: '/handwrite/:id', name: 'handwrite-work', component: () => import('./views/HandWriteWorkView.vue'), meta: { title: '工作台', icon: '⌨️' } },
    // 手写题不再有「关卡」：一道题就是一张白纸 + bot 陪练，量的是花多久、写没写成。
    // 旧的关卡地图（/map）与通电台（/:levelId）两条路由撤掉了——它们把一道题切成多关，
    // 和现在「不限制他分几步写」的定位冲突。视图文件与内容素材保留在仓库里，不再可达。
    // 项目闯关：**暂时下线**（2026-11-22）。保留下面四条被注释的路由与视图文件，
    // 后期可能整套替换，删掉等于把做过的关卡内容与课件一起扔掉。
    // 现在保留一条前缀重定向：旧链接、书签、详情页里的进关按钮点过来都会回到首页，
    // 而不是落到 404 —— 让人以为应用坏了。
    { path: '/projects/:pathMatch(.*)*', redirect: '/' },
    // { path: '/projects', name: 'projects', component: () => import('./views/ProjectView.vue'), meta: { title: '项目闯关', icon: '⚡' } },
    // { path: '/projects/:projectId', name: 'project', component: () => import('./views/ProjectBoardView.vue'), meta: { title: '项目闯关', icon: '⚡' } },
    // // 关卡情报（详情页）：进关之前先看这一关是什么、要带哪些前置知识。
    // { path: '/projects/:projectId/:levelId/guide', name: 'project-guide', component: () => import('./views/ProjectLevelGuideView.vue'), meta: { title: '关卡情报', icon: '⚡' } },
    // { path: '/projects/:projectId/:levelId', name: 'project-level', component: () => import('./views/ProjectLevelView.vue'), meta: { title: '关卡', icon: '⚡' } },
    { path: '/placement', name: 'placement', component: () => import('./views/PlacementView.vue'), meta: { title: '入门摸底', icon: '🧭' } },
    { path: '/practice', name: 'practice', component: () => import('./views/PracticeView.vue'), meta: { title: '练习', icon: '📝' } },
    { path: '/mistakes', name: 'mistakes', component: () => import('./views/WrongBookView.vue'), meta: { title: '错题本', icon: '📕' } },
    { path: '/exam', name: 'exam', component: () => import('./views/ExamView.vue'), meta: { title: '闭卷考试', icon: '⏱️' } },
    { path: '/graph', name: 'graph', component: () => import('./views/GraphView.vue'), meta: { title: '知识图谱', icon: '🕸️' } },
    // 知识星海：与 /graph 并列的实验版三维全景。老图谱保留不动，等这版验证过再决定去留。
    { path: '/atlas', name: 'atlas', component: () => import('./views/AtlasView.vue'), meta: { title: '知识星海', icon: '🌌' } },
    { path: '/dashboard', name: 'dashboard', component: () => import('./views/DashboardView.vue'), meta: { title: '数据面板', icon: '📈' } },
    { path: '/bank', name: 'bank', component: () => import('./views/BankView.vue'), meta: { title: '题库与版本', icon: '🗂️' } },
    { path: '/settings', name: 'settings', component: () => import('./views/SettingsView.vue'), meta: { title: '设置', icon: '⚙️' } },
    { path: '/:pathMatch(.*)*', redirect: '/' }
  ]
})

router.afterEach((to) => {
  const t = (to.meta?.title as string) ?? ''
  document.title = t ? `${t} · 练习册` : '练习册'
})
