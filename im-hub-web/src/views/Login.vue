<!--
Login.vue —— 登录/注册页：切换登录与注册、校验表单、调用用户 store，并提供演示账号快速填充。
被谁使用：路由 /login；使用 auth 布局，不渲染主应用顶栏和 WebSocket。
关键边界：用户名必填，注册时至少 3 位；密码至少 6 位；演示账号密码统一为 demo123；
成功后固定跳 /chat，不消费路由上的 redirect 查询参数；网络错误会提示检查 8081 后端；
注册模式可填昵称，留空时由后端使用用户名。
-->

<script setup lang="ts">
// 引入 computed 派生标题，ref 保存模式、表单和错误信息。
import { computed, ref } from 'vue';
// 引入路由实例，登录成功后跳转消息页。
import { useRouter } from 'vue-router';
// 引入 Element Plus 消息提示，用于登录成功反馈。
import { ElMessage } from 'element-plus';
// 引入用户 store，登录/注册和 loading 状态都由它管理。
import { useUserStore } from '../stores/user';

// 路由实例，成功后执行页面跳转。
const router = useRouter();
// 用户 store，承担真正的接口调用和会话写入。
const store = useUserStore();

// 当前表单模式：login 登录、register 注册；影响标题、字段和提交分支。
const mode = ref<'login' | 'register'>('login');
// 表单数据；默认填入演示账号，方便首次体验。
const form = ref({ username: 'demo', password: 'demo123', nickname: '' });
// 表单校验错误文案，非空时在表单上方展示 alert。
const error = ref('');

// 演示账号列表；点击后仅填充用户名，密码仍是统一的 demo123。
const demoAccounts = [
  // 普通用户账号，用于体验用户侧聊天与客服。
  { label: '用户 demo', username: 'demo', role: 'USER' },
  // 坐席账号，可进入工作台接待会话。
  { label: '坐席 agent1', username: 'agent1', role: 'AGENT' },
  // 主管账号，具备坐席权限，可查看团队数据。
  { label: '主管 supervisor', username: 'supervisor', role: 'SUPERVISOR' },
  // 管理员账号，可进入管理后台。
  { label: '管理员 admin', username: 'admin', role: 'ADMIN' },
];

// 根据当前模式切换登录/注册标题。
const title = computed(() => (mode.value === 'login' ? '登录工作台' : '创建账号'));

// 点击演示账号：填充用户名，并强制回到登录模式。
function fill(username: string) {
  // 写入选中的用户名。
  form.value.username = username;
  // 演示账号统一使用 demo123 密码。
  form.value.password = 'demo123';
  // 确保处于登录模式，避免带着演示账号进入注册流程。
  mode.value = 'login';
  // 清空上一次的错误提示。
  error.value = '';
}

// 把网络层错误转换成用户能理解的提示。
function normalizeError(message: string) {
  // 识别浏览器网络错误、fetch 失败和超时。
  if (/Network Error|Failed to fetch|timeout/i.test(message)) {
    // 提示检查本地 8081 后端是否启动，并给出启动脚本。
    return '无法连接后端服务：请确认 8081 端口的后端已启动（可运行 scripts/start-all.ps1）';
  }
  // 其他错误保留后端或 API 层文案。
  return message;
}

// 一键体验：填入 demo 账号后直接复用正常提交流程。
async function demoLogin() {
  // 强制切回登录模式。
  mode.value = 'login';
  // 填入演示用户名。
  form.value.username = 'demo';
  // 填入演示密码。
  form.value.password = 'demo123';
  // 走统一提交逻辑，包含校验、请求和错误处理。
  await submit();
}

// 提交表单：前端先做基础校验，再按模式调用登录或注册。
async function submit() {
  // 每次提交前清空旧错误。
  error.value = '';
  // 用户名去掉首尾空格后再校验和提交。
  const username = form.value.username.trim();
  // 用户名或密码为空时直接拦截。
  if (!username || !form.value.password) {
    // 展示必填提示。
    error.value = '请输入用户名和密码';
    // 终止提交。
    return;
  }
  // 仅注册模式要求用户名至少 3 位。
  if (mode.value === 'register' && username.length < 3) {
    // 展示用户名长度提示。
    error.value = '用户名至少 3 位';
    // 终止提交。
    return;
  }
  // 登录和注册都要求密码至少 6 位。
  if (form.value.password.length < 6) {
    // 展示密码长度提示。
    error.value = '密码至少 6 位';
    // 终止提交。
    return;
  }
  // 接口调用可能失败，统一捕获并转成表单错误。
  try {
    // 登录模式调用 store.login，成功后 token 和用户资料会写入 store。
    if (mode.value === 'login') {
      // 触发登录请求；loading 由 store 管理。
      await store.login(username, form.value.password);
    // 注册模式调用 store.register，成功后同样直接进入登录态。
    } else {
      // 昵称为空时传 undefined，让后端回退到用户名。
      await store.register({
        username,
        password: form.value.password,
        nickname: form.value.nickname || undefined,
      });
    }
    // 登录/注册成功提示，使用 store 中的展示名。
    ElMessage.success('欢迎回来，' + store.displayName);
    // 统一进入消息页；未使用 query.redirect。
    router.push('/chat');
  // 失败时把异常文案转成用户可读提示。
  } catch (e: any) {
    // 写入错误信息，模板中的 alert 会展示。
    error.value = normalizeError(e?.message || '操作失败');
  }
}
</script>

<!-- 登录页整体：左侧产品介绍 + 右侧登录卡片。 -->
<template>
  <!-- 左侧品牌介绍区，移动端会隐藏。 -->
  <div class="login-page">
    <!-- 品牌标识。 -->
    <section class="login-hero">
      <!-- 产品主标题。 -->
      <div class="brand-logo" style="width: 48px; height: 48px; font-size: 16px">YG</div>
      <!-- 平台能力简介：WebSocket、排队、工单与跨实例推送。 -->
      <h1>实时消息 · 客服路由<br />· SLA 工单</h1>
      <!-- 三项核心卖点。 -->
      <p>
        一个平台覆盖 C 端咨询、B 端坐席工作台与管理看板：WebSocket 多端同步、排队分配、工单状态机与
        Redis + Kafka 驱动的跨实例推送。
      </p>
      <!-- 消息实时性与断线补偿。 -->
      <div class="hero-list">
        <!-- 坐席 CAS 抢单，避免重复分配。 -->
        <div class="hero-item"><span class="hero-dot">⚡</span> 消息秒达，断线重连后按 seq 补齐</div>
        <!-- SLA 超时升级与主管通知。 -->
        <div class="hero-item"><span class="hero-dot">🎧</span> 坐席接入用 CAS 抢单，不重复分配</div>
        <div class="hero-item"><span class="hero-dot">⏱️</span> SLA 到期自动升级并通知主管</div>
      </div>
    </section>

    <!-- 右侧登录/注册卡片。 -->
    <section class="login-card">
      <!-- 标题随登录/注册模式切换。 -->
      <h2 style="margin: 0 0 4px; font-size: 22px">{{ title }}</h2>
      <!-- 产品副标题。 -->
      <p style="margin: 0 0 18px; color: #7a839a; font-size: 13px">YG 在线客服与消息中台</p>

      <!-- 登录/注册模式切换标签。 -->
      <div class="login-tabs">
        <!-- 登录标签：点击切换 mode。 -->
        <button class="login-tab" :class="{ active: mode === 'login' }" @click="mode = 'login'">登录</button>
        <!-- 注册标签：点击切换 mode。 -->
        <button class="login-tab" :class="{ active: mode === 'register' }" @click="mode = 'register'">注册</button>
      </div>

      <!-- 表单容器；回车提交与按钮提交共用 submit。 -->
      <el-form label-position="top" @submit.prevent="submit">
        <!-- 用户名输入项。 -->
        <el-form-item label="用户名">
          <!-- 用户名输入框，默认填充 demo。 -->
          <el-input v-model="form.username" size="large" placeholder="demo" autocomplete="username" />
        </el-form-item>
        <!-- 密码输入项。 -->
        <el-form-item label="密码">
          <!-- 密码输入框：支持显示/隐藏，回车直接提交。 -->
          <el-input
            v-model="form.password"
            size="large"
            type="password"
            show-password
            placeholder="demo123"
            autocomplete="current-password"
            @keyup.enter="submit"
          />
        </el-form-item>
        <!-- 昵称仅注册模式展示，选填。 -->
        <el-form-item v-if="mode === 'register'" label="昵称">
          <!-- 昵称输入框，留空时后端使用用户名。 -->
          <el-input v-model="form.nickname" size="large" placeholder="选填，默认使用用户名" />
        </el-form-item>

        <!-- 表单错误提示区，仅在 error 非空时展示。 -->
        <div v-if="error" style="margin-bottom: 10px">
          <!-- 使用不可关闭的 error alert 展示校验或接口错误。 -->
          <el-alert :title="error" type="error" show-icon :closable="false" />
        </div>

        <!-- 提交按钮：登录或注册并进入，loading 跟随 store。 -->
        <el-button
          type="primary"
          size="large"
          style="width: 100%; height: 44px"
          :loading="store.loading"
          @click="submit"
        >
          {{ mode === 'login' ? '登录' : '注册并进入' }}
        </el-button>
        <!-- 登录模式下的演示账号一键登录。 -->
        <el-button v-if="mode === 'login'" text style="width: 100%; margin: 8px 0 0" :loading="store.loading" @click="demoLogin">
          一键体验演示账号（demo / demo123）
        </el-button>
        <!-- 注册模式的规则提示。 -->
        <p v-if="mode === 'register'" style="margin: 8px 0 0; font-size: 12px; color: #9aa3b8">
          用户名 3–24 位，可使用中文、字母、数字；密码至少 6 位
        </p>
      </el-form>

      <!-- 演示账号快捷填充区。 -->
      <div class="demo-accounts">
        <!-- 每个演示账号一个 chip，点击只填用户名。 -->
        <button v-for="account in demoAccounts" :key="account.username" class="demo-chip" @click="fill(account.username)">
          {{ account.label }}
        </button>
      </div>
      <!-- 演示账号统一密码说明。 -->
      <p style="margin: 14px 0 0; font-size: 12px; color: #9aa3b8">所有演示账号密码：demo123</p>
    </section>
  </div>
</template>