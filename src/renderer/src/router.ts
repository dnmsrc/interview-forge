import { createRouter, createWebHashHistory } from 'vue-router'

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'home', component: () => import('./views/HomeView.vue'), meta: { title: '今日', icon: '🔥' } },
    // 手写代码：卡片墙 → 点进去直接进工作台（老程序员陪练）
    { path: '/handwrite', name: 'handwrite', component: () => import('./views/HandWriteView.vue'), meta: { title: '手写代码', icon: '⌨️' } },
    { path: '/handwrite/:id', name: 'handwrite-work', component: () => import('./views/HandWriteWorkView.vue'), meta: { title: '工作台', icon: '⌨️' } },
    // 旧的关卡模式退居二线：地图与通电台仍可直达（/map、/:levelId），但列表不再进它们。
    // 留着是因为那套内容（每步的测试、诊断）还是这些题的资料库，删了等于把素材扔掉。
    { path: '/handwrite/:id/map', name: 'handwrite-detail', component: () => import('./views/HandWriteDetailView.vue'), meta: { title: '关卡地图', icon: '⌨️' } },
    { path: '/handwrite/:id/:levelId', name: 'handwrite-level', component: () => import('./views/HandWriteLevelView.vue'), meta: { title: '通电台', icon: '⌨️' } },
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
