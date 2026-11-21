import { createRouter, createWebHashHistory } from 'vue-router'

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'home', component: () => import('./views/HomeView.vue'), meta: { title: '今日', icon: '🔥' } },
    // 手写代码：卡片墙 → 点进去一道题的关卡地图
    { path: '/handwrite', name: 'handwrite', component: () => import('./views/HandWriteView.vue'), meta: { title: '手写代码', icon: '⌨️' } },
    { path: '/handwrite/:id', name: 'handwrite-detail', component: () => import('./views/HandWriteDetailView.vue'), meta: { title: '关卡地图', icon: '⌨️' } },
    // 手写题的关卡：不复用项目闯关的工作台，单独一张「通电台」。
    // 判题、阶段进度、草稿仍走同一个项目（内容里的 project 字段），只是界面为手写题重做。
    { path: '/handwrite/:id/:levelId', name: 'handwrite-level', component: () => import('./views/HandWriteLevelView.vue'), meta: { title: '通电台', icon: '⌨️' } },
    // 项目闯关：先给用户一个「直接动手写」的入口，和做题体系并行存在
    { path: '/projects', name: 'projects', component: () => import('./views/ProjectView.vue'), meta: { title: '项目闯关', icon: '⚡' } },
    { path: '/projects/:projectId', name: 'project', component: () => import('./views/ProjectBoardView.vue'), meta: { title: '项目闯关', icon: '⚡' } },
    // 关卡情报（详情页）：进关之前先看这一关是什么、要带哪些前置知识。
    // 放在关卡路由之前：段数不同本不冲突，但读起来「先情报后动手」更清楚。
    { path: '/projects/:projectId/:levelId/guide', name: 'project-guide', component: () => import('./views/ProjectLevelGuideView.vue'), meta: { title: '关卡情报', icon: '⚡' } },
    { path: '/projects/:projectId/:levelId', name: 'project-level', component: () => import('./views/ProjectLevelView.vue'), meta: { title: '关卡', icon: '⚡' } },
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
