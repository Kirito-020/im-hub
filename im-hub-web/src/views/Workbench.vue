<!--
Workbench.vue —— 坐席工作台：左侧待接入队列、中间我的会话、右侧聊天与快捷回复。
被谁使用：路由 /workbench，仅 AGENT/SUPERVISOR/ADMIN 可进入（router 守卫校验）。
关键边界：每 10 秒轮询待接入/我的会话/统计，WebSocket 的 CS_QUEUED/CS_ASSIGNED 也会触发刷新；
上线开关直接提交 el-switch 已更新的值；接入成功后刷新列表并打开会话；转接只列出其他在线坐席；
MSG 事件只处理当前选中会话；文本发送等待接口成功后再插入消息，没有乐观占位；
dayjs 与 ElMessageBox 当前已引入但未使用，保留不动。
-->

<script setup lang="ts">
// 引入组合式 API：computed、nextTick、挂载/卸载钩子和 ref。
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
// 引入消息提示和确认框；ElMessageBox 当前文件内未使用。
import { ElMessage, ElMessageBox } from 'element-plus';
// 引入 dayjs；当前文件内未使用。
import dayjs from 'dayjs';
// 引入聊天、客服、工单和用户 API。
import { chatApi, csApi, ticketApi, userApi } from '../api';
// 引入客服会话与消息类型。
import type { CsSession, Message } from '../api/types';
// 引入用户 store，取当前坐席 ID 和展示名。
import { useUserStore } from '../stores/user';
// 引入 WebSocket 单例，监听排队、分配和新消息事件。
import { socket } from '../ws/socket';
// 引入消息气泡组件，渲染坐席会话消息。
import MessageBubble from '../components/MessageBubble.vue';
// 引入输入组件，负责文本、表情和附件选择。
import Composer from '../components/Composer.vue';

// 当前用户 store。
const store = useUserStore();
// 待接入客服会话队列。
const pending = ref<CsSession[]>([]);
// 当前坐席进行中的会话。
const mine = ref<CsSession[]>([]);
// 当前选中的会话；为空时右侧展示空提示。
const active = ref<CsSession | null>(null);
// 当前会话的历史消息。
const messages = ref<Message[]>([]);
// 坐席在线状态；el-switch 的 v-model。
const online = ref(false);
// 坐席统计：进行中、今日接待、在线状态等。
const stats = ref<Record<string, number>>({});
// 当前坐席的快捷回复列表。
const quickReplies = ref<Array<{ id: number; content: string }>>([]);
// 新增快捷回复弹窗与表单状态。
const quickReplyVisible = ref(false);
const quickReplyContent = ref('');
const quickReplySaving = ref(false);
// 其他坐席列表，转接弹窗从中筛选在线坐席。
const agents = ref<Array<{ id: number; nickname: string; online: boolean }>>([]);
// 转接候选：只保留 online=true 的坐席。
const onlineAgents = computed(() => agents.value.filter((a) => a.online));
// 消息滚动容器引用，用于加载后滚到底部。
const messageArea = ref<HTMLElement>();
// 结束会话弹窗是否可见。
const endVisible = ref(false);
// 转接弹窗是否可见。
const transferVisible = ref(false);
// 转工单弹窗是否可见。
const ticketVisible = ref(false);
// 结束会话表单：小结和标签。
const endForm = ref({ summary: '', tags: '' });
// 转接目标坐席 ID。
const transferTarget = ref<number>();
// 转工单表单：标题、描述、优先级。
const ticketForm = ref({ title: '', description: '', priority: 2 });
// WebSocket 取消订阅函数集合，卸载时统一调用。
const offs: Array<() => void> = [];
// 当前坐席用户 ID；接口未返回 user 时兜底 0。
const meId = computed(() => store.user?.id || 0);
// 10 秒轮询定时器 ID。
let timer: number | undefined;

// 刷新其他坐席列表：转接按钮依赖 online 字段，必须定期更新，不能只在挂载时取一次。
async function loadAgents() {
  // 接口失败时保留旧列表，避免转接候选瞬间清空。
  try {
    const list = await userApi.agents();
    agents.value = list.filter((a) => a.id !== meId.value);
    // 用自己的 online 字段同步开关，切页面回来时不会误显示为离线。
    const self = list.find((a) => a.id === meId.value);
    if (self) {
      online.value = Boolean(self.online);
    }
  } catch {
    // 保留上一次结果。
  }
}

// 刷新工作台三块数据：待接入、我的会话和坐席统计。
async function refresh() {
  // 三个接口互不依赖：用 allSettled，避免 mine/stats 失败时把 pending 也一起丢掉。
  const [pendingResult, mineResult, statsResult] = await Promise.allSettled([
    csApi.pending(),
    csApi.mine(),
    csApi.stats(),
  ]);
  // 待接入只要成功就渲染，哪怕统计/我的会话接口暂时不可用。
  if (pendingResult.status === 'fulfilled') {
    pending.value = pendingResult.value;
  }
  // 我的会话同理，失败时保留上一次的数据。
  if (mineResult.status === 'fulfilled') {
    mine.value = mineResult.value;
  }
  // 统计失败时保留旧值，不影响队列展示。
  if (statsResult.status === 'fulfilled') {
    stats.value = statsResult.value;
  }
  // 同步刷新在线坐席：同事晚一点上线时，转接按钮 10 秒内自动可用。
  await loadAgents();
  // 没有选中会话且已有进行中会话时，默认打开第一个。
  if (!active.value && mine.value.length > 0) {
    // 自动选中并加载第一个会话。
    await selectSession(mine.value[0]);
  }
}

// 选择一个会话并加载最近 50 条历史消息。
async function selectSession(session: CsSession) {
  // 切换当前会话。
  active.value = session;
  // 拉取该会话最近 50 条消息。
  messages.value = await chatApi.history(session.conversationId, undefined, 50);
  // 等待 DOM 更新后再滚动到底部。
  await nextTick();
  // 滚动到最新消息。
  scrollBottom();
  // 上报已读；失败不阻塞会话打开。
  await chatApi.read(session.conversationId).catch(() => null);
}

// 切换上线/下线状态。
async function toggleOnline() {
  // el-switch 的 v-model 已经先改成了目标值，这里直接提交当前值，不要再取反
  // 记录目标状态，供失败回滚。
  const desired = online.value;
  // 接口失败时需要回滚开关。
  try {
    // 提交上线/下线请求。
    const result = await csApi.online(desired);
    // 使用后端返回的最终状态，避免前后端不一致。
    online.value = result.online;
    // 根据最终状态提示上线可接单或下线会放回会话。
    ElMessage.success(online.value ? '已上线，可以接收分配' : '已下线，进行中的会话已放回队列');
    // 刷新队列和统计。
    await refresh();
  // 上线/下线失败。
  } catch (error) {
    // 回滚到操作前的状态。
    online.value = !desired;
  }
}

// 接入排队会话；后端以原子方式抢单，失败说明已被他人接走。
async function accept(session: CsSession) {
  // 抢单失败时也要刷新队列。
  try {
    // 调用接入接口，返回归属于当前坐席的会话。
    const accepted = await csApi.accept(session.id);
    // 提示接入成功。
    ElMessage.success('接入成功');
    // 刷新待接入和我的会话列表。
    await refresh();
    // 自动打开刚刚接入的会话。
    await selectSession(accepted);
  // 抢单失败通常是会话已被其他坐席接入。
  } catch {
    // 刷新列表，移除已失效的排队项。
    await refresh();
  }
}

// 按服务端 ID 或 clientMsgId 更新消息；存在则替换，不存在则追加。
function upsert(message: Message) {
  // 先找同一条消息的本地位置。
  const index = messages.value.findIndex(
    (m) => m.id === message.id || (message.clientMsgId && m.clientMsgId === message.clientMsgId),
  );
  // 已存在则用服务端最新版本替换。
  if (index >= 0) messages.value[index] = message;
  // 新消息追加到列表末尾。
  else messages.value.push(message);
}

// 发送文本消息；等待接口成功后再写入消息列表。
async function send(content: string) {
  // 没有选中会话时不允许发送。
  if (!active.value) return;
  // 调用发送接口，客户端生成幂等 ID。
  const message = await chatApi.send({
    conversationId: active.value.conversationId,
    clientMsgId: crypto.randomUUID(),
    type: 1,
    content,
  });
  // 把服务端返回的消息插入或替换到列表。
  upsert(message);
  // DOM 更新后滚动到底部。
  nextTick(scrollBottom);
}

// 发送快捷回复：复用普通文本发送逻辑。
async function sendQuick(content: string) {
  // 直接把快捷回复内容交给 send。
  await send(content);
}

// 重新拉取快捷回复；失败时保留现有列表，避免整块 UI 空白。
async function loadQuickReplies() {
  try {
    quickReplies.value = await csApi.quickReplies();
  } catch {
    quickReplies.value = quickReplies.value || [];
  }
}

// 打开新增弹窗。
function openQuickReply() {
  quickReplyContent.value = '';
  quickReplyVisible.value = true;
}

// 保存新话术，成功后重新拉列表。
async function saveQuickReply() {
  const content = quickReplyContent.value.trim();
  if (!content) {
    ElMessage.warning('请输入快捷回复内容');
    return;
  }
  quickReplySaving.value = true;
  try {
    await csApi.addQuickReply(content);
    await loadQuickReplies();
    quickReplyVisible.value = false;
    ElMessage.success('快捷回复已添加');
  } finally {
    quickReplySaving.value = false;
  }
}

// 删除话术：二次确认后调接口并刷新。
async function removeQuickReply(reply: { id: number; content: string }) {
  try {
    await ElMessageBox.confirm(`确定删除「${reply.content}」？`, '删除快捷回复', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    });
  } catch {
    return;
  }
  await csApi.deleteQuickReply(reply.id);
  await loadQuickReplies();
  ElMessage.success('已删除');
}

// 上传图片/附件并作为 type=2/3 的消息发送。
async function upload(payload: { file: File; kind: 'image' | 'file' }) {
  // 没有选中会话时不允许上传。
  if (!active.value) return;
  // 先上传文件，拿到 URL、名称等元数据。
  const uploaded = await chatApi.upload(payload.file);
  // 再发送一条附件消息，extra 携带上传结果。
  const message = await chatApi.send({
    conversationId: active.value.conversationId,
    clientMsgId: crypto.randomUUID(),
    type: payload.kind === 'image' ? 2 : 3,
    content: payload.file.name,
    extra: uploaded,
  });
  // 插入返回的消息并滚动到底部。
  upsert(message);
  // 等待渲染后滚动。
  nextTick(scrollBottom);
}

// 结束当前会话，提交小结和标签。
async function endSession() {
  // 没有选中会话时不允许结束。
  if (!active.value) return;
  // 调用结束接口，带上结束表单。
  await csApi.end(active.value.id, endForm.value);
  // 关闭弹窗。
  endVisible.value = false;
  // 清空当前会话。
  active.value = null;
  // 清空消息区。
  messages.value = [];
  // 提示会话已结束。
  ElMessage.success('会话已结束');
  // 刷新队列，未接入的会话可能回到待分配。
  await refresh();
}

// 把当前会话转接给指定在线坐席。
async function transfer() {
  // 需要同时有当前会话和转接目标。
  if (!active.value || !transferTarget.value) return;
  // 调用转接接口。
  await csApi.transfer(active.value.id, transferTarget.value);
  // 成功后关闭弹窗。
  transferVisible.value = false;
  // 提示已转接。
  ElMessage.success('已转接');
  // 刷新我的会话列表。
  await refresh();
}

// 从当前客服会话创建工单，并关联 conversationId。
async function createTicket() {
  // 没有选中会话时不允许转工单。
  if (!active.value) return;
  // 提交工单；标题为空时用会话 ID 生成默认标题。
  await ticketApi.create({
    title: ticketForm.value.title || `来自会话 ${active.value.id} 的工单`,
    description: ticketForm.value.description,
    priority: ticketForm.value.priority,
    conversationId: active.value.conversationId,
  });
  // 关闭弹窗。
  ticketVisible.value = false;
  // 重置表单，优先级恢复 P2。
  ticketForm.value = { title: '', description: '', priority: 2 };
  // 提示工单创建成功。
  ElMessage.success('工单已创建');
}

// 把消息区域滚动到底部。
function scrollBottom() {
  // 读取消息容器。
  const el = messageArea.value;
  // 容器存在时把 scrollTop 设为最大高度。
  if (el) el.scrollTop = el.scrollHeight;
}

// 客服会话状态映射：1 排队、2 进行中、其他为已结束。
function statusTag(status: number) {
  // 三元表达式依次判断排队中、进行中和已结束。
  return status === 1 ? { text: '排队中', cls: 'warn' } : status === 2 ? { text: '进行中', cls: 'success' } : { text: '已结束', cls: '' };
}

// 首次挂载：加载工作台数据、快捷回复、坐席列表和 WebSocket 监听。
onMounted(async () => {
  // 首次刷新三块核心数据。
  await refresh();
  // 加载快捷回复。
  await loadQuickReplies();
  // 坐席列表已由 refresh() 内的 loadAgents() 加载，这里不再重复请求。
  // 注册 WebSocket 事件，并把取消函数收集起来。
  offs.push(
    // 新用户排队时刷新待接入列表。
    socket.on('CS_QUEUED', () => refresh()),
    // 会话被分配时刷新我的会话。
    socket.on('CS_ASSIGNED', () => refresh()),
    // 新消息只处理当前打开的会话。
    socket.on('MSG', (data, message) => {
      // 判断消息是否属于当前会话。
      if (active.value && message.conversationId === active.value.conversationId) {
        // 插入消息。
        upsert(data);
        // 渲染后滚动到底部。
        nextTick(scrollBottom);
      }
    }),
  );
  // 每 10 秒兜底轮询，防止 WebSocket 事件丢失。
  timer = window.setInterval(refresh, 10000);
});

// 卸载：取消所有 WebSocket 订阅并清理轮询。
onUnmounted(() => {
  // 逐个调用取消函数。
  offs.forEach((off) => off());
  // 清除 10 秒轮询定时器。
  window.clearInterval(timer);
});
</script>

<template>
  <!-- 工作台三栏布局：待接入、我的会话、聊天区。 -->
  <div class="workbench">
    <!-- 第一栏：待接入队列。 -->
    <section class="wb-column">
      <!-- 队列头：等待人数和上线开关。 -->
      <div class="wb-head">
        <!-- 待接入数量。 -->
        <span>等待中 {{ pending.length }}</span>
        <!-- 上线开关：切换后提交在线状态。 -->
        <el-switch v-model="online" inline-prompt active-text="在线" inactive-text="离线" @change="toggleOnline" />
      </div>
      <!-- 坐席统计区。 -->
      <div style="padding: 12px 14px; border-bottom: 1px solid var(--line)">
        <!-- 两列统计卡片。 -->
        <div class="stat-grid" style="grid-template-columns: 1fr 1fr; margin: 0">
          <!-- 进行中会话数。 -->
          <div class="stat-card" style="padding: 10px">
            <div class="stat-label">进行中</div>
            <!-- 进行中数量。 -->
            <div class="stat-value" style="font-size: 20px">{{ stats.activeSessions || 0 }}</div>
          </div>
          <!-- 今日接待数。 -->
          <div class="stat-card" style="padding: 10px">
            <div class="stat-label">今日接待</div>
            <!-- 今日接待数量。 -->
            <div class="stat-value" style="font-size: 20px">{{ stats.todaySessions || 0 }}</div>
          </div>
        </div>
      </div>
      <!-- 待接入列表。 -->
      <div class="wb-list">
        <!-- 单个排队用户卡片。 -->
        <div v-for="session in pending" :key="session.id" class="wb-card">
          <!-- 卡片标题：用户名和优先级。 -->
          <div class="wb-card-title">
            <!-- 排队用户名。 -->
            <span>{{ session.userName }}</span>
            <!-- 优先级，P 数字越小越优先。 -->
            <span class="tag warn">P{{ session.priority }}</span>
          </div>
          <!-- 已等待秒数和技能组。 -->
          <div class="wb-card-sub">排队 {{ session.waitSeconds }}s · {{ session.skillGroup }}</div>
          <!-- 接入按钮：离线时禁用。 -->
          <el-button
            type="primary"
            size="small"
            style="margin-top: 8px"
            :disabled="!online"
            :title="online ? '接入会话' : '请先切换为在线'"
            @click="accept(session)"
          >
            接入
          </el-button>
        </div>
        <!-- 无排队用户时的空状态。 -->
        <div v-if="pending.length === 0" class="empty-hint">暂无排队用户</div>
      </div>
    </section>

    <!-- 第二栏：我的会话。 -->
    <section class="wb-column">
      <!-- 我的会话数量和标题。 -->
      <div class="wb-head">我的会话 {{ mine.length }}</div>
      <!-- 我的会话列表。 -->
      <div class="wb-list">
        <!-- 会话卡片，点击切换当前会话。 -->
        <div
          v-for="session in mine"
          :key="session.id"
          class="wb-card"
          :class="{ active: active?.id === session.id }"
          @click="selectSession(session)"
        >
          <!-- 卡片标题：用户名和状态标签。 -->
          <div class="wb-card-title">
            <!-- 用户昵称。 -->
            <span>{{ session.userName }}</span>
            <!-- 会话状态：排队中/进行中/已结束。 -->
            <span class="tag success">{{ statusTag(session.status).text }}</span>
          </div>
          <!-- 最后一条消息预览。 -->
          <div class="wb-card-sub">{{ session.lastMessagePreview || '暂无消息' }}</div>
          <!-- 接入时间，缺失时用排队时间。 -->
          <div class="wb-card-sub">{{ session.acceptedAt || session.queuedAt }}</div>
        </div>
        <!-- 没有进行中会话时的空状态。 -->
        <div v-if="mine.length === 0" class="empty-hint">还没有进行中的会话</div>
      </div>
    </section>

    <!-- 第三栏：当前会话聊天区。 -->
    <section class="chat-pane">
      <!-- 仅在选中会话时渲染聊天内容。 -->
      <template v-if="active">
        <!-- 聊天头部：用户信息与操作按钮。 -->
        <header class="chat-head">
          <!-- 左侧用户信息。 -->
          <div class="chat-head-left">
            <!-- 用户头像占位，取昵称首字。 -->
            <div class="conv-avatar" style="width: 38px; height: 38px; background: #8b5cf6">
              {{ active.userName.slice(0, 1) }}
            </div>
            <!-- 用户名称和会话信息。 -->
            <div>
              <!-- 用户昵称。 -->
              <div class="chat-name">{{ active.userName }}</div>
              <!-- 客服会话 ID 和等待秒数。 -->
              <div class="chat-status">会话 #{{ active.id }} · 排队 {{ active.waitSeconds }}s</div>
            </div>
          </div>
          <!-- 右侧操作：转接、转工单、结束。 -->
          <div style="display: flex; gap: 8px">
            <!-- 转接按钮：没有其他在线坐席时禁用。 -->
            <el-button
            size="small"
            :disabled="onlineAgents.length === 0"
            :title="onlineAgents.length === 0 ? '暂无其他在线坐席' : '转接给在线坐席'"
            @click="transferVisible = true"
          >
            转接
          </el-button>
            <!-- 把当前会话转为工单。 -->
            <el-button size="small" @click="ticketVisible = true">转工单</el-button>
            <!-- 结束会话，打开小结弹窗。 -->
            <el-button size="small" type="danger" plain @click="endVisible = true">结束</el-button>
          </div>
        </header>

        <!-- 消息滚动区。 -->
        <div ref="messageArea" class="message-area">
          <!-- 遍历当前会话消息。 -->
          <div v-for="message in messages" :key="message.id">
            <!-- 消息气泡；坐席端始终展示发送人名称。 -->
            <MessageBubble :message="message" :mine="message.senderId === meId" :me-id="meId" show-name />
          </div>
          <!-- 无消息时的空状态。 -->
          <div v-if="messages.length === 0" class="empty-hint">暂无消息</div>
        </div>

        <!-- 快捷回复区：标题栏支持新增，每条话术支持删除。 -->
        <div class="quick-bar">
          <span>快捷回复</span>
          <el-button link type="primary" size="small" @click="openQuickReply">＋ 新增</el-button>
        </div>
        <div class="quick-replies">
          <!-- 单个话术：点击正文发送，右侧 × 删除。 -->
          <span v-for="reply in quickReplies" :key="reply.id" class="quick-item">
            <button class="quick-chip" @click="sendQuick(reply.content)">{{ reply.content }}</button>
            <button class="quick-del" title="删除" @click.stop="removeQuickReply(reply)">×</button>
          </span>
          <!-- 没有任何话术时的提示。 -->
          <span v-if="quickReplies.length === 0" class="empty-hint" style="font-size: 12px">还没有快捷回复，点右上角新增</span>
        </div>

        <!-- 输入组件：文本发送、附件上传、输入中事件直接走 WebSocket。 -->
        <Composer @send="send" @upload="upload" @typing="socket.send({ type: 'TYPING', conversationId: active?.conversationId })" />
      </template>
      <!-- 未选择会话时的空状态。 -->
      <div v-else class="empty-hint" style="margin: auto">从左侧接入或选择一个会话</div>
    </section>

    <!-- 结束会话弹窗。 -->
    <el-dialog v-model="endVisible" title="结束会话" width="420px">
      <!-- 结束表单：会话小结和标签。 -->
      <el-form label-position="top">
        <!-- 会话小结输入项。 -->
        <el-form-item label="会话小结">
          <!-- 小结文本域，会随结束请求提交。 -->
          <el-input v-model="endForm.summary" type="textarea" :rows="3" placeholder="记录本次服务内容" />
        </el-form-item>
        <!-- 标签输入项。 -->
        <el-form-item label="标签">
          <!-- 标签输入，逗号分隔字符串。 -->
          <el-input v-model="endForm.tags" placeholder="如：退款,物流" />
        </el-form-item>
      </el-form>
      <!-- 结束弹窗底部。 -->
      <template #footer>
        <!-- 取消结束。 -->
        <el-button @click="endVisible = false">取消</el-button>
        <!-- 确认结束并提交小结/标签。 -->
        <el-button type="primary" @click="endSession">确认结束</el-button>
      </template>
    </el-dialog>

    <!-- 转接会话弹窗。 -->
    <el-dialog v-model="transferVisible" title="转接会话" width="380px">
      <!-- 在线坐席下拉选择。 -->
      <el-select v-model="transferTarget" placeholder="选择在线坐席" style="width: 100%">
        <!-- 只渲染在线坐席选项。 -->
        <el-option v-for="agent in onlineAgents" :key="agent.id" :label="agent.nickname" :value="agent.id" />
      </el-select>
      <!-- 没有其他在线坐席时的提示。 -->
      <div v-if="onlineAgents.length === 0" class="empty-hint">当前没有其他在线坐席，可让同事先上线</div>
      <!-- 转接弹窗底部。 -->
      <template #footer>
        <!-- 取消转接。 -->
        <el-button @click="transferVisible = false">取消</el-button>
        <!-- 确认转接。 -->
        <el-button type="primary" @click="transfer">确认转接</el-button>
      </template>
    </el-dialog>

    <!-- 转工单弹窗。 -->
    <el-dialog v-model="ticketVisible" title="转为工单" width="460px">
      <!-- 工单表单。 -->
      <el-form label-position="top">
        <!-- 工单标题输入项。 -->
        <el-form-item label="标题">
          <!-- 标题输入框。 -->
          <el-input v-model="ticketForm.title" placeholder="例如：退款申请待审核" />
        </el-form-item>
        <!-- 工单描述输入项。 -->
        <el-form-item label="描述">
          <!-- 描述文本域。 -->
          <el-input v-model="ticketForm.description" type="textarea" :rows="3" />
        </el-form-item>
        <!-- 优先级选择项。 -->
        <el-form-item label="优先级">
          <!-- 优先级下拉：P1–P4。 -->
          <el-select v-model="ticketForm.priority" style="width: 100%">
            <el-option label="P1 紧急" :value="1" />
            <el-option label="P2 高" :value="2" />
            <el-option label="P3 中" :value="3" />
            <el-option label="P4 低" :value="4" />
          </el-select>
        </el-form-item>
      </el-form>
      <!-- 工单弹窗底部。 -->
      <template #footer>
        <!-- 取消创建。 -->
        <el-button @click="ticketVisible = false">取消</el-button>
        <!-- 创建工单并关闭弹窗。 -->
        <el-button type="primary" @click="createTicket">创建</el-button>
      </template>
    </el-dialog>
  <!-- 新增快捷回复弹窗。 -->
    <el-dialog v-model="quickReplyVisible" title="新增快捷回复" width="420px">
      <!-- 话术正文，最多 200 字。 -->
      <el-input
        v-model="quickReplyContent"
        type="textarea"
        :rows="3"
        maxlength="200"
        show-word-limit
        placeholder="例如：您好，请问有什么可以帮您？"
      />
      <template #footer>
        <el-button @click="quickReplyVisible = false">取消</el-button>
        <el-button type="primary" :loading="quickReplySaving" @click="saveQuickReply">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>