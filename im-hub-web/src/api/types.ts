/**
 * 前后端共享的接口数据模型：登录用户、消息、会话、客服会话、工单与分页结构。
 * 被谁使用：api/index.ts 的请求泛型、stores/user.ts、ws/socket.ts 以及所有视图组件。
 * 关键边界：字段名与后端 JSON 一一对应；带 ? 的字段可能缺失；type/status 等数字是约定枚举，
 * 前端只在少数位置做数字分支（如消息 1 文本 / 2 图片 / 3 文件 / 4 系统），新增枚举值需同步判断。
 */

// 登录用户资料：登录、注册、/auth/me 以及成员列表共用。
export interface UserInfo {
  // 用户唯一 ID；消息 senderId、成员 userId、会话 peerId 都靠它关联。
  id: number;
  // 登录名，管理后台和用户资料中展示。
  username: string;
  // 昵称；store.displayName 优先取昵称，缺失时回退到用户名。
  nickname: string;
  // 头像 URL；当前界面在没有头像时用昵称首字兜底。
  avatar: string;
  // 系统角色：USER / AGENT / SUPERVISOR / ADMIN，决定菜单和路由权限。
  role: string;
  // 坐席技能组，客服排队路由时用于匹配可接待的坐席。
  skillGroup: string;
  // 坐席可同时接待的会话数上限。
  maxSessions: number;
  // 细粒度权限码列表，当前前端主要用 role 判断，保留给后续按钮级鉴权。
  permissions: string[];
}

// 登录/注册成功后的会话载荷：双 token + 用户资料。
export interface LoginResp {
  // 业务请求使用的访问令牌，由请求拦截器写入 Authorization: Bearer。
  accessToken: string;
  // 刷新令牌，仅在访问令牌 401 时用于换取新的一对 token。
  refreshToken: string;
  // 访问令牌有效期（秒），当前前端不主动计时，只作为后端返回信息。
  expiresIn: number;
  // 当前登录用户资料，登录成功后立即写入 Pinia。
  user: UserInfo;
}

// IM 消息实体；乐观发送时前端会额外补 pending/failed 字段。
export interface Message {
  // 服务端消息 ID；本地乐观消息先用 -Date.now() 占位，收到 ACK 后替换。
  id: number;
  // 所属会话 ID；WebSocket 外层消息也带该字段，用于判断是否属于当前会话。
  conversationId: number;
  // 会话内单调递增序号；用于排序、已读上报和断线后的增量同步。
  seq: number;
  // 发送者用户 ID；与当前用户比较决定消息气泡在左侧还是右侧。
  senderId: number;
  // 发送者昵称，群聊和坐席工作台需要展示发送人。
  senderName: string;
  // 发送者头像 URL。
  senderAvatar: string;
  // 消息类型：1 文本、2 图片、3 文件、4 系统消息。
  type: number;
  // 文本内容或附件文件名；消息撤回后会被置空。
  content: string;
  // 扩展载荷；图片/文件上传后存放 url、name、size、mime 等元数据。
  extra: Record<string, any>;
  // 消息状态：1 正常、2 已撤回。
  status: number;
  // 客户端幂等 ID；ACK、错误回执和乐观消息替换都靠它精确匹配。
  clientMsgId?: string;
  // 服务端创建时间字符串，前端用 dayjs 格式化展示。
  createdAt: string;
  // 前端临时标记：消息已本地渲染、仍在等待服务端确认。
  pending?: boolean;
  // 前端临时标记：发送失败，界面提示“发送失败”。
  failed?: boolean;
}

// 会话成员信息，群聊详情和在线判断使用。
export interface Member {
  // 成员用户 ID。
  userId: number;
  // 成员昵称。
  nickname: string;
  // 成员头像 URL。
  avatar: string;
  // 成员的系统角色。
  role: string;
  // 成员当前是否在线，用于群会话“有人在线”的判断。
  online: boolean;
  // 群内角色（如群主/普通成员），由后端定义。
  memberRole: number;
}

// 会话列表/详情实体，单聊、群聊和客服会话共用。
export interface Conversation {
  // 会话 ID，作为历史消息、已读、置顶等接口的主键。
  id: number;
  // 会话类型：1 单聊、2 群聊、3 客服会话。
  type: number;
  // 会话标题；单聊通常是对方昵称，群聊是群名。
  title: string;
  // 会话创建者/归属用户 ID。
  ownerId: number;
  // 会话状态（后端定义），当前前端未直接分支展示。
  status: number;
  // 最后一条消息，用于列表预览以及是否已撤回的判断。
  lastMessage?: Message;
  // 当前用户在该会话的未读数，显示为列表角标。
  unread: number;
  // 是否置顶；列表右键点击会切换该状态。
  pinned: boolean;
  // 是否免打扰。
  muted: boolean;
  // 单聊对端用户 ID。
  peerId?: number;
  // 单聊对端昵称。
  peerName?: string;
  // 单聊对端头像地址；群聊为空。
  peerAvatar?: string;
  // 单聊对端是否在线，聊天头部据此显示在线/离线。
  peerOnline: boolean;
  // 群成员数量，群聊头部展示。
  memberCount: number;
  // 群成员列表；用于判断群内是否有其他人在线。
  members?: Member[];
  // 最后更新时间，会话列表展示为 HH:mm。
  updatedAt: string;
}

// 客服会话实体：排队、接入、转接、结束与评价流程共用。
export interface CsSession {
  // 客服会话 ID（注意不是 IM 的 conversationId）。
  id: number;
  // 关联的 IM 会话 ID，用于拉取聊天记录和发消息。
  conversationId: number;
  // 发起咨询的用户 ID。
  userId: number;
  // 发起咨询的用户昵称。
  userName: string;
  // 接待坐席 ID；尚未接入时为空。
  agentId?: number;
  // 接待坐席昵称。
  agentName?: string;
  // 技能组，决定排队时被路由到哪类坐席。
  skillGroup: string;
  // 客服会话状态：1 排队中、2 进行中，其他值按已结束处理。
  status: number;
  // 排队优先级，数字越小越优先。
  priority: number;
  // 进入排队的时间。
  queuedAt: string;
  // 坐席接入时间。
  acceptedAt?: string;
  // 会话结束时间。
  endedAt?: string;
  // 会话小结，结束时由坐席填写。
  summary?: string;
  // 会话标签，逗号分隔的字符串。
  tags?: string;
  // 用户满意度评分（1–5 星）。
  satisfaction?: number;
  // 当前排队位置，1 表示下一位。
  queuePosition: number;
  // 最后一条消息摘要，坐席列表展示。
  lastMessagePreview?: string;
  // 已等待秒数，坐席列表和聊天头部展示。
  waitSeconds: number;
}

// 工单流转日志，记录每一次状态变化。
export interface TicketLog {
  // 流转记录 ID。
  id: number;
  // 动作名称，如创建、分配、响应、解决。
  action: string;
  // 变更前状态。
  fromStatus: string;
  // 变更后状态。
  toStatus: string;
  // 操作人用户 ID。
  operatorId: number;
  // 操作人昵称。
  operatorName: string;
  // 操作备注。
  remark: string;
  // 记录创建时间。
  createdAt: string;
}

// 工单实体；列表、详情、SLA 状态和流转日志共用。
export interface Ticket {
  // 工单 ID，接口操作主键。
  id: number;
  // 业务工单号，列表与详情抽屉标题展示。
  ticketNo: string;
  // 工单标题。
  title: string;
  // 问题描述。
  description: string;
  // 分类：bug / request / account / other。
  category: string;
  // 优先级 1–4，数字越小越紧急。
  priority: number;
  // 工单状态：OPEN / PROCESSING / PENDING_USER / RESOLVED / CLOSED / REOPENED。
  status: string;
  // 创建人用户 ID。
  creatorId: number;
  // 创建人昵称。
  creatorName: string;
  // 处理人用户 ID；未分配时为空。
  assigneeId?: number;
  // 处理人昵称。
  assigneeName?: string;
  // 来源 IM 会话 ID，可从会话直接转工单。
  conversationId?: number;
  // 首次响应时间，用于计算 SLA 首次响应指标。
  firstResponseAt?: string;
  // 首次响应截止时间。
  respondDueAt?: string;
  // 解决截止时间。
  resolveDueAt?: string;
  // 实际解决时间。
  resolvedAt?: string;
  // 实际关闭时间。
  closedAt?: string;
  // 是否已触发 SLA 超时。
  slaBreached: boolean;
  // 工单创建时间。
  createdAt: string;
  // 流转记录，详情抽屉按时间展示。
  logs?: TicketLog[];
}

// 通用分页结果包装。
export interface PageResult<T> {
  // 符合条件的总条数。
  total: number;
  // 当前页码（从 1 开始）。
  page: number;
  // 每页条数。
  size: number;
  // 当前页的数据记录。
  records: T[];
}