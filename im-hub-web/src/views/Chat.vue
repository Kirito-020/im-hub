<!--
Chat.vue —— 用户侧聊天主页面：会话列表、历史消息、乐观发送、附件上传、群聊创建、
客服排队与结束评价，并通过 WebSocket 接收新消息、撤回、已读、输入中和客服事件。
被谁使用：路由 /chat，登录用户默认落地页；外层由 App.vue 提供顶栏和全局 WebSocket。
关键边界：历史每页 40 条，向上翻页时保持滚动位置；文本发送先插入负数 ID 的乐观消息，
再由 HTTP 响应/ACK 替换；seqMap 是非响应式 Map，记录每个会话已见最大 seq；CONNECTED 只补偿
当前会话；附件上限 10MB；撤回仅本人、2 分钟内且未撤回；isGroup/composerRef 当前未使用。
-->

<script setup lang="ts">
// 引入组合式 API：computed、nextTick、挂载/卸载钩子和 ref。
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
// 引入路由 hook，用于读取 query.id 直接打开指定会话。
import { useRoute } from 'vue-router';
// 引入消息提示和确认框，用于撤回确认、上传失败和客服状态提示。
import { ElMessage, ElMessageBox } from 'element-plus';
// 引入 dayjs，处理消息时间、日期分割和撤回时限。
import dayjs from 'dayjs';
// 引入当前用户 store，取当前用户 ID 和展示名。
import { useUserStore } from '../stores/user';
// 引入聊天、客服和用户 API。
import { chatApi, csApi, userApi } from '../api';
// 引入会话、客服会话和消息类型。
import type { Conversation, CsSession, Message } from '../api/types';
// 引入全局 WebSocket 单例，注册消息与客服事件。
import { socket } from '../ws/socket';
// 引入消息气泡组件。
import MessageBubble from '../components/MessageBubble.vue';
// 引入输入组件。
import Composer from '../components/Composer.vue';

// 当前用户 store。
const store = useUserStore();
// 当前路由对象，挂载时读取 query.id。
const route = useRoute();

// 当前用户的会话列表。
const conversations = ref<Conversation[]>([]);
// 当前选中的会话 ID；为空表示未选中。
const activeId = ref<number | null>(null);
// 当前会话的消息列表（含本地乐观消息）。
const messages = ref<Message[]>([]);
// 当前会话是否还有更早的历史消息。
const hasMore = ref(false);
// 非响应式 Map：记录每个会话已见的最大 seq，用于断线补偿和增量同步。
const seqMap = new Map<number, number>();
// 上次发送 TYPING 的时间戳，用于 1.5 秒节流。
let lastTypingAt = 0;
// 历史消息加载中标记，控制“加载中”提示。
const threadLoading = ref(false);
// 对方正在输入的名称；非空时覆盖会话状态文案。
const typingName = ref('');
// 会话搜索关键字。
const search = ref('');
// 移动端是否展示聊天面板；控制 conv-pane/chat-pane 切换。
const mobileOpen = ref(false);
// 对端已读到的 seq；大于 0 时展示“对方已读”。
const peerReadSeq = ref(0);
// 输入组件引用；当前未使用。
const composerRef = ref<InstanceType<typeof Composer>>();
// 消息滚动容器引用。
const messageArea = ref<HTMLElement>();
// 发起会话弹窗是否可见。
const newChatVisible = ref(false);
// 联系人列表，供单聊/群聊选择。
const contacts = ref<Array<{ id: number; nickname: string; role: string; online: boolean }>>([]);
// 联系人搜索关键字。
const contactKeyword = ref('');
// 发起会话弹窗是否处于群聊模式。
const groupMode = ref(false);
// 待创建群聊的群名称。
const groupTitle = ref('');
// 待创建群聊的成员 ID 列表。
const groupMembers = ref<number[]>([]);
// 当前客服排队/接待会话的横幅数据。
const csBanner = ref<CsSession | null>(null);
// 服务评价弹窗是否可见。
const rateVisible = ref(false);
// 待评价的客服会话 ID。
const rateSessionId = ref<number | null>(null);
// 评价星级，默认 5 星。
const rateStars = ref(5);

// 当前用户 ID；未加载用户资料时兜底 0。
const meId = computed(() => store.user?.id || 0);
// 当前选中的会话对象；找不到时为空。
const activeConversation = computed(() => conversations.value.find((c) => c.id === activeId.value) || null);

// 头像地址白名单：只接受本地上传目录或 http(s)，避免非法协议进入 img src。
function safeAvatar(url?: string): string {
  return url && /^(\/uploads\/|https?:\/\/)/.test(url) ? url : '';
}
// 按标题关键字过滤会话列表；空关键字返回全部。
const filteredConversations = computed(() => {
  // 关键字去空格并转小写，做不区分大小写的匹配。
  const keyword = search.value.trim().toLowerCase();
  // 没有关键字时直接返回原列表。
  if (!keyword) return conversations.value;
  // 只保留标题包含关键字的会话。
  return conversations.value.filter((c) => c.title.toLowerCase().includes(keyword));
});
// 当前会话是否为群聊/客服等非单聊会话；当前视图未使用该计算值。
const isGroup = computed(() => activeConversation.value?.type !== 1);
// 对方输入状态的清除定时器。
let typingTimer: number | undefined;
// 客服排队状态轮询定时器。
let csPollTimer: number | undefined;
// 所有 WebSocket 取消订阅函数，卸载时统一调用。
let offHandlers: Array<() => void> = [];

// 加载会话列表；selectFirst 用于首次进入时自动打开第一个会话。
async function loadConversations(selectFirst = false) {
  // 拉取当前用户可见的全部会话。
  const list = await chatApi.conversations();
  // 替换本地列表。
  conversations.value = list;
  // 仅在要求自动选中、当前无选中会话且列表非空时继续。
  if (selectFirst && !activeId.value && list.length > 0) {
    // 打开列表第一个会话。
    openConversation(list[0].id);
  }
}

// 打开指定会话：加载最近 40 条历史、滚动到底部并上报已读。
async function openConversation(id: number) {
  // 立即更新选中会话 ID。
  activeId.value = id;
  // 移动端切到聊天面板。
  mobileOpen.value = true;
  // 开启加载态，避免历史未到时展示空状态。
  threadLoading.value = true;
  // 切换会话时清空上一会话的对方已读状态。
  peerReadSeq.value = 0;
  // 无论加载成功失败都要关闭 loading。
  try {
    // 拉取最近 40 条消息。
    const history = await chatApi.history(id, undefined, 40);
    // 直接替换当前消息列表。
    messages.value = history;
    // 满 40 条才认为可能还有更早消息。
    hasMore.value = history.length >= 40;
    // 记录本批消息的最大 seq。
    rememberSeq(history);
    // 历史加载后再次清零，等待新的 READ_SYNC 事件。
    peerReadSeq.value = 0;
    // 等待消息 DOM 渲染完成。
    await nextTick();
    // 滚动到最新消息。
    scrollToBottom();
    // 把最后一条消息的 seq 上报为已读。
    await markRead();
    // 找到列表中的对应会话。
    const conv = conversations.value.find((c) => c.id === id);
    // 本地未读立即清零，避免返回列表仍显示角标。
    if (conv) conv.unread = 0;
  // finally 保证异常时也关闭加载态。
  } finally {
    // 关闭历史加载提示。
    threadLoading.value = false;
  }
}

// 上报当前会话已读到最新消息。
async function markRead() {
  // 没有选中会话时不处理。
  if (!activeId.value) return;
  // 取消息列表最后一条作为已读位置。
  const last = messages.value[messages.value.length - 1];
  // 取该消息的 seq；列表为空时为 undefined。
  const seq = last?.seq;
  // 已读上报失败不阻断聊天。
  try {
    // 调用已读接口，seq 为空时由后端按最新消息处理。
    await chatApi.read(activeId.value, seq);
  // 已读失败静默忽略。
  } catch {
    // ignore
  }
}

// 遍历消息并更新 seqMap 中每个会话的最大序号。
function rememberSeq(list: Message[]) {
  // 逐条处理消息。
  for (const message of list) {
    // 跳过 seq 缺失或非正数的系统/临时消息。
    if (!message.seq || message.seq <= 0) continue;
    // 读取该会话当前记录的最大 seq。
    const current = seqMap.get(message.conversationId) || 0;
    // 只在遇到更大的 seq 时更新。
    if (message.seq > current) seqMap.set(message.conversationId, message.seq);
  }
}

// 向上加载更早的历史消息，并保持当前滚动位置。
async function loadMore() {
  // 未选会话、没有消息或已无更多时直接返回。
  if (!activeId.value || !messages.value.length || !hasMore.value) return;
  // 以当前最早一条消息的 seq 作为 beforeSeq 游标。
  const first = messages.value[0];
  // 记录消息容器，用于翻页后修正滚动位置。
  const area = messageArea.value;
  // 记录翻页前的滚动高度。
  const beforeHeight = area?.scrollHeight || 0;
  // 再拉 40 条更早消息。
  const older = await chatApi.history(activeId.value, first.seq, 40);
  // 后端没有更多数据。
  if (older.length === 0) {
    // 关闭“加载更早”入口。
    hasMore.value = false;
    // 结束本次加载。
    return;
  }
  // 把更早消息拼到列表前面。
  messages.value = [...older, ...messages.value];
  // 本批满 40 条才可能还有更早消息。
  hasMore.value = older.length >= 40;
  // 等待新消息渲染。
  await nextTick();
  // 用新增内容的高度补偿 scrollTop，视觉上保持原位置。
  if (area) area.scrollTop = area.scrollHeight - beforeHeight;
}

/**
 * 断线重连补偿：按每个会话最后一条 seq 拉增量，补齐断线期间漏掉的消息。
 */
// 断线重连补偿：只对当前会话按最后 seq 拉取增量。
async function syncActive() {
  // 没有选中会话时无需补偿。
  if (!activeId.value) return;
  // 读取当前会话已见的最大 seq，0 表示从头发起。
  const after = seqMap.get(activeId.value) || 0;
  // 失败时保持现有消息，不影响后续操作。
  try {
    // items 格式为 conversationId:afterSeq。
    const data = await chatApi.sync(`${activeId.value}:${after}`);
    // 取当前会话对应的增量消息数组。
    const list = data[String(activeId.value)] || [];
    // 只有确实有增量时才更新界面。
    if (list.length) {
      // 逐条合并，先不滚动，避免打断用户阅读。
      list.forEach((message) => upsertIncoming(message, false));
      // 更新最大 seq。
      rememberSeq(list);
      // 等待渲染完成。
      await nextTick();
      // 补偿后滚到底部。
      scrollToBottom();
    }
    // 无论是否有增量都刷新会话列表，更新预览和未读。
    await loadConversations();
  // 补偿失败静默忽略，等待下一次重连。
  } catch {
    // ignore
  }
}

// 把消息区域滚动到底部。
function scrollToBottom() {
  // 读取消息容器。
  const el = messageArea.value;
  // 容器存在时把 scrollTop 设为最大高度。
  if (el) el.scrollTop = el.scrollHeight;
}

// 合并一条服务端消息：按服务端 ID 或 clientMsgId 去重。
function upsertIncoming(message: Message, scroll = true) {
  // 查找同一条消息的本地位置。
  const existingIndex = messages.value.findIndex(
    (m) =>
      m.id === message.id ||
      (message.clientMsgId && m.clientMsgId === message.clientMsgId),
  );
  // 已存在则替换，并清除本地 pending/failed 标记。
  if (existingIndex >= 0) {
    // 用服务端版本覆盖本地版本。
    messages.value[existingIndex] = { ...message, pending: false, failed: false };
  // 不存在则视为新消息。
  } else {
    // 追加到列表末尾。
    messages.value.push(message);
  }
  // 按 seq 排序；乐观消息的 MAX_SAFE_INTEGER 会暂时排在最后。
  messages.value.sort((a, b) => (a.seq || 0) - (b.seq || 0));
  // 更新该会话的最大 seq。
  rememberSeq([message]);
  // 需要时在下一帧滚动到底部。
  if (scroll) nextTick(scrollToBottom);
}

// 发送文本：先插入乐观消息，再用服务端响应替换。
async function sendText(content: string) {
  // 没有选中会话时不允许发送。
  if (!activeId.value) return;
  // 生成客户端幂等 ID，用于 HTTP/ACK 去重。
  const clientMsgId = crypto.randomUUID();
  // 构造本地乐观消息，先给用户即时反馈。
  const optimistic: Message = {
    // 临时负数 ID，避免与服务端正数 ID 冲突。
    id: -Date.now(),
    // 绑定当前会话。
    conversationId: activeId.value,
    // 临时 seq 用最大安全整数，排序时排在末尾。
    seq: Number.MAX_SAFE_INTEGER,
    // 发送者设为当前用户。
    senderId: meId.value,
    // 使用 store 中的展示名。
    senderName: store.displayName,
    // 本地头像为空，界面用昵称首字兜底。
    senderAvatar: '',
    // 文本消息 type=1。
    type: 1,
    // 消息正文。
    content,
    // 文本消息没有额外载荷。
    extra: {},
    // 状态 1 表示正常消息。
    status: 1,
    // 本地时间用于气泡时间展示。
    createdAt: dayjs().format('YYYY-MM-DD HH:mm:ss'),
    // 标记等待服务端确认。
    pending: true,
    // 客户端幂等 ID。
    clientMsgId,
  };
  // 先把乐观消息推入列表。
  messages.value.push(optimistic);
  // 渲染后滚动到底部。
  nextTick(scrollToBottom);
  // 发送失败时把对应消息标记为失败。
  try {
    // 调用发送接口，后端返回正式消息。
    const sent = await chatApi.send({ conversationId: activeId.value, clientMsgId, type: 1, content });
    // 用服务端消息替换乐观占位。
    replaceOptimistic(clientMsgId, sent);
  // 网络或业务失败。
  } catch (error) {
    // 必须通过数组下标修改，直接改 push 进去的原始对象不会触发 Vue 响应式更新
    const index = messages.value.findIndex((m) => m.clientMsgId === clientMsgId);
    // 找到时才更新状态。
    if (index >= 0) {
      // 保留内容并标记发送失败，清除 pending。
      messages.value[index] = { ...messages.value[index], pending: false, failed: true };
    }
  }
}

// 用服务端返回的消息替换对应的乐观占位。
function replaceOptimistic(clientMsgId: string, message: Message) {
  // 按 clientMsgId 查找本地消息。
  const index = messages.value.findIndex((m) => m.clientMsgId === clientMsgId);
  // 只有找到占位时才替换。
  if (index >= 0) {
    // 用服务端消息覆盖，并清除 pending/failed。
    messages.value[index] = { ...message, pending: false, failed: false };
    // 重排列表，让正式 seq 生效。
    messages.value.sort((a, b) => (a.seq || 0) - (b.seq || 0));
  }
}

// 上传附件后发送图片/文件消息。
async function sendUpload(payload: { file: File; kind: 'image' | 'file' }) {
  // 没有选中会话时不允许上传。
  if (!activeId.value) return;
  // 前端限制附件不超过 10MB。
  if (payload.file.size > 10 * 1024 * 1024) {
    // 提示大小超限。
    ElMessage.error('文件不能超过 10MB');
    // 终止上传。
    return;
  }
  // 上传或发送失败时统一提示。
  try {
    // 先上传文件，拿到 URL 等元数据。
    const uploaded = await chatApi.upload(payload.file);
    // 图片消息 type=2，其他附件 type=3。
    const type = payload.kind === 'image' ? 2 : 3;
    // 生成客户端幂等 ID。
    const clientMsgId = crypto.randomUUID();
    // 再发送一条附件消息。
    const sent = await chatApi.send({
      conversationId: activeId.value,
      clientMsgId,
      type,
      content: payload.file.name,
      extra: uploaded,
    });
    // 把服务端消息合并进列表。
    upsertIncoming(sent);
  // 上传/发送异常。
  } catch {
    // 提示上传失败；发送失败也走同一文案。
    ElMessage.error('上传失败');
  }
}

// 输入中事件：1.5 秒内最多发送一次 TYPING，避免刷屏。
function onTyping() {
  // 没有选中会话时不发送。
  if (!activeId.value) return;
  // 取当前时间。
  const now = Date.now();
  // 距上次发送不足 1.5 秒则跳过。
  if (now - lastTypingAt < 1500) return;
  // 记录本次发送时间。
  lastTypingAt = now;
  // 通过 WebSocket 通知当前会话的对方。
  socket.send({ type: 'TYPING', conversationId: activeId.value });
}

// 撤回消息：先确认，再调用接口并本地更新状态。
async function recall(message: Message) {
  // 用户取消或接口失败都会进入 catch。
  try {
    // 弹出确认框，说明撤回后的展示效果。
    await ElMessageBox.confirm('撤回后对方将看到「该消息已撤回」，确认撤回？', '撤回消息', { type: 'warning' });
    // 调用后端撤回接口。
    await chatApi.recall(message.id);
    // 本地状态改为已撤回。
    message.status = 2;
    // 清空正文，避免仍在界面残留。
    message.content = '';
  // 取消确认或撤回失败。
  } catch {
    // 用户取消或撤回失败时静默结束。
    // cancelled
  }
}

// 判断某条消息当前是否可撤回。
function canRecall(message: Message) {
  // 同时满足本人发送、状态正常、创建时间在 2 分钟内才可撤回。
  return (
    // 必须是当前用户发送。
    message.senderId === meId.value &&
    // 已撤回的消息不能再次撤回。
    message.status === 1 &&
    // 超过 2 分钟不允许撤回。
    dayjs().diff(dayjs(message.createdAt), 'minute') < 2
  );
}

// 判断当前消息是否需要插入日期分割线。
function showDay(index: number) {
  // 第一条消息前总是显示日期。
  if (index === 0) return true;
  // 上一条消息时间。
  const prev = dayjs(messages.value[index - 1].createdAt);
  // 当前消息时间。
  const current = dayjs(messages.value[index].createdAt);
  // 跨天时显示新的日期分割。
  return !prev.isSame(current, 'day');
}

// 把消息时间转换成“今天/昨天/MM月DD日”。
function dayLabel(value: string) {
  // 解析目标时间。
  const day = dayjs(value);
  // 今天显示“今天”。
  if (day.isSame(dayjs(), 'day')) return '今天';
  // 昨天显示“昨天”。
  if (day.isSame(dayjs().subtract(1, 'day'), 'day')) return '昨天';
  // 其他日期显示月日。
  return day.format('MM月DD日');
}

// 发起客服咨询：创建会话、打开聊天并开始轮询排队位置。
async function startCs() {
  // 创建失败由请求层提示，这里静默结束。
  try {
    // 创建客服会话，默认进入 default 技能组。
    const session = await csApi.createSession();
    // 保存客服会话横幅数据。
    csBanner.value = session;
    // 刷新会话列表，拿到新建的客服会话。
    await loadConversations();
    // 打开客服会话聊天。
    await openConversation(session.conversationId);
    // 开始轮询排队状态。
    pollQueue(session.id);
    // 提示用户前面还有多少人。
    ElMessage.success(`已进入排队，前面还有 ${Math.max(0, session.queuePosition - 1)} 人`);
  // 创建/打开失败。
  } catch {
    // 错误已由请求层统一提示，这里不再重复弹窗。
    // handled
  }
}

// 每 3 秒轮询一次排队状态，状态变化后停止。
function pollQueue(sessionId: number) {
  // 清掉旧的轮询，避免多个定时器并行。
  window.clearInterval(csPollTimer);
  // 启动新的轮询定时器。
  csPollTimer = window.setInterval(async () => {
    // 横幅已被清空（如会话结束）时停止轮询。
    if (!csBanner.value) return;
    // 轮询失败时停止，避免无效请求持续。
    try {
      // 查询当前排队位置和状态。
      const info = await csApi.queue(sessionId);
      // 把最新状态和位置合并回横幅。
      csBanner.value = { ...csBanner.value, status: info.status, queuePosition: info.position };
      // 状态不再是“排队中”时停止轮询。
      if (info.status !== 1) {
        // 清理定时器。
        window.clearInterval(csPollTimer);
        // 状态 2 表示客服已接入，提示用户。
        if (info.status === 2) ElMessage.success('客服已接入');
      }
    // 接口异常，停止轮询。
    } catch {
      // 清理定时器。
      window.clearInterval(csPollTimer);
    }
  }, 3000);
}

// 按关键字加载联系人。
async function loadContacts() {
  // 关键字为空时传 undefined，由后端返回默认联系人列表。
  contacts.value = await userApi.list(contactKeyword.value || undefined);
}

// 发起单聊：创建会话、关闭弹窗、刷新列表并打开新会话。
async function startDirect(userId: number) {
  // 创建 type=1 单聊，指定对端用户 ID。
  const conversation = await chatApi.createConversation({ type: 1, targetUserId: userId });
  // 成功后关闭发起会话弹窗。
  newChatVisible.value = false;
  // 刷新列表，确保新会话出现。
  await loadConversations();
  // 打开新建会话。
  await openConversation(conversation.id);
}

// 创建群聊：校验群名和成员后创建 type=2 会话。
async function createGroup() {
  // 群名不能为空，且至少选择一位成员。
  if (!groupTitle.value.trim() || groupMembers.value.length === 0) {
    // 提示补充群名或成员。
    ElMessage.warning('请填写群名称并至少选择一位成员');
    // 终止创建。
    return;
  }
  // 创建群聊会话。
  const conversation = await chatApi.createConversation({
    type: 2,
    title: groupTitle.value.trim(),
    memberIds: groupMembers.value,
  });
  // 关闭弹窗。
  newChatVisible.value = false;
  // 退出群聊模式。
  groupMode.value = false;
  // 清空群名。
  groupTitle.value = '';
  // 清空已选成员。
  groupMembers.value = [];
  // 刷新会话列表。
  await loadConversations();
  // 打开新建群聊。
  await openConversation(conversation.id);
  // 提示创建成功。
  ElMessage.success('群聊已创建');
}

// 提交客服服务评价。
async function submitRate() {
  // 没有待评价会话时直接返回。
  if (!rateSessionId.value) return;
  // 调用评分接口。
  await csApi.rate(rateSessionId.value, rateStars.value);
  // 关闭评价弹窗。
  rateVisible.value = false;
  // 清空待评价会话 ID。
  rateSessionId.value = null;
  // 提示评价成功。
  ElMessage.success('感谢你的评价');
}

// 切换会话置顶；会话列表右键触发。
async function togglePin(conversation: Conversation) {
  // 取反当前置顶状态并调用接口。
  const updated = await chatApi.pin(conversation.id, !conversation.pinned);
  // 把后端返回的最新会话字段合并回原对象。
  Object.assign(conversation, updated);
  // 重新加载列表，保证排序与后端一致。
  await loadConversations();
}

// 判断会话是否有人在线。
function isOnline(conversation: Conversation) {
  // 单聊直接看对端在线状态。
  if (conversation.type === 1) return conversation.peerOnline;
  // 群聊/客服会话看除自己外是否有成员在线。
  return (conversation.members || []).some((m) => m.online && m.userId !== meId.value);
}

// 生成聊天头部状态文案：输入中优先，其次在线/离线或群成员数。
function statusText(conversation: Conversation | null) {
  // 没有选中会话时为空。
  if (!conversation) return '';
  // 有人正在输入时优先展示。
  if (typingName.value) return `${typingName.value} 正在输入…`;
  // 单聊展示在线/离线。
  if (conversation.type === 1) return isOnline(conversation) ? '在线' : '离线';
  // 群聊展示成员数。
  return `${conversation.memberCount} 位成员`;
}

// 首次挂载：加载会话、处理 URL 指定会话、加载联系人并注册 WebSocket 事件。
onMounted(async () => {
  // 首次加载会话；若 URL 没有指定会话则自动打开第一个。
  await loadConversations(true);
  // 读取 query.id，转成数字；无效时为 NaN。
  const queryId = Number(route.query.id);
  // URL 指定了有效会话时优先打开。
  if (queryId) await openConversation(queryId);
  // 预加载联系人，供发起会话弹窗使用。
  await loadContacts();

  // 注册事件并保存取消函数，卸载时统一注销。
  offHandlers.push(
    // 连接建立/重连成功。
    socket.on('CONNECTED', () => {
      // 重连成功：按 lastSeq 拉取断线期间的消息
      // 只补偿当前会话的增量。
      syncActive();
    }),
    // 收到新消息。
    socket.on('MSG', async (data, message) => {
      // 从完整帧外层取会话 ID。
      const conversationId = message.conversationId;
      // 只有属于当前会话才插入消息。
      if (conversationId === activeId.value) {
        // 合并新消息并滚动到底部。
        upsertIncoming(data);
        // 非自己发送的消息需要上报已读。
        if (data.senderId !== meId.value) await markRead();
      }
      // 无论是否当前会话，都刷新会话列表更新预览/未读。
      await loadConversations();
    }),
    // 收到发送确认。
    socket.on('ACK', (data) => {
      // 按 clientMsgId 找到本地乐观消息。
      const index = messages.value.findIndex((m) => m.clientMsgId === data.clientMsgId);
      // 找到才更新。
      if (index >= 0) {
        // 用服务端 ID、seq、时间替换本地占位。
        messages.value[index] = {
          // 保留本地其他字段。
          ...messages.value[index],
          // 写入服务端消息 ID。
          id: data.serverMsgId,
          // 写入正式 seq。
          seq: data.seq,
          // 写入服务端创建时间。
          createdAt: data.createdAt,
          // 清除 pending。
          pending: false,
        };
      }
    }),
    // 收到撤回事件。
    socket.on('RECALL', (data) => {
      // 非当前会话的撤回不处理。
      if (data.conversationId !== activeId.value) return;
      // 按消息 ID 找目标消息。
      const target = messages.value.find((m) => m.id === data.messageId);
      // 找到后本地更新。
      if (target) {
        // 标记为已撤回。
        target.status = 2;
        // 清空正文。
        target.content = '';
      }
    }),
    // 收到对方已读同步。
    socket.on('READ_SYNC', (data) => {
      // 只更新当前会话的已读 seq。
      if (data.conversationId === activeId.value) peerReadSeq.value = data.seq;
    }),
    // 收到对方输入中事件。
    socket.on('TYPING', (data) => {
      // 非当前会话忽略。
      if (data.conversationId !== activeId.value) return;
      // 展示输入者名称，缺失时用“对方”。
      typingName.value = data.name || '对方';
      // 清掉上一条输入提示的定时器。
      window.clearTimeout(typingTimer);
      // 3 秒内没有新输入就清除提示。
      typingTimer = window.setTimeout(() => (typingName.value = ''), 3000);
    }),
    // 客服已接入。
    socket.on('CS_ACCEPTED', () => {
      // 把横幅状态改为进行中。
      if (csBanner.value) csBanner.value.status = 2;
    }),
    // 客服会话结束并被重新排队。
    socket.on('CS_QUEUED', (data) => {
      // 只处理当前会话的重排事件。
      if (data?.conversationId !== activeId.value) return;
      // 用事件数据重建横幅（后端只给部分字段，故断言为 CsSession）。
      csBanner.value = {
        id: data.sessionId,
        conversationId: data.conversationId,
        status: 1,
        queuePosition: data.position || 1,
      } as CsSession;
      // 开始轮询新的排队位置。
      pollQueue(data.sessionId);
      // 提示用户已重新排队。
      ElMessage.info('会话已结束，已为你重新排队，等待客服接入');
    }),
    // 收到消息发送失败回执。
    socket.on('ERROR', (data) => {
      // 没有 clientMsgId 无法定位，直接返回。
      if (!data?.clientMsgId) return;
      // 找到对应的本地消息。
      const index = messages.value.findIndex((m) => m.clientMsgId === data.clientMsgId);
      // 找到才更新。
      if (index >= 0) {
        // 标记失败并清除 pending。
        messages.value[index] = { ...messages.value[index], pending: false, failed: true };
      }
    }),
    // 客服会话结束。
    socket.on('CS_ENDED', (data) => {
      // 有 sessionId 时弹出评价。
      if (data?.sessionId) {
        // 记录待评价会话。
        rateSessionId.value = data.sessionId;
        // 重置为 5 星。
        rateStars.value = 5;
        // 打开评价弹窗。
        rateVisible.value = true;
      }
      // 清除排队/接待横幅。
      csBanner.value = null;
    }),
  );
});

// 卸载：注销所有 WebSocket 事件并清理定时器。
onUnmounted(() => {
  // 逐个调用取消函数。
  offHandlers.forEach((off) => off());
  // 清除输入状态定时器。
  window.clearTimeout(typingTimer);
  // 清除客服排队轮询。
  window.clearInterval(csPollTimer);
});
</script>

<template>
  <!-- 聊天页整体：会话列表 + 聊天面板，移动端用 mobile-chat-open 切换。 -->
  <div class="chat-layout" :class="{ 'mobile-chat-open': mobileOpen }">
    <!-- 左侧会话列表栏。 -->
    <aside class="conv-pane">
      <!-- 会话栏头部：标题和快捷操作。 -->
      <div class="conv-head">
        <!-- 会话栏标题。 -->
        <span class="conv-title">消息</span>
        <!-- 发起会话和联系客服按钮。 -->
        <div style="display: flex; gap: 6px">
          <!-- 发起单聊/群聊弹窗。 -->
          <button class="tool-btn" title="发起会话" @click="newChatVisible = true">＋</button>
          <!-- 联系客服：创建客服会话并进入排队。 -->
          <button class="tool-btn" title="联系客服" @click="startCs">🎧</button>
        </div>
      </div>
      <!-- 会话搜索框。 -->
      <div class="conv-search">
        <!-- 按标题过滤会话。 -->
        <el-input v-model="search" placeholder="搜索会话" clearable size="default" />
      </div>
      <!-- 会话列表。 -->
      <div class="conv-list">
        <!-- 单个会话项：点击打开，右键切换置顶。 -->
        <div
          v-for="conversation in filteredConversations"
          :key="conversation.id"
          class="conv-item"
          :class="{ active: conversation.id === activeId }"
          @click="openConversation(conversation.id)"
          @contextmenu.prevent="togglePin(conversation)"
        >
          <!-- 会话头像占位，单聊/群聊用不同底色。 -->
          <div class="conv-avatar" :style="{ background: conversation.type === 1 ? '#4f7cff' : '#8b5cf6' }">
            <img
              v-if="conversation.type === 1 && safeAvatar(conversation.peerAvatar)"
              :src="safeAvatar(conversation.peerAvatar)"
              alt=""
            />
            <template v-else>{{ conversation.title.slice(0, 1) }}</template>
          </div>
          <!-- 会话信息：标题、时间、预览、未读。 -->
          <div class="conv-body">
            <!-- 标题行：置顶标识、名称和最后时间。 -->
            <div class="conv-row">
              <!-- 会话名称；置顶时加图钉。 -->
              <span class="conv-name">
                {{ conversation.pinned ? '📌 ' : '' }}{{ conversation.title }}
              </span>
              <!-- 最后更新时间，展示为 HH:mm。 -->
              <span class="conv-time">{{ conversation.updatedAt ? dayjs(conversation.updatedAt).format('HH:mm') : '' }}</span>
            </div>
            <!-- 最后消息预览；撤回消息显示“[已撤回]”。 -->
            <div class="conv-preview">
              {{ conversation.lastMessage?.status === 2 ? '[已撤回]' : conversation.lastMessage?.content || '暂无消息' }}
            </div>
          </div>
          <!-- 未读消息角标。 -->
          <span v-if="conversation.unread > 0" class="badge">{{ conversation.unread }}</span>
        </div>
        <!-- 没有匹配会话时的空状态。 -->
        <div v-if="filteredConversations.length === 0" class="empty-hint">还没有会话，点右上角 ＋ 找人聊聊</div>
      </div>
    </aside>

    <!-- 右侧聊天面板。 -->
    <section class="chat-pane">
      <!-- 只有选中会话时才渲染聊天内容。 -->
      <template v-if="activeConversation">
        <!-- 聊天头部：返回、头像、标题、在线状态和客服横幅。 -->
        <header class="chat-head">
          <!-- 头部左侧信息。 -->
          <div class="chat-head-left">
            <!-- 移动端返回会话列表按钮。 -->
            <button class="mobile-back" @click="mobileOpen = false">←</button>
            <!-- 当前会话头像占位。 -->
            <div class="conv-avatar" :style="{ width: '38px', height: '38px', background: '#4f7cff' }">
              {{ activeConversation.title.slice(0, 1) }}
            </div>
            <!-- 会话名称和状态。 -->
            <div>
              <!-- 会话名称。 -->
              <div class="chat-name">{{ activeConversation.title }}</div>
              <!-- 在线状态/输入中提示。 -->
              <div class="chat-status">
                <!-- 在线状态圆点，open 表示有人在线。 -->
                <span
                  class="ws-dot"
                  :class="{ open: isOnline(activeConversation) }"
                  style="display: inline-block; margin-right: 5px"
                />
                {{ statusText(activeConversation) }}
              </div>
            </div>
          </div>
          <!-- 头部右侧：对方已读和客服排队横幅。 -->
          <div style="display: flex; gap: 8px; align-items: center">
            <!-- 单聊对方已读提示。 -->
            <span v-if="peerReadSeq > 0 && activeConversation.type === 1" class="tag success">对方已读</span>
            <!-- 客服排队中显示当前排位。 -->
            <el-button v-if="activeConversation.type === 3 && csBanner" size="small" type="warning" plain>
              排队中 · 第 {{ csBanner.queuePosition }} 位
            </el-button>
          </div>
        </header>

        <!-- 消息滚动区。 -->
        <div ref="messageArea" class="message-area">
          <!-- 有更早消息时展示加载入口。 -->
          <div v-if="hasMore" style="text-align: center; padding: 4px 0 8px">
            <!-- 向上加载更多历史。 -->
            <el-button link type="primary" size="small" @click="loadMore">加载更早的消息</el-button>
          </div>
          <!-- 历史加载中提示。 -->
          <div v-if="threadLoading" class="empty-hint">加载中…</div>
          <!-- 遍历当前消息，并按日期插入分割线。 -->
          <template v-for="(message, index) in messages" :key="message.id">
            <!-- 跨天时显示今天/昨天/日期分割。 -->
            <div v-if="showDay(index)" class="day-divider">{{ dayLabel(message.createdAt) }}</div>
            <!-- 单条消息容器：气泡 + 撤回按钮。 -->
            <div class="msg-wrap" style="display: flex; flex-direction: column">
              <!-- 消息气泡组件，群聊展示发送人。 -->
              <MessageBubble
                :message="message"
                :mine="message.senderId === meId"
                :me-id="meId"
                :show-name="activeConversation.type !== 1"
              />
              <!-- 满足撤回条件时展示撤回入口。 -->
              <button
                v-if="canRecall(message)"
                class="recall-btn"
                style="align-self: flex-end; font-size: 11px; color: #9aa3b8; margin: 2px 4px 0"
                @click="recall(message)"
              >
                撤回
              </button>
            </div>
          </template>
          <!-- 没有消息时的空状态。 -->
          <div v-if="messages.length === 0 && !threadLoading" class="empty-hint">
            还没有消息，打个招呼吧
          </div>
        </div>
        <!-- 对方正在输入提示。 -->
        <div class="typing">{{ typingName ? `${typingName} 正在输入…` : '' }}</div>
        <!-- 输入组件：发送文本、typing、上传附件。 -->
        <Composer @send="sendText" @typing="onTyping" @upload="sendUpload" />
      </template>

      <!-- 未选择会话时的空状态。 -->
      <div v-else class="empty-hint" style="margin: auto">
        选择左侧会话开始聊天
      </div>
    </section>

    <!-- 发起会话弹窗：单聊/群聊切换。 -->
    <el-dialog v-model="newChatVisible" :title="groupMode ? '发起群聊' : '发起会话'" width="440px">
      <!-- 单聊/群聊模式切换标签。 -->
      <div class="login-tabs" style="margin-bottom: 12px">
        <!-- 单聊模式。 -->
        <button class="login-tab" :class="{ active: !groupMode }" @click="groupMode = false">单聊</button>
        <!-- 群聊模式。 -->
        <button class="login-tab" :class="{ active: groupMode }" @click="groupMode = true">群聊</button>
      </div>
      <!-- 群聊模式下的群名称输入。 -->
      <el-input v-if="groupMode" v-model="groupTitle" placeholder="群名称" style="margin-bottom: 10px" />
      <!-- 联系人搜索框，输入即加载。 -->
      <el-input v-model="contactKeyword" placeholder="搜索昵称 / 用户名" @input="loadContacts" />
      <!-- 联系人列表。 -->
      <div style="max-height: 300px; overflow: auto; margin-top: 12px">
        <!-- 单个联系人：单聊时点击直接创建会话，群聊时用于勾选。 -->
        <div
          v-for="contact in contacts"
          :key="contact.id"
          class="conv-item"
          style="border: 1px solid var(--line); margin-bottom: 8px"
          @click="groupMode ? null : startDirect(contact.id)"
        >
          <!-- 群聊模式下显示成员勾选框。 -->
          <el-checkbox
            v-if="groupMode"
            :model-value="groupMembers.includes(contact.id)"
            @change="(checked: boolean) => {
              groupMembers = checked
                ? [...groupMembers, contact.id]
                : groupMembers.filter((id) => id !== contact.id);
            }"
          />
          <!-- 联系人头像占位。 -->
          <div class="conv-avatar" style="background: #4f7cff">{{ contact.nickname.slice(0, 1) }}</div>
          <!-- 联系人昵称、角色和在线状态。 -->
          <div class="conv-body">
            <!-- 联系人昵称。 -->
            <div class="conv-name">{{ contact.nickname }}</div>
            <!-- 角色和在线/离线状态。 -->
            <div class="conv-preview">{{ contact.role }} · {{ contact.online ? '在线' : '离线' }}</div>
          </div>
        </div>
        <!-- 没有匹配联系人时的空状态。 -->
        <div v-if="contacts.length === 0" class="empty-hint">没有找到联系人</div>
      </div>
      <!-- 群聊模式下的创建按钮。 -->
      <template v-if="groupMode" #footer>
        <!-- 取消创建。 -->
        <el-button @click="newChatVisible = false">取消</el-button>
        <!-- 创建群聊，按钮上显示已选人数。 -->
        <el-button type="primary" @click="createGroup">创建群聊（{{ groupMembers.length }}）</el-button>
      </template>
    </el-dialog>

    <!-- 客服服务评价弹窗。 -->
    <el-dialog v-model="rateVisible" title="服务评价" width="360px">
      <!-- 评价说明。 -->
      <p style="margin: 0 0 12px; color: #6b7488; font-size: 13px">本次客服服务已结束，给个评价吧</p>
      <!-- 星级评分，默认 5 星。 -->
      <el-rate v-model="rateStars" size="large" show-score />
      <!-- 评价弹窗底部。 -->
      <template #footer>
        <!-- 稍后评价，直接关闭。 -->
        <el-button @click="rateVisible = false">稍后</el-button>
        <!-- 提交评价。 -->
        <el-button type="primary" @click="submitRate">提交评价</el-button>
      </template>
    </el-dialog>
  </div>
</template>