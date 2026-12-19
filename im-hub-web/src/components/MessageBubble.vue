<!--
MessageBubble.vue —— 单条消息气泡：区分系统消息、自己/对方消息、图片、文件和撤回状态。
被谁使用：Chat.vue 的用户会话消息区、Workbench.vue 的坐席会话消息区。
关键边界：不拉取数据、不发请求，只根据 message 字段渲染；图片/文件地址只接受 /uploads/ 下的
相对路径，防止 javascript: 等伪协议；type 4 为系统消息，status 2 为已撤回；
pending/failed 仅对“我的消息”展示发送中/失败提示。
-->

<script setup lang="ts">
// 引入 Vue 的 computed，用于缓存系统消息、撤回和图片地址等派生值。
import { computed } from 'vue';
// 引入 dayjs，把后端时间字符串格式化为 HH:mm。
import dayjs from 'dayjs';
// 引入消息实体类型。
import type { Message } from '../api/types';

// 组件属性：message 消息本体；mine 是否本人发送；meId 当前用户 ID；showName 是否展示发送人（群聊）。
const props = defineProps<{ message: Message; mine: boolean; meId: number; showName?: boolean }>();

// 系统消息：type=4 时居中展示，不显示头像和气泡。
const isSystem = computed(() => props.message.type === 4);
// 撤回状态：status=2 时用“该消息已撤回”替代原内容。
const recalled = computed(() => props.message.status === 2);
// 计算可安全使用的图片/附件地址。
const imageUrl = computed(() => {
  // 读取 extra.url；缺失时转为空字符串。
  const url = String(props.message.extra?.url || '');
  // 只允许后端上传目录的相对地址，避免 javascript: 等伪协议
  // 正则校验通过才返回地址，否则返回空串让模板显示“不可用”。
  return /^\/uploads\/[A-Za-z0-9/_\-.]+$/.test(url) ? url : '';
});
// 附件显示名：优先 extra.name，缺失时用“附件”。
const fileName = computed(() => (props.message.extra?.name as string) || '附件');
// 发送者头像：只接受上传目录或 http(s) 地址，其余回退到昵称首字。
const senderAvatar = computed(() => {
  const url = String(props.message.senderAvatar || '');
  return /^(\/uploads\/|https?:\/\/)/.test(url) ? url : '';
});
// 文本内容；撤回后可能已被置空。
const content = computed(() => props.message.content || '');
// 消息时间，统一格式化为 HH:mm。
const time = computed(() => dayjs(props.message.createdAt).format('HH:mm'));
</script>

<template>
  <!-- 系统消息：居中灰底提示，不进入普通气泡布局。 -->
  <div v-if="isSystem" class="msg-system">{{ content }}</div>
  <!-- 普通消息行：mine 决定左右方向和气泡配色。 -->
  <div v-else class="msg-row" :class="{ mine }">
    <!-- 发送者头像：用昵称首字占位，背景色区分己方/对方。 -->
    <div
      class="conv-avatar"
      :style="{ width: '34px', height: '34px', borderRadius: '10px', background: mine ? '#8b5cf6' : '#4f7cff' }"
    >
      <img v-if="senderAvatar" :src="senderAvatar" alt="" />
      <template v-else>{{ (message.senderName || '?').slice(0, 1) }}</template>
    </div>
    <!-- 消息主体：可选的发送人名称 + 气泡 + 元信息。 -->
    <div>
      <!-- 群聊/工作台展示发送人名称；自己的消息不重复展示。 -->
      <div v-if="showName && !mine" style="font-size: 11px; color: #9aa3b8; margin: 0 4px 3px">
        {{ message.senderName }}
      </div>
      <!-- 消息气泡：根据撤回、图片、文件和文本分支渲染。 -->
      <div class="msg-bubble">
        <!-- 撤回优先：不再展示原内容。 -->
        <template v-if="recalled">
          <span style="opacity: 0.65; font-style: italic">该消息已撤回</span>
        </template>
        <!-- 图片消息：地址合法时支持点击预览。 -->
        <template v-else-if="message.type === 2">
          <!-- 地址校验通过才渲染 el-image，避免加载非法 URL。 -->
          <el-image v-if="imageUrl" :src="imageUrl" :preview-src-list="[imageUrl]" fit="cover" class="msg-image" />
          <!-- 图片地址非法或缺失时的兜底提示。 -->
          <span v-else>图片不可用</span>
        </template>
        <!-- 文件消息：合法地址渲染为可下载链接。 -->
        <template v-else-if="message.type === 3">
          <!-- 新窗口打开附件，noopener 防止反向控制当前页。 -->
          <a v-if="imageUrl" class="msg-file" :href="imageUrl" target="_blank" rel="noopener">📎 {{ fileName }}</a>
          <!-- 文件地址非法或缺失时的兜底提示。 -->
          <span v-else class="msg-file">📎 {{ fileName }}（附件不可用）</span>
        </template>
        <!-- 文本消息及其他未知类型统一按文本展示。 -->
        <template v-else>
          {{ content }}
        </template>
      </div>
      <!-- 元信息：时间，以及本人消息的发送中/失败状态。 -->
      <div class="msg-meta">
        <!-- 消息时间。 -->
        <span>{{ time }}</span>
        <!-- 本地乐观消息尚未收到服务端确认。 -->
        <span v-if="mine && message.pending" style="color: #b0b7c8">发送中…</span>
        <!-- 发送失败提示，父组件可据此提供重试入口。 -->
        <span v-if="mine && message.failed" style="color: #ef4444">发送失败</span>
      </div>
    </div>
  </div>
</template>