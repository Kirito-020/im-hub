/**
 * 应用入口：创建 Vue 根实例，按 Pinia → Router → Element Plus 的顺序装配全局依赖，
 * 并把 Element Plus 语言包固定为简体中文，最后挂载到 index.html 的 #app 节点。
 *
 * 被谁使用：index.html 通过 /src/main.ts 加载；所有页面、store、路由和 WebSocket 单例
 * 都运行在这个根实例中。
 * 关键边界：Pinia 必须先于 router 安装，否则路由守卫里的 useUserStore() 拿不到活动实例；
 * 这里不主动恢复用户资料，登录态由路由守卫调用 store.fetchMe() 延迟补全。
 */

// 引入 Vue 3 的应用工厂，用于创建根实例。
import { createApp } from 'vue';
// 引入 Pinia 工厂，注册全局状态容器。
import { createPinia } from 'pinia';
// 引入 Element Plus 插件，全局注册 UI 组件。
import ElementPlus from 'element-plus';
// 引入 Element Plus 的简体中文语言包，统一分页、弹窗等内置文案。
import zhCn from 'element-plus/es/locale/lang/zh-cn';
// 引入 Element Plus 基础样式，必须早于项目自定义样式，便于后者覆盖。
import 'element-plus/dist/index.css';
// 引入项目全局样式（布局、聊天、工作台、响应式断点等）。
import './styles.css';
// 引入根组件 App.vue，作为整个应用的路由外壳。
import App from './App.vue';
// 引入路由实例，挂载后由 hash 路由决定渲染哪个页面。
import router from './router';

// 创建根应用实例，后续插件、路由和组件树都挂载到该实例。
const app = createApp(App);
// 先安装 Pinia，保证路由守卫和组件内部可以正常使用 store。
app.use(createPinia());
// 安装路由；首次导航会触发全局守卫做登录态和角色校验。
app.use(router);
// 全局安装 Element Plus，并指定中文语言包。
app.use(ElementPlus, { locale: zhCn });
// 挂载到 #app，启动前端应用。
app.mount('#app');