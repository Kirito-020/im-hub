<!--
Composer.vue —— 消息输入组件：文本发送、Enter/Shift+Enter 快捷键、表情选择、图片/文件选择。
被谁使用：Chat.vue 的用户聊天区和 Workbench.vue 的坐席工作台。
关键边界：只负责收集输入并通过 send/typing/upload 事件交给父组件；不直接调用接口；
文本会 trim 后发送，空内容不触发；表情追加会触发一次 typing；文件选择后重置 input.value，
保证连续选择同一个文件也能再次触发 change。
-->

<script setup lang="ts">
// 引入 ref，保存输入文本、文件 input 引用和表情面板开关。
import { ref } from 'vue';

// 组件属性：placeholder 自定义占位文案，disabled 控制输入和发送是否禁用。
const props = defineProps<{ placeholder?: string; disabled?: boolean }>();
// 组件事件：发送文本、输入中提示、选择图片/文件。
const emit = defineEmits<{
  // 发送事件：父组件负责真正调用发送接口。
  (e: 'send', text: string): void;
  // 正在输入事件：父组件据此节流发送 TYPING WebSocket 帧。
  (e: 'typing'): void;
  // 上传事件：kind 区分图片和普通附件，父组件决定消息 type。
  (e: 'upload', payload: { file: File; kind: 'image' | 'file' }): void;
}>();

// 输入框内容；发送成功后清空。
const text = ref('');
// 图片文件 input 的模板引用，用于点击工具按钮时触发选择。
const imageInput = ref<HTMLInputElement>();
// 普通文件 input 的模板引用。
const fileInput = ref<HTMLInputElement>();
// 表情弹层是否打开；选择表情后自动关闭。
const emojiOpen = ref(false);
// 内置表情集合，避免额外引入表情包依赖。
const emojis = ['😀', '😂', '👍', '🙏', '🎉', '❤️', '🤔', '😅', '👌', '🔥', '✨', '😭'];

// 发送当前输入：去空白后通过 send 事件交给父组件。
function send() {
  // 去掉首尾空白；纯空白消息不发送。
  const value = text.value.trim();
  // 内容为空时直接返回，按钮的 disabled 也会拦截。
  if (!value) return;
  // 把清理后的文本交给父组件发送。
  emit('send', value);
  // 发送后立即清空输入框。
  text.value = '';
}

// 键盘处理：Enter 发送，Shift+Enter 保留换行。
function onKeydown(event: KeyboardEvent) {
  // 判断是否为不带 Shift 的回车。
  if (event.key === 'Enter' && !event.shiftKey) {
    // 阻止 textarea 默认换行行为。
    event.preventDefault();
    // 复用发送逻辑。
    send();
  }
}

// 图片选择回调：取第一个文件并通过 upload 事件抛出。
function pickImage(event: Event) {
  // 从事件目标读取 input 元素。
  const input = event.target as HTMLInputElement;
  // 只取用户选中的第一个文件。
  const file = input.files?.[0];
  // 有文件才触发上传事件，kind 固定为 image。
  if (file) emit('upload', { file, kind: 'image' });
  // 重置 input，保证再次选择同一文件仍能触发 change。
  input.value = '';
}

// 普通文件选择回调：逻辑与图片一致，kind 为 file。
function pickFile(event: Event) {
  // 从事件目标读取 input 元素。
  const input = event.target as HTMLInputElement;
  // 只取第一个文件。
  const file = input.files?.[0];
  // 触发上传事件，父组件会上传并发送 type=3 的消息。
  if (file) emit('upload', { file, kind: 'file' });
  // 重置 input，避免同一文件无法重复选择。
  input.value = '';
}

// 追加表情到输入框末尾，并关闭表情面板。
function appendEmoji(emoji: string) {
  // 直接把表情字符拼接到当前文本。
  text.value += emoji;
  // 选择后关闭弹层，减少遮挡。
  emojiOpen.value = false;
  // 表情输入也算一次输入行为，通知父组件发送 TYPING。
  emit('typing');
}
</script>

<template>
  <!-- 输入区容器：工具栏 + 文本框 + 发送按钮。 -->
  <div class="composer">
    <!-- 工具栏：表情、图片、文件三个入口。 -->
    <div class="composer-tools">
      <!-- 表情弹层，点击工具按钮打开。 -->
      <el-popover v-model:visible="emojiOpen" placement="top-start" :width="240" trigger="click">
        <!-- 表情按钮作为弹层触发器。 -->
        <template #reference>
          <!-- 表情入口，打开后可选择内置表情。 -->
          <button class="tool-btn" title="表情">😊</button>
        </template>
        <!-- 表情网格：点击任意表情追加到输入框。 -->
        <div style="display: flex; flex-wrap: wrap; gap: 6px">
          <!-- 每个表情一个按钮，点击后追加并关闭弹层。 -->
          <button v-for="emoji in emojis" :key="emoji" class="tool-btn" @click="appendEmoji(emoji)">{{ emoji }}</button>
        </div>
      </el-popover>
      <!-- 图片选择按钮，点击后触发隐藏的 file input。 -->
      <button class="tool-btn" title="发送图片" @click="imageInput?.click()">🖼️</button>
      <!-- 文件选择按钮，点击后触发隐藏的 file input。 -->
      <button class="tool-btn" title="发送文件" @click="fileInput?.click()">📎</button>
      <!-- 隐藏的图片 input，只接受图片类型。 -->
      <input ref="imageInput" type="file" accept="image/*" hidden @change="pickImage" />
      <!-- 隐藏的普通文件 input。 -->
      <input ref="fileInput" type="file" hidden @change="pickFile" />
    </div>
    <!-- 文本输入行：textarea + 发送按钮。 -->
    <div class="composer-row">
      <!-- 输入框支持 v-model、禁用态、快捷键和 typing 事件。 -->
      <textarea
        v-model="text"
        :placeholder="placeholder || '输入消息，Enter 发送，Shift+Enter 换行'"
        :disabled="disabled"
        rows="2"
        @keydown="onKeydown"
        @input="emit('typing')"
      />
      <!-- 发送按钮：内容为空或禁用态时不可点击。 -->
      <button class="send-btn" :disabled="disabled || !text.trim()" @click="send">发送</button>
    </div>
  </div>
</template>