/**
 * 路由表与全局登录/角色守卫。使用 hash 模式，刷新页面不会向后端请求具体路径。
 * 被谁使用：main.ts 安装到根实例；App.vue 通过 <router-view> 渲染页面。
 * 关键边界：/login 为公开页并使用 auth 布局；其余页面必须有 token；首次进入受保护页时
 * 若 store 中没有 user 会先 fetchMe()；/workbench 要求坐席角色，/admin 要求管理员；
 * 未登录访问会带 redirect 查询参数，登录页当前未消费该参数，统一登录后去 /chat。
 */

// 引入路由工厂和 hash 历史模式。
import { createRouter, createWebHashHistory } from 'vue-router';
// 引入用户 store；注意必须在 Pinia 安装后才能调用。
import { useUserStore } from '../stores/user';

// 创建路由实例。
const router = createRouter({
  // 使用 hash 路由，地址形如 #/chat，部署时无需后端配置 history fallback。
  history: createWebHashHistory(),
  // 路由表：根路径重定向到聊天页。
  routes: [
    // 根路径统一进入消息页。
    { path: '/', redirect: '/chat' },
    // 登录/注册页：公开访问，使用无顶栏的 auth 布局。
    { path: '/login', component: () => import('../views/Login.vue'), meta: { public: true, layout: 'auth' } },
    // 消息页：登录后默认落地页，单聊/群聊/客服会话都在这里。
    { path: '/chat', component: () => import('../views/Chat.vue') },
    // 工单页：登录用户可查看和创建工单。
    { path: '/tickets', component: () => import('../views/Tickets.vue') },
    // 坐席工作台：meta.agent 交给全局守卫做角色校验。
    { path: '/workbench', component: () => import('../views/Workbench.vue'), meta: { agent: true } },
    // 管理后台：meta.admin 仅管理员可进入。
    { path: '/admin', component: () => import('../views/Admin.vue'), meta: { admin: true } },
  ],
});

// 注册全局前置守卫，返回 false/路由对象可中断或改写导航。
router.beforeEach(async (to) => {
  // 每次导航都重新取 store，确保拿到当前活动 Pinia 实例。
  const store = useUserStore();
  // 公开页面直接放行。
  if (to.meta.public) return true;
  // 没有 token 时跳登录页，并记录原目标地址供后续使用。
  if (!store.token) return { path: '/login', query: { redirect: to.fullPath } };
  // 有 token 但内存中没有用户资料（如刷新页面），先补拉一次。
  if (!store.user) {
    // 补拉过程可能因 token 过期而失败。
    try {
      // 调用 /auth/me 恢复用户资料。
      await store.fetchMe();
    // 补拉失败说明 token 已失效或用户不可用。
    } catch {
      // 清理失败状态由 store.fetchMe 完成，这里只负责重定向。
      return { path: '/login' };
    }
  }
  // 管理页需要 ADMIN 角色，普通用户回消息页。
  if (to.meta.admin && !store.isAdmin) return { path: '/chat' };
  // 工作台需要坐席角色（AGENT/SUPERVISOR/ADMIN）。
  if (to.meta.agent && !store.isAgent) return { path: '/chat' };
  // 校验通过，允许导航。
  return true;
});

// 导出路由实例供 main.ts 安装。
export default router;