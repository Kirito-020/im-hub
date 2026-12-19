<!--
App.vue —— 应用外壳：区分登录布局与主布局，渲染顶部导航、WebSocket 状态灯、通知中心、
用户菜单和移动端底部导航，并在这里建立全局 WebSocket 连接、轮询未读数。
被谁使用：main.ts 挂载为根组件；所有通过 router 渲染的页面都嵌在它的 router-view 中。
关键边界：登录页使用 auth 布局，不建立 WebSocket；有 token 的主布局才连接；连接状态来自
socket.onStatus；通知弹窗与未读数走 notifyApi；全局 auth-expired 事件会清会话、关连接并跳登录；
CS_ACCEPTED 的监听没有保存取消函数，组件卸载时不会被移除。
-->

<script setup lang="ts">
// 引入组合式 API：computed 派生导航，onMounted/onUnmounted 管理连接与监听器，ref 保存本地状态。
import { computed, onMounted, onUnmounted, ref } from 'vue';
// 引入路由钩子：读取当前路由布局、判断激活导航并执行跳转。
import { useRoute, useRouter } from 'vue-router';
// 引入 Element Plus 的消息与通知组件，用于登录过期提示和站内通知弹窗。
import { ElMessage, ElNotification } from 'element-plus';
// 引入当前用户 store，用于判断角色、展示昵称和控制退出登录。
import { useUserStore } from './stores/user';
// 引入全局 WebSocket 单例，App 负责首次连接并监听通知事件。
import { socket } from './ws/socket';
// 引入聊天与通知 API，用于轮询未读数和加载通知列表。
import { chatApi, notifyApi, userApi } from './api';

// 当前路由对象，用于判断是否为 auth 布局以及高亮导航。
const route = useRoute();
// 当前路由实例，用于跳转登录、消息页和退出后的页面切换。
const router = useRouter();
// 当前用户 store，顶栏展示和角色菜单都依赖它。
const store = useUserStore();

// 登录/注册页使用 auth 布局：不渲染顶栏，也不建立 WebSocket。
const isAuthLayout = computed(() => route.meta.layout === 'auth');
// WebSocket 连接状态，驱动顶栏状态灯的颜色和提示。
const wsStatus = ref<'idle' | 'connecting' | 'open' | 'closed'>('idle');
// 当前用户全部会话的未读总数，显示在“消息”导航角标。
const unread = ref(0);
// 通知中心列表；打开弹层时按未读条件重新加载。
const notices = ref<Array<any>>([]);
// 未读通知数量，显示在铃铛角标。
const noticeCount = ref(0);
// 通知弹层可见标记；openNotices 会置 true，但当前模板未把该值绑定到 el-popover。
const noticeVisible = ref(false);
// 个人资料弹窗是否可见；从用户菜单“编辑资料”打开。
const profileVisible = ref(false);
// 资料保存中标记，防止重复提交。
const profileSaving = ref(false);
// 资料表单：昵称与头像 URL，打开弹窗时从 store 回填。
const profileForm = ref({ nickname: '', avatar: '' });
// 隐藏的文件选择框，点头像时触发，选完立即上传。
const avatarInput = ref<HTMLInputElement | null>(null);

// 主导航项：消息和工单对所有登录用户开放，工作台和管理页按角色动态追加。
const navItems = computed(() => {
  // 基础导航先放入消息和工单两个入口。
  const items = [
    // 消息页展示所有单聊、群聊和客服会话。
    { path: '/chat', label: '消息', icon: '💬', match: '/chat' },
    // 工单页展示当前用户可见的工单列表。
    { path: '/tickets', label: '工单', icon: '🎫', match: '/tickets' },
  ];
  // 坐席/主管/管理员额外看到工作台入口。
  if (store.isAgent) items.push({ path: '/workbench', label: '工作台', icon: '🎧', match: '/workbench' });
  // 仅管理员额外看到管理后台入口。
  if (store.isAdmin) items.push({ path: '/admin', label: '管理', icon: '📊', match: '/admin' });
  // 返回最终导航数组，角色变化时 computed 会自动重算。
  return items;
});

// 根据当前路径匹配导航项；子路径（如 /tickets/1）也会归到对应一级菜单。
const activePath = computed(() => {
  // 找到第一个 match 前缀与当前路径匹配的导航项。
  const found = navItems.value.find((item) => route.path.startsWith(item.match));
  // 没有匹配时默认高亮消息页。
  return found?.path || '/chat';
});

// NOTIFY 事件的取消订阅函数，卸载时需要调用。
let offNotify: (() => void) | undefined;
// WebSocket 状态监听的取消函数，卸载时需要调用。
let offStatus: (() => void) | undefined;
// 上次弹出“登录已过期”的时间戳，用于 3 秒内去重，避免并发 401 连续弹窗。
let expiredToastAt = 0;

// 全局登录过期处理：清理会话、关闭连接、跳登录页，并做提示节流。
function onAuthExpired() {
  // 清空 Pinia 和 localStorage 中的 token 与用户资料。
  store.clearSession();
  // 关闭 WebSocket，避免带着失效 token 继续重连。
  socket.close();
  // 已经在登录页时不再重复跳转。
  if (route.path !== '/login') {
    // 用 replace 避免用户点返回又回到失效页面。
    router.replace('/login');
  }
  // 记录当前时间，用于判断是否在 3 秒提示窗口内。
  const now = Date.now();
  // 距上次提示超过 3 秒才再次弹出，抑制并发 401 的重复提示。
  if (now - expiredToastAt > 3000) {
    // 更新节流时间戳。
    expiredToastAt = now;
    // 提示用户重新登录。
    ElMessage.warning('登录已过期，请重新登录');
  }
}

// 请求层刷新 token 后广播事件，这里把新 token 同步回 Pinia。
function onTokenRefreshed(event: Event) {
  // 从 CustomEvent.detail 中取出刷新后的访问令牌。
  const token = (event as CustomEvent).detail;
  // 只有拿到非空 token 才更新，避免异常事件覆盖现有登录态。
  if (token) store.token = token;
}

// 组件挂载后：注册全局事件，并在主布局且已登录时建立 WebSocket、加载未读。
onMounted(async () => {
  // 监听请求层广播的登录过期事件。
  window.addEventListener('imhub:auth-expired', onAuthExpired);
  // 监听请求层广播的 token 刷新事件。
  window.addEventListener('imhub:token-refreshed', onTokenRefreshed);
  // 登录页或未登录状态不建立连接，直接结束初始化。
  if (isAuthLayout.value || !store.token) return;
  // 订阅连接状态，用于顶栏状态灯实时变色。
  offStatus = socket.onStatus((status) => {
    // 把 socket 的状态写回本地 ref。
    wsStatus.value = status as any;
  });
  // 获取票据并建立 WebSocket；内部会处理重连和心跳。
  await socket.connect();
  // 监听站内通知事件，收到后弹窗并刷新未读列表。
  offNotify = socket.on('NOTIFY', (data) => {
    // 弹出 Element Plus 通知，4 秒后自动消失。
    ElNotification({ title: data.title, message: data.content, type: 'info', duration: 4000 });
    // 通知数先本地加一，给用户即时反馈。
    noticeCount.value += 1;
    // 再向后端拉取最新未读列表，校正本地数字。
    loadNotices();
  });
  // 客服被接入时给用户一个成功提示。
  socket.on('CS_ACCEPTED', () => ElMessage.success('客服已接入'));
  // 首次加载未读消息数和未读通知数。
  refreshUnread();
  // 每 20 秒轮询一次未读数，弥补 WebSocket 通知之外的数量变化。
  const timer = window.setInterval(refreshUnread, 20000);
  // 组件卸载时清理轮询定时器；该钩子只在卸载时执行一次。
  onUnmounted(() => window.clearInterval(timer));
});

// 组件卸载：移除 window 事件和 WebSocket 监听，防止重复注册和内存泄漏。
onUnmounted(() => {
  // 移除登录过期事件监听。
  window.removeEventListener('imhub:auth-expired', onAuthExpired);
  // 移除 token 刷新事件监听。
  window.removeEventListener('imhub:token-refreshed', onTokenRefreshed);
  // 取消 NOTIFY 事件订阅（如果已注册）。
  offNotify?.();
  // 取消连接状态订阅（如果已注册）。
  offStatus?.();
});

// 拉取未读汇总：消息总数来自 chatApi，通知数来自 notifyApi。
async function refreshUnread() {
  // 未登录时不发请求。
  if (!store.token) return;
  // 轮询失败保持上一次数字，不打断主流程。
  try {
    // 获取全部会话的未读消息总数。
    const data = await chatApi.unread();
    // 写入消息导航角标。
    unread.value = data.total;
    // 获取未读通知数量。
    const notice = await notifyApi.unreadCount();
    // 写入铃铛角标。
    noticeCount.value = notice.count;
  // 轮询失败时静默忽略，避免后台请求失败频繁打扰用户。
  } catch {
    // ignore
  }
}

// 加载未读通知列表；失败时清空，避免弹层展示过期数据。
async function loadNotices() {
  // 请求未读通知列表。
  try {
    // 成功后替换通知列表。
    notices.value = await notifyApi.list(true);
  // 请求失败时回退为空列表。
  } catch {
    // 弹层显示“暂无未读通知”。
    notices.value = [];
  }
}

// 打开通知弹层时先展示，再拉取最新未读通知。
async function openNotices() {
  // 立即打开弹层，避免等待网络造成点击无反馈。
  noticeVisible.value = true;
  // 拉取最新未读列表并刷新面板。
  await loadNotices();
}

// 将全部通知标记为已读，并清空本地列表与角标。
async function markAllRead() {
  // 调用后端全部已读接口。
  await notifyApi.readAll();
  // 本地角标立即归零。
  noticeCount.value = 0;
  // 清空未读列表，弹层显示空状态。
  notices.value = [];
}

// 单条通知标记已读：从列表移除并同步角标。
async function markOneRead(notice: { id: number }) {
  try {
    await notifyApi.read(notice.id);
    // 只移除这一条，其他未读保持不变。
    notices.value = notices.value.filter((item) => item.id !== notice.id);
    // 角标至少为 0。
    noticeCount.value = Math.max(0, noticeCount.value - 1);
  } catch {
    // 失败时保留列表，由请求拦截器统一提示。
  }
}

// 打开编辑资料弹窗：用当前 store 里的昵称、头像回填。
function openProfile() {
  profileForm.value = {
    nickname: store.user?.nickname || '',
    avatar: store.user?.avatar || '',
  };
  profileVisible.value = true;
}

// 触发隐藏的 file input，弹出系统选图窗口。
function pickAvatar() {
  avatarInput.value?.click();
}

// 选完头像立即上传，拿到 /uploads/... 地址后回填表单。
async function onAvatarPicked(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  // 选完清空 value，保证同一个文件可以再次选择。
  input.value = '';
  if (!file) return;
  if (!file.type.startsWith('image/')) {
    ElMessage.warning('头像必须是图片文件');
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    ElMessage.warning('头像不能超过 5MB');
    return;
  }
  try {
    const uploaded = await chatApi.upload(file);
    profileForm.value.avatar = uploaded.url;
    ElMessage.success('头像已上传，点保存后生效');
  } catch {
    // 上传失败由 axios 拦截器统一提示。
  }
}

// 保存资料：昵称 1-24 位，头像只接受本次上传得到的地址。
async function saveProfile() {
  const nickname = profileForm.value.nickname.trim();
  if (!nickname || nickname.length > 24) {
    ElMessage.warning('昵称长度需为 1-24 位');
    return;
  }
  profileSaving.value = true;
  try {
    const result = await userApi.updateProfile({
      nickname,
      avatar: profileForm.value.avatar,
    });
    // 后端返回最新用户资料，直接覆盖 store，顶栏立即更新。
    store.user = result.user;
    profileVisible.value = false;
    ElMessage.success('资料已更新');
  } catch {
    // 错误提示由请求拦截器处理。
  } finally {
    profileSaving.value = false;
  }
}

// 退出登录：先关闭 WebSocket，再清会话，最后回登录页。
async function logout() {
  // 先断开连接，避免退出后仍收到消息或触发重连。
  socket.close();
  // 调用后端登出并清理本地登录态；接口失败也会本地清理。
  await store.logout();
  // 跳转登录页。
  router.push('/login');
}
</script>

<template>
  <!-- 登录/注册页使用独立布局，不渲染主应用的顶栏和导航。 -->
  <router-view v-if="isAuthLayout" />

  <!-- 已登录主布局：顶部导航 + 路由内容 + 移动端底部导航。 -->
  <div v-else class="app-shell">
    <!-- 顶部栏：品牌、主导航、连接状态、通知和用户菜单。 -->
    <header class="app-header">
      <!-- 品牌区可点击回到消息页。 -->
      <div class="brand" @click="router.push('/chat')">
        <!-- YG 标识；纯展示，不参与交互。 -->
        <span class="brand-logo">YG</span>
        <!-- 产品名称，桌面端展示。 -->
        <span class="brand-name">在线客服中台</span>
      </div>

      <!-- 桌面端主导航：根据当前角色渲染 2–4 个入口。 -->
      <nav class="top-nav">
        <!-- 每个导航按钮按路径高亮，点击切换路由。 -->
        <button
          v-for="item in navItems"
          :key="item.path"
          class="nav-item"
          :class="{ active: activePath === item.path }"
          @click="router.push(item.path)"
        >
          <!-- 导航图标。 -->
          <span class="nav-icon">{{ item.icon }}</span>
          <span>{{ item.label }}</span>
          <!-- 消息页未读角标：超过 99 显示 99+。 -->
          <span v-if="item.path === '/chat' && unread > 0" class="badge">{{ unread > 99 ? '99+' : unread }}</span>
        </button>
      </nav>

      <!-- 右侧工具区：WebSocket 状态、通知中心、用户菜单。 -->
      <div class="header-right">
        <!-- WebSocket 连接状态灯，颜色由 wsStatus 类名决定。 -->
        <span class="ws-dot" :class="wsStatus" :title="`WebSocket: ${wsStatus}`" />
        <!-- 通知中心弹层，点击铃铛时加载未读通知。 -->
        <el-popover placement="bottom-end" :width="340" trigger="click" @show="openNotices">
          <!-- 铃铛按钮作为弹层触发器。 -->
          <template #reference>
            <!-- 铃铛入口，未读数以红点角标展示。 -->
            <button class="icon-btn">
              🔔
              <!-- 未读通知数量角标。 -->
              <span v-if="noticeCount > 0" class="badge dot">{{ noticeCount }}</span>
            </button>
          </template>
          <!-- 通知面板：标题栏 + 全部已读 + 未读列表。 -->
          <div class="notice-panel">
            <!-- 面板标题和全部已读操作。 -->
            <div class="notice-head">
              <strong>未读通知</strong>
              <!-- 全部已读：清空角标和列表。 -->
              <el-button link type="primary" size="small" @click="markAllRead">全部已读</el-button>
            </div>
            <!-- 无未读通知时的空状态。 -->
            <div v-if="notices.length === 0" class="empty-hint">暂无未读通知</div>
            <!-- 未读通知条目：标题、正文和时间。 -->
            <div v-for="notice in notices" :key="notice.id" class="notice-item" @click="markOneRead(notice)">
              <div class="notice-title">
                {{ notice.title }}
                <span class="notice-read">标为已读</span>
              </div>
              <div class="notice-content">{{ notice.content }}</div>
              <div class="notice-time">{{ notice.createdAt }}</div>
            </div>
          </div>
        </el-popover>

        <!-- 用户菜单：展示头像、昵称和角色。 -->
        <el-dropdown trigger="click">
          <!-- 用户信息按钮作为下拉菜单触发器。 -->
          <button class="user-chip">
            <!-- 已设置头像时显示图片，否则用昵称首字占位。 -->
            <span class="avatar">
              <img v-if="store.user?.avatar" :src="store.user.avatar" alt="头像" />
              <template v-else>{{ store.displayName.slice(0, 1) }}</template>
            </span>
            <!-- 昵称与角色上下排列。 -->
            <span class="user-meta">
              <!-- 当前用户展示名。 -->
              <span class="user-name">{{ store.displayName }}</span>
              <!-- 当前用户角色。 -->
              <span class="user-role">{{ store.user?.role }}</span>
            </span>
          </button>
          <!-- 下拉菜单：显示用户名和退出登录。 -->
          <template #dropdown>
            <el-dropdown-menu>
              <!-- 用户名仅展示，禁用点击。 -->
              <el-dropdown-item disabled>{{ store.user?.username }}</el-dropdown-item>
              <!-- 打开个人资料弹窗，修改昵称与头像。 -->
              <el-dropdown-item @click="openProfile">编辑资料</el-dropdown-item>
              <!-- 退出登录会关闭连接并清理会话。 -->
              <el-dropdown-item divided @click="logout">退出登录</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
    </header>

    <!-- 主内容区：由路由渲染当前页面。 -->
    <main class="app-main">
      <!-- 当前页面出口。 -->
      <router-view />
    </main>

    <!-- 移动端底部导航，CSS 在 760px 以下才显示。 -->
    <nav class="bottom-nav">
      <!-- 底部导航按钮，同样按当前路径高亮。 -->
      <button
        v-for="item in navItems"
        :key="item.path"
        class="bottom-item"
        :class="{ active: activePath === item.path }"
        @click="router.push(item.path)"
      >
        <!-- 移动端导航图标。 -->
        <span class="bottom-icon">{{ item.icon }}</span>
        <span>{{ item.label }}</span>
        <!-- 移动端消息未读角标。 -->
        <span v-if="item.path === '/chat' && unread > 0" class="badge dot">{{ unread }}</span>
      </button>
    </nav>

    <!-- 个人资料弹窗：修改昵称、上传头像。 -->
    <el-dialog v-model="profileVisible" title="编辑资料" width="420px">
      <div class="profile-body">
        <!-- 头像预览：有图显示图，没图显示昵称首字。 -->
        <div class="profile-avatar" @click="pickAvatar">
          <img v-if="profileForm.avatar" :src="profileForm.avatar" alt="头像预览" />
          <span v-else>{{ (profileForm.nickname || store.displayName).slice(0, 1) }}</span>
        </div>
        <!-- 隐藏的文件选择框，只允许图片。 -->
        <input ref="avatarInput" type="file" accept="image/*" hidden @change="onAvatarPicked" />
        <el-button link type="primary" @click="pickAvatar">上传头像（≤5MB）</el-button>
        <el-input
          v-model="profileForm.nickname"
          maxlength="24"
          show-word-limit
          placeholder="昵称，1-24 位"
          style="margin-top: 14px"
        />
      </div>
      <template #footer>
        <el-button @click="profileVisible = false">取消</el-button>
        <el-button type="primary" :loading="profileSaving" @click="saveProfile">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>