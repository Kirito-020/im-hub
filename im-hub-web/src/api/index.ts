/**
 * REST API 门面：按业务域聚合认证、聊天、客服、工单、管理、用户和通知接口。
 * 被谁使用：stores/user.ts、ws/socket.ts 以及 App、Chat、Workbench、Tickets、Admin 等视图。
 * 关键边界：所有方法都通过 request<T>() 自动解包后端 { code, msg, data }；
 * URL 由 axios 的 /api baseURL 统一加前缀；分页参数 page 从 1 开始；
 * 发送消息必须携带 clientMsgId 以保证 WebSocket/HTTP 双通道幂等。
 */

// 引入统一请求函数；它负责鉴权、业务码校验和错误抛出。
import { request } from './request';
// 引入各业务域的数据模型，仅用于请求/响应泛型。
import type {
  Conversation,
  CsSession,
  LoginResp,
  Message,
  PageResult,
  Ticket,
  UserInfo,
} from './types';

// 认证域：登录、注册、当前用户、刷新令牌和登出。
export const authApi = {
  // 用户名密码登录，返回双 token 和用户资料。
  login: (username: string, password: string) =>
    request<LoginResp>({ url: '/auth/login', method: 'post', data: { username, password } }),
  // 注册新账号；昵称可选，role 不传时由后端给默认角色。
  register: (data: { username: string; password: string; nickname?: string; role?: string }) =>
    request<LoginResp>({ url: '/auth/register', method: 'post', data }),
  // 拉取当前登录用户资料，路由守卫在首次进入时调用。
  me: () => request<UserInfo>({ url: '/auth/me', method: 'get' }),
  // 显式刷新 token；请求层拦截器另有原生 fetch 版本用于 401 单飞刷新。
  refresh: (refreshToken: string) =>
    request<{ accessToken: string; refreshToken: string; expiresIn: number }>({
      url: '/auth/refresh',
      method: 'post',
      data: { refreshToken },
    }),
  // 服务端登出，使当前会话令牌失效；前端即使失败也会本地清理。
  logout: () => request<void>({ url: '/auth/logout', method: 'post' }),
};

// 聊天域：会话、消息、已读、离线同步、WebSocket 票据和文件上传。
export const chatApi = {
  // 获取当前用户可见的会话列表。
  conversations: () => request<Conversation[]>({ url: '/conversations', method: 'get' }),
  // 获取单个会话详情。
  conversation: (id: number) => request<Conversation>({ url: `/conversations/${id}`, method: 'get' }),
  // 创建会话：type=1 单聊传 targetUserId，type=2 群聊传标题和成员 ID。
  createConversation: (data: { type: number; targetUserId?: number; title?: string; memberIds?: number[] }) =>
    request<Conversation>({ url: '/conversations', method: 'post', data }),
  // 置顶/取消置顶会话。
  pin: (id: number, pinned: boolean) =>
    request<Conversation>({ url: `/conversations/${id}/pin`, method: 'put', data: { pinned } }),
  // 免打扰/取消免打扰会话。
  mute: (id: number, muted: boolean) =>
    request<Conversation>({ url: `/conversations/${id}/mute`, method: 'put', data: { muted } }),
  // 分页拉取历史消息：beforeSeq 为空时取最新一页，默认每页 30 条。
  history: (conversationId: number, beforeSeq?: number, size = 30) =>
    request<Message[]>({
      url: '/messages',
      method: 'get',
      params: { conversationId, beforeSeq, size },
    }),
  // 发送消息；clientMsgId 由客户端生成，用于 ACK/失败回执和乐观消息去重。
  send: (data: {
    conversationId: number;
    clientMsgId: string;
    type: number;
    content?: string;
    extra?: Record<string, unknown>;
  }) => request<Message>({ url: '/messages', method: 'post', data }),
  // 撤回消息，后端通常还有 2 分钟时限校验。
  recall: (id: number) => request<void>({ url: `/messages/${id}/recall`, method: 'post' }),
  // 上报会话已读位置；seq 为空时由后端按最新消息处理。
  read: (conversationId: number, seq?: number) =>
    request<{ readSeq: number }>({ url: `/conversations/${conversationId}/read`, method: 'post', params: { seq } }),
  // 获取全部会话的未读总数，App 顶栏角标使用。
  unread: () => request<{ total: number }>({ url: '/conversations/unread', method: 'get' }),
  // 断线补偿：items 形如 conversationId:afterSeq，返回每个会话的增量消息。
  sync: (items: string) =>
    request<Record<string, Message[]>>({ url: '/messages/sync', method: 'get', params: { items } }),
  // 获取 WebSocket 握手票据，避免把 accessToken 直接放进 ws URL。
  wsTicket: () => request<{ ticket: string; expiresIn: number }>({ url: '/ws/ticket', method: 'get' }),
  // 上传图片/附件：先上传拿到 URL，再发一条 type=2/3 的消息。
  upload: (file: File) => {
    // 用 FormData 承载二进制文件。
    const form = new FormData();
    // 字段名固定为 file，与后端上传接口约定一致。
    form.append('file', file);
    // 提交 multipart 表单并返回文件元数据。
    return request<{ url: string; name: string; size: number; mime: string }>({
      url: '/upload',
      method: 'post',
      data: form,
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },
};

// 客服域：用户排队、坐席抢单/转接/结束、在线状态、统计和快捷回复。
export const csApi = {
  // 用户发起客服会话，默认进入 default 技能组排队。
  createSession: (skillGroup = 'default') =>
    request<CsSession>({ url: '/cs/sessions', method: 'post', data: { skillGroup } }),
  // 轮询排队状态、当前位置和预计等待时间。
  queue: (id: number) =>
    request<{ sessionId: number; status: number; position: number; estimatedWaitSeconds: number }>({
      url: `/cs/sessions/${id}/queue`,
      method: 'get',
    }),
  // 坐席查看待接入队列。
  pending: () => request<CsSession[]>({ url: '/cs/sessions/pending', method: 'get' }),
  // 坐席接入会话；后端用 CAS/原子更新避免同一会话被重复抢单。
  accept: (id: number) => request<CsSession>({ url: `/cs/sessions/${id}/accept`, method: 'post' }),
  // 把当前客服会话转接给另一位坐席。
  transfer: (id: number, targetAgentId: number) =>
    request<CsSession>({ url: `/cs/sessions/${id}/transfer`, method: 'post', data: { targetAgentId } }),
  // 结束会话，可带小结、标签和关闭原因。
  end: (id: number, data: { summary?: string; tags?: string; closeReason?: string }) =>
    request<CsSession>({ url: `/cs/sessions/${id}/end`, method: 'post', data }),
  // 用户对已结束的客服会话评分（1–5 星）。
  rate: (id: number, stars: number) =>
    request<void>({ url: `/cs/sessions/${id}/rate`, method: 'post', data: { stars } }),
  // 坐席查看自己进行中的会话。
  mine: () => request<CsSession[]>({ url: '/cs/sessions/mine', method: 'get' }),
  // 坐席查看自己的历史会话。
  myHistory: () => request<CsSession[]>({ url: '/cs/sessions/my-history', method: 'get' }),
  // 坐席上线/下线；下线时后端会把进行中的会话放回队列。
  online: (online: boolean) => request<{ online: boolean }>({ url: '/cs/agent/online', method: 'post', data: { online } }),
  // 坐席工作台统计：进行中、今日接待等。
  stats: () => request<Record<string, number>>({ url: '/cs/agent/stats', method: 'get' }),
  // 获取当前坐席可用的快捷回复。
  quickReplies: () => request<Array<{ id: number; content: string; groupName: string }>>({ url: '/cs/quick-replies', method: 'get' }),
  // 新增一条快捷回复，默认归入“默认”分组。
  addQuickReply: (content: string, groupName = '默认') =>
    request({ url: '/cs/quick-replies', method: 'post', data: { content, groupName } }),
  // 删除快捷回复；后端允许删除自己的或全局话术。
  deleteQuickReply: (id: number) =>
    request<void>({ url: `/cs/quick-replies/${id}`, method: 'delete' }),
};

// 工单域：列表、详情、创建、分配和状态机操作。
export const ticketApi = {
  // 分页查询工单，支持状态和关键字过滤。
  list: (params: { status?: string; keyword?: string; page?: number; size?: number }) =>
    request<PageResult<Ticket>>({ url: '/tickets', method: 'get', params }),
  // 获取工单详情，包含流转日志。
  detail: (id: number) => request<Ticket>({ url: `/tickets/${id}`, method: 'get' }),
  // 创建工单，可从客服会话带入 conversationId。
  create: (data: { title: string; description: string; category?: string; priority?: number; conversationId?: number }) =>
    request<Ticket>({ url: '/tickets', method: 'post', data }),
  // 把工单分配给指定处理人。
  assign: (id: number, assigneeId: number) =>
    request<Ticket>({ url: `/tickets/${id}/assign`, method: 'put', data: { assigneeId } }),
  // 记录首次响应，触发 SLA 首次响应时间。
  response: (id: number, remark?: string) =>
    request<Ticket>({ url: `/tickets/${id}/response`, method: 'post', data: { remark } }),
  // 把工单标记为已解决。
  resolve: (id: number, remark?: string) =>
    request<Ticket>({ url: `/tickets/${id}/resolve`, method: 'post', data: { remark } }),
  // 关闭工单。
  close: (id: number, remark?: string) =>
    request<Ticket>({ url: `/tickets/${id}/close`, method: 'post', data: { remark } }),
  // 重开已关闭/已解决的工单。
  reopen: (id: number, remark?: string) =>
    request<Ticket>({ url: `/tickets/${id}/reopen`, method: 'post', data: { remark } }),
  // 追加一条处理备注。
  comment: (id: number, remark: string) =>
    request<Ticket>({ url: `/tickets/${id}/comment`, method: 'post', data: { remark } }),
  // 获取工单统计（状态分布、SLA 超时率等）。
  statistics: () => request<Record<string, any>>({ url: '/tickets/statistics', method: 'get' }),
};

// 管理域：数据看板、敏感词 DFA 管理和审计日志。
export const adminApi = {
  // 管理看板汇总：今日会话/消息/工单、排队数、在线坐席等。
  dashboard: () => request<Record<string, any>>({ url: '/admin/dashboard', method: 'get' }),
  // 分页查询敏感词。
  words: (params: { keyword?: string; page?: number; size?: number }) =>
    request<PageResult<{ id: number; word: string; action: number; category: string; enabled: number; createdAt: string }>>({
      url: '/admin/sensitive-words',
      method: 'get',
      params,
    }),
  // 新增敏感词；后端会重建 DFA 词库。
  addWord: (data: { word: string; action: number; category?: string }) =>
    request({ url: '/admin/sensitive-words', method: 'post', data }),
  // 修改敏感词内容、处理动作或分类。
  updateWord: (id: number, data: { word?: string; action?: number; category?: string }) =>
    request({ url: `/admin/sensitive-words/${id}`, method: 'put', data }),
  // 删除敏感词。
  deleteWord: (id: number) => request<void>({ url: `/admin/sensitive-words/${id}`, method: 'delete' }),
  // 查看最近的审计日志。
  auditLogs: (limit = 20) => request<Array<Record<string, any>>>({ url: '/admin/audit-logs', method: 'get', params: { limit } }),
};

// 用户域：联系人搜索、在线坐席列表和个人资料修改。
export const userApi = {
  // 按关键字搜索用户，聊天页发起会话时使用。
  list: (keyword?: string) => request<Array<{ id: number; nickname: string; username: string; role: string; online: boolean }>>({
    url: '/users',
    method: 'get',
    params: { keyword },
  }),
  // 获取坐席列表，工作台转接时过滤出在线坐席。
  agents: () => request<Array<{ id: number; nickname: string; role: string; online: boolean }>>({ url: '/users/agents', method: 'get' }),
  // 更新当前用户昵称或头像。
  updateProfile: (data: { nickname?: string; avatar?: string }) =>
    request<{ user: UserInfo }>({ url: '/users/me', method: 'patch', data }),
};

// 通知域：站内通知列表、未读数、单条已读和全部已读。
export const notifyApi = {
  // 获取通知；unreadOnly=true 时只返回未读。
  list: (unreadOnly = false) =>
    request<Array<{ id: number; type: string; title: string; content: string; readFlag: number; createdAt: string }>>({
      url: '/notifications',
      method: 'get',
      params: { unreadOnly },
    }),
  // 获取通知未读数，顶栏铃铛角标使用。
  unreadCount: () => request<{ count: number }>({ url: '/notifications/unread-count', method: 'get' }),
  // 把单条通知标记为已读。
  read: (id: number) => request<void>({ url: `/notifications/${id}/read`, method: 'post' }),
  // 把所有通知标记为已读。
  readAll: () => request<void>({ url: '/notifications/read-all', method: 'post' }),
};