/**
 * 登录用户 Pinia store：维护访问令牌、当前用户资料和登录加载态。
 * 被谁使用：路由守卫、App 顶栏、登录页、聊天页、工作台和工单页。
 * 关键边界：token 初始值从 localStorage 恢复，user 只存在内存中，刷新页面后由路由守卫
 * 调用 fetchMe() 补全；clearSession 同时清理内存和 localStorage；logout 即使接口失败也会本地登出；
 * isAgent 包含 AGENT/SUPERVISOR/ADMIN，isAdmin 仅 ADMIN。
 */

// 引入 Pinia 的 defineStore，用于定义用户会话 store。
import { defineStore } from 'pinia';
// 引入认证 API，登录、注册、当前用户和登出都走这里。
import { authApi } from '../api';
// 引入会话载荷与用户资料类型。
import type { LoginResp, UserInfo } from '../api/types';

// 定义 id 为 user 的 store，所有组件共享同一份登录态。
export const useUserStore = defineStore('user', {
  // 初始状态：token 从本地存储恢复，user 等待接口补全。
  state: () => ({
    // 访问令牌；刷新页面后仍能保持登录，但有效性由后端校验。
    token: localStorage.getItem('imhub.token') || '',
    // 当前用户资料；未请求 /auth/me 前为 null。
    user: null as UserInfo | null,
    // 登录/注册请求进行中标记，用于按钮 loading 和防重复提交。
    loading: false,
  }),
  // 派生状态：角色判断和展示名。
  getters: {
    // 只要本地有 token 就视为已登录，真实有效性由后续接口校验。
    isLoggedIn: (state) => Boolean(state.token),
    // 坐席相关角色：普通坐席、主管、管理员都可进入工作台。
    isAgent: (state) =>
      // 角色白名单与后端约定一致，新增角色需同步这里。
      Boolean(state.user && ['AGENT', 'SUPERVISOR', 'ADMIN'].includes(state.user.role)),
    // 仅管理员可进入管理后台。
    isAdmin: (state) => state.user?.role === 'ADMIN',
    // 展示名优先昵称，其次用户名，最后空串兜底。
    displayName: (state) => state.user?.nickname || state.user?.username || '',
  },
  // 会话操作：写入登录结果、拉取资料、清理和登出。
  actions: {
    // 把登录/注册返回的 token 和用户资料同时写入内存与 localStorage。
    applySession(session: LoginResp) {
      // 更新内存中的访问令牌，请求拦截器不直接读 store，故还需写 localStorage。
      this.token = session.accessToken;
      // 缓存用户资料，供角色判断和界面展示。
      this.user = session.user;
      // 持久化访问令牌，刷新页面后由 state 初始化恢复。
      localStorage.setItem('imhub.token', session.accessToken);
      // 持久化刷新令牌，供请求层 401 时单飞刷新。
      localStorage.setItem('imhub.refresh', session.refreshToken);
    },
    // 登录动作：负责 loading 状态、调用接口和写入会话。
    async login(username: string, password: string) {
      // 标记加载中，登录按钮据此显示 loading。
      this.loading = true;
      // 无论成功失败都要复位 loading。
      try {
        // 调用后端登录接口，拿到双 token 和用户资料。
        const session = await authApi.login(username, password);
        // 写入 store 和 localStorage。
        this.applySession(session);
        // 返回用户资料，登录页可据此提示欢迎语。
        return session.user;
      // finally 保证异常时也解除 loading。
      } finally {
        // 请求结束后复位加载态。
        this.loading = false;
      }
    },
    // 注册动作：与登录共用会话写入逻辑，注册成功后直接进入系统。
    async register(payload: { username: string; password: string; nickname?: string; role?: string }) {
      // 标记注册请求进行中。
      this.loading = true;
      // 保证异常时解除 loading。
      try {
        // 调用注册接口；role 不传时由后端决定默认角色。
        const session = await authApi.register(payload);
        // 注册成功即视为登录，写入双 token。
        this.applySession(session);
        // 返回新用户资料。
        return session.user;
      // finally 保证异常时解除 loading。
      } finally {
        // 请求结束后复位加载态。
        this.loading = false;
      }
    },
    // 拉取当前用户资料；路由守卫在首次进入受保护页面时调用。
    async fetchMe() {
      // 没有 token 时不发请求，直接返回 null。
      if (!this.token) return null;
      // 请求失败时需要清理登录态并向上抛出，让守卫跳转登录页。
      try {
        // 调用 /auth/me 获取最新用户资料。
        const user = await authApi.me();
        // 写入 store，后续角色判断和界面即可使用。
        this.user = user;
        // 返回资料给调用方。
        return user;
      // 401 或其他异常都说明当前会话不可用。
      } catch (error) {
        // 清理内存和 localStorage 中的登录态。
        this.clearSession();
        // 继续抛出异常，由路由守卫决定跳转。
        throw error;
      }
    },
    // 清空登录态：内存和 localStorage 一起清理，避免残留 token 被继续使用。
    clearSession() {
      // 清空内存中的访问令牌。
      this.token = '';
      // 清空当前用户资料。
      this.user = null;
      // 删除持久化的访问令牌。
      localStorage.removeItem('imhub.token');
      // 删除持久化的刷新令牌。
      localStorage.removeItem('imhub.refresh');
    },
    // 登出：先尽力通知后端失效令牌，再无条件清理本地状态。
    async logout() {
      // 后端登出失败不应阻塞用户退出。
      try {
        // 调用登出接口。
        await authApi.logout();
      // 忽略网络错误或后端异常。
      } catch {
        // 登出失败无需提示，本地清理才是关键。
        // ignore
      }
      // 无论接口是否成功，都清理本地会话。
      this.clearSession();
    },
  },
});