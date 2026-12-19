window.PLAN = window.PLAN || [];
window.PLAN.push({
  week: 3,
  theme: '客服工作台与工单：排队、抢单、状态机、SLA',
  desc: '这一周是项目最像「业务系统」的部分：客户排队、坐席上线、自动分配、转接、工单流转、超时升级。重点不是写页面，而是把状态和并发想清楚。',
  days: [
    {
      day: 15,
      title: '客服会话与排队 ZSet',
      hours: '约 4 小时',
      goal: '实现「用户点联系客服 → 进入排队 → 返回排队位置」，理解 ZSet 为什么适合做队列。',
      deliver: ['排队接口', '队列 ZSet', '排队位置'],
      sections: [
        {
          title: '三类会话：单聊、群聊、客服',
          goal: '在 `im_conversation.type` 上区分 1/2/3，并说明客服会话为什么要单独建 `cs_session`。',
          result: '客服会话既能复用消息能力，又能单独记录排队/坐席/评分。',
          tech: {
            name: '会话复用 + 业务扩展表',
            why: '为客服单独做一套消息表会重复造轮子；在通用会话上挂业务表最划算。',
            intro: '`im_conversation` 存消息通道，`cs_session` 存客服业务状态，一对一关联。'
          },
          role: '它决定后面消息、工单、统计能不能复用同一套基础设施。',
          backend: [
            '客服会话 `biz_key = cs:userId:uuid`，同一用户可多次咨询但同一时间只有一条进行中。',
            '创建时同时建 conversation、member（客户+坐席）、cs_session。',
            '会话标题可用「客服咨询 · 昵称」，方便列表展示。'
          ],
          frontend: '前端「联系客服」只需要调一个接口，拿到 conversationId 后跳聊天页。',
          verify: ['调用后三张表都有记录', '重复点击不会建出两条进行中的客服会话'],
          pitfall: '客服会话结束后用户再发消息，应该复用同一条会话重新排队，而不是新建。'
        },
        {
          title: '排队 ZSet：score 是「可被分配的时间」',
          goal: '把排队会话放进 `cs:queue:{skillGroup}`，按时间先来先服务。',
          result: '`ZRANGE` 能看到排队顺序；worker 每 2 秒取最早的一条。',
          tech: {
            name: 'Redis ZSet',
            why: 'ZSet 按 score 排序且 O(logN) 插入/删除；比 List 更适合「按时间+可重试」。',
            intro: 'member=sessionId，score=时间戳；score 大于当前时间表示「还没到重试时间」。'
          },
          role: '队列是客服分配的核心数据结构，也是「先来先服务」的保证。',
          backend: [
            '创建排队时 `ZADD score=now`；worker `ZPOPMIN` 取最早 5 条。',
            '取出来发现 score>now 就原样塞回，避免提前消费。',
            '没有可用坐席时重新 `ZADD score=now+10s`，10 秒后再试。'
          ],
          frontend: '前端展示「排队中 · 第 N 位」，N 来自 `ZRANK+1`。',
          verify: ['连续 3 个用户排队，ZRANGE 顺序与进入顺序一致', 'worker 取出后队列长度减少'],
          pitfall: 'score 用秒还是毫秒要统一；混用会导致「永远不到时间」。'
        },
        {
          title: '排队位置与等待时长',
          goal: '返回当前排队序号和预计等待时间。',
          result: '用户能看到「前面还有 2 人，预计 3 分钟」。',
          tech: {
            name: 'ZRANK + 固定估算',
            why: '精确预估需要历史数据；演示用「人数 × 平均处理时长」足够。',
            intro: '`ZRANK key sessionId` 得到从 0 开始的位置；平均时长可按 90 秒估算。'
          },
          role: '它是用户体验的一部分，也让你练习「读 Redis 结构」。',
          backend: [
            '位置为 null 说明已被分配或已结束，返回状态让前端刷新。',
            '等待时长 = 位置 × 平均处理秒数，最少 30 秒。',
            '不要把它做成强一致；排队位置允许短暂偏差。'
          ],
          frontend: '轮询或 WS 事件更新位置；不需要自己算。',
          verify: ['3 人排队时位置分别是 0/1/2', '被接入后位置返回 null'],
          pitfall: 'ZSet 的 rank 是实时变化的，前端缓存久了会显示错。'
        }
      ]
    },
    {
      day: 16,
      title: '坐席在线：intent、心跳、离线释放',
      hours: '约 3.5 小时',
      goal: '让「上线/下线」真实可信：关页面、断网、刷新都不会立刻丢会话。',
      deliver: ['上下线接口', '90 秒心跳', '下线释放'],
      sections: [
        {
          title: '两个 Redis key：intent 与 hb',
          goal: '用 `cs:agent:intent:{id}` 表示「想在线」，`cs:agent:hb:{id}` 表示「真的活着」。',
          result: '短暂断网后 WS 恢复，坐席自动回到在线，不需要重新点上线。',
          tech: {
            name: '意图键（无 TTL）+ 心跳键（90s TTL）',
            why: '只存一个在线标记，无法区分「主动下线」和「网络抖动」；两个键才能做自愈。',
            intro: '点上线写 intent；任何 WS 活动刷新 hb；点下线删两个键。'
          },
          role: '它决定坐席会不会被误判离线，以及下线后会话怎么处理。',
          backend: [
            '`markOnline` 写 intent + hb + 加入 online 集合。',
            '`heartbeat` 先看 intent 是否存在，存在才续 hb（避免把没上线的坐席自动拉上线）。',
            '`markOffline` 删三个键，并触发会话释放。'
          ],
          frontend: '工作台开关调用上线/下线接口；开关状态以接口返回为准，不要只改本地变量。',
          verify: ['点上线后 Redis 三个键都在', '关页面 90 秒后 hb 消失，intent 保留', '重新打开页面自动恢复在线'],
          pitfall: '只刷 hb 不看 intent，会把「从未上线」的坐席自动变成在线。'
        },
        {
          title: '心跳续期与断连宽限',
          goal: 'WS 每次 PING/消息都续期；断连不立即释放，等心跳过期。',
          result: '刷新页面不会丢会话；真正断网 90 秒才释放。',
          tech: {
            name: 'TTL + 定时清扫',
            why: '立即释放会把「刷新页面」当成下线，用户体验极差。',
            intro: '`AgentPresenceSweeper` 每 30 秒扫描 online 集合，hb 不存在则视为离线。'
          },
          role: '它是「在线状态」和「会话归属」之间的桥梁。',
          backend: [
            '`afterConnectionClosed` 只注销本机 session，不直接下线。',
            'sweeper 发现 hb 过期 → `markOffline` + `releaseSessions`。',
            '释放时给客户发系统消息「客服已离线，正在重新分配」。'
          ],
          frontend: '前端看到 CS_QUEUED 事件后刷新排队横幅。',
          verify: ['刷新工作台页面，会话仍在自己名下', '停掉 WS 100 秒后会话被放回队列'],
          pitfall: '刷新页面时旧连接关闭、新连接建立有 1–2 秒空窗，宽限期必须大于这个时间。'
        },
        {
          title: '下线释放：会话回到队列',
          goal: '坐席主动下线时，把他进行中的会话全部重新排队。',
          result: '客户收到「正在重新分配」，其他在线坐席能接到。',
          tech: {
            name: '批量更新 + 事件通知',
            why: '坐席走了会话不能悬空；必须回到队列让系统重新分配。',
            intro: '`releaseSessions(agentId)` 把 status=2 的会话改回 1、清空 agent_id、重新 ZADD。'
          },
          role: '它是客服系统「不丢客户」的关键兜底。',
          backend: [
            '先查该坐席所有进行中会话，再逐条更新，避免漏。',
            '清空 `agent_id/first_response_at` 等字段要用 UpdateWrapper。',
            '重新入队后广播 CS_QUEUED，客户横幅恢复「排队中」。'
          ],
          frontend: '客户页面收到事件后展示排队；坐席页面移除这些会话。',
          verify: ['坐席下线后，会话 status 变回 1', '另一个在线坐席能在等待列表看到'],
          pitfall: '释放和自动分配可能并发；CAS 的 `agent_id IS NULL` 条件能兜住。'
        }
      ]
    },
    {
      day: 17,
      title: '分配与抢单：CAS、容量、自动分配',
      hours: '约 4 小时',
      goal: '让系统自动把排队会话分给最合适的在线坐席，同时支持手动抢单。',
      deliver: ['自动分配', 'CAS 抢单', '容量上限'],
      sections: [
        {
          title: '候选坐席：在线 + 技能组 + 余量',
          goal: '定义「谁有资格接这个会话」。',
          result: '离线、满员、技能组不匹配的坐席不会出现在候选里。',
          tech: {
            name: '多维过滤 + 负载排序',
            why: '只按在线选人会把人累死；要按当前会话数做简单负载均衡。',
            intro: '先过滤角色/状态/技能组/在线/余量，再按进行中会话数升序。'
          },
          role: '它决定分配是否公平、客户等待是否最短。',
          backend: [
            '角色限 AGENT/SUPERVISOR，账号 status=1，技能组一致。',
            '在线看 Redis hb，不看本机 registry。',
            '进行中数量 < `max_sessions`（默认 5，管理员 1）。'
          ],
          frontend: '前端不需要参与选人；只在转接下拉里展示在线坐席。',
          verify: ['离线坐席不出现在候选', '满 5 个会话的坐席不再被分配'],
          pitfall: '统计进行中数量要按 status=2 且 agent_id=当前人，别把排队算进去。'
        },
        {
          title: 'CAS 抢单：UPDATE ... WHERE agent_id IS NULL',
          goal: '用一条带条件的 UPDATE 保证一个会话只能被一个人抢到。',
          result: '两个坐席同时点接入，只有一个成功，另一个收到 409。',
          tech: {
            name: 'Compare-And-Set（数据库行锁）',
            why: '先查后改在并发下会双写；带条件的 UPDATE 是原子的。',
            intro: '`UPDATE cs_session SET agent_id=? WHERE id=? AND agent_id IS NULL AND status=1`，影响行数为 1 才算成功。'
          },
          role: '它是客服并发场景的核心，和黑马点评的「库存扣减」是同一类问题。',
          backend: [
            '`acceptCas` 返回影响行数；0 表示被抢/已结束。',
            '抢到后加成员、发系统消息、通知客户、广播给其他坐席。',
            '自动分配也走同一个 CAS，不要另写一套。'
          ],
          frontend: '抢单失败收到 409 后刷新列表，不要反复重试。',
          verify: ['并发 10 次接入同一会话，只有 1 次成功', '失败方收到 409'],
          pitfall: 'CAS 成功后还要检查坐席容量，否则并发下会超卖。'
        },
        {
          title: '自动分配 worker：2 秒一轮',
          goal: '后台定时把队列里的会话分给在线坐席。',
          result: '坐席上线后 2 秒内自动接到排队客户。',
          tech: {
            name: '定时任务 + 队列',
            why: '没有 worker 就只能靠坐席手动点，客户会一直等。',
            intro: '`@Scheduled(fixedDelay=2000)` 每次取 5 条，逐条尝试分配。'
          },
          role: '它让「排队 → 接入」自动闭环，也是双实例下需要防重的点。',
          backend: [
            '取出来后先判断 score 是否到期，没到期塞回。',
            '分配异常要把会话补回队列，否则会永久卡「排队中」。',
            '多实例同时跑 worker 没问题，CAS 会保证只有一个成功。'
          ],
          frontend: '前端只收 CS_ASSIGNED 事件；不需要轮询。',
          verify: ['一个客户排队 + 一个坐席上线，2 秒内自动接入', '停掉 worker 后不再自动分配'],
          pitfall: '`ZPOPMIN` 已经把成员删了；抛异常不补回就会丢单。'
        }
      ]
    },
    {
      day: 18,
      title: '会话流转：转接、结束、评价、快捷回复',
      hours: '约 3.5 小时',
      goal: '把客服会话从「接入」走到「结束」，并保证只能操作自己的会话。',
      deliver: ['转接', '结束+评价', '快捷回复'],
      sections: [
        {
          title: '转接：目标必须在线，原坐席要退出',
          goal: '实现 `POST /api/cs/sessions/{id}/transfer`。',
          result: '转接后新坐席能收发消息，原坐席看不到新消息。',
          tech: {
            name: '归属校验 + 成员变更 + 通告',
            why: '不校验归属，任何坐席都能转走别人的会话；不删旧成员，原坐席还能偷看。',
            intro: '校验当前坐席=会话坐席（主管例外）→ 校验目标在线 → 更新 agent_id → 旧成员 left_at。'
          },
          role: '它是客服协作的核心，也是越权漏洞高发点。',
          backend: [
            '目标离线返回 409「该坐席已离线，无法转接」。',
            '`conversationService.leave` 把旧坐席 left_at 置为当前时间。',
            '给客户发系统消息「已转接给 XX」，并广播 CS_TRANSFER。'
          ],
          frontend: '转接下拉只列在线坐席；成功后当前会话从列表移除。',
          verify: ['转接给离线坐席返回 409', '原坐席再发消息返回 403'],
          pitfall: '只改 cs_session.agent_id 不改成员表，消息权限仍按旧成员判断。'
        },
        {
          title: '结束与评价：状态落库、满意度',
          goal: '实现结束会话、写总结/标签、客户评分。',
          result: '会话 status=3，工单可关联，评价写入满意度。',
          tech: {
            name: '状态机 + 评分表字段',
            why: '结束不是删除；要保留历史、统计、质检。',
            intro: '结束写 `ended_at/summary/tags/close_reason`；评分写 `satisfaction/comment`。'
          },
          role: '它是客服 KPI 和看板数据的来源。',
          backend: [
            '只有进行中的会话能结束；重复结束直接返回当前状态。',
            '结束后客户再发消息，复用会话重新排队。',
            '评分 1–5，只有会话参与者能评，且只能评一次。'
          ],
          frontend: '结束弹窗填总结；客户侧弹出评分。',
          verify: ['结束后 status=3 且有 ended_at', '重复结束不报错', '评分后 satisfaction 有值'],
          pitfall: '结束后不要把会话成员删掉，否则历史消息查不了。'
        },
        {
          title: '快捷回复：全局 + 个人',
          goal: '坐席能一键插入常用话术。',
          result: '工作台侧边有快捷回复列表，点击插入输入框。',
          tech: {
            name: 'owner_id=0 全局 / >0 个人',
            why: '一张表同时支持系统预置和个人自定义，避免两张表。',
            intro: '查询 `owner_id=0 OR owner_id=当前用户`，按使用次数排序。'
          },
          role: '它是坐席效率工具，也是「简单 CRUD + 权限」练习。',
          backend: [
            '新增/删除只能操作自己的；全局的只有管理员能改。',
            '内容长度限制 500 字。',
            '按 `use_count` 倒序，常用在前。'
          ],
          frontend: '点击后把内容插入 Composer，不直接发送。',
          verify: ['个人快捷回复只有自己能看到', '管理员能新增全局回复'],
          pitfall: '删除用逻辑删除；物理删除会让历史引用断掉。'
        }
      ]
    },
    {
      day: 19,
      title: '工单：模型、状态机、权限',
      hours: '约 4 小时',
      goal: '实现工单创建、分配、响应、解决、关闭、重开，并保证状态流转合法。',
      deliver: ['工单 CRUD', '状态机', '越权防护'],
      sections: [
        {
          title: '工单模型：编号、优先级、SLA 时限',
          goal: '设计 ticket 表：谁建的、谁处理、什么状态、何时到期。',
          result: '每张工单有唯一编号 `TKyyyyMMdd0001`，并带首次响应/解决时限。',
          tech: {
            name: '业务编号 + 时间字段',
            why: '自增 id 不适合给用户看；按日期编号更友好，也方便按天统计。',
            intro: 'Redis `INCR tk:no:{yyyyMMdd}` 生成序号，撞号时重试。'
          },
          role: '工单是客服的「正式承诺」，SLA 和统计都挂在它上面。',
          backend: [
            '优先级 1–4 对应 4h/8h/24h/72h。',
            '创建时算 `respond_due_at`、`resolve_due_at`，并写入 SLA ZSet。',
            '编号生成失败要重试，不能返回 500。'
          ],
          frontend: '前端只展示编号和优先级；不需要自己算时限。',
          verify: ['连续创建 3 张工单编号递增', '不同优先级时限不同'],
          pitfall: '日期边界（23:59）要按服务器时区，不能按 UTC 算。'
        },
        {
          title: '状态机：哪些流转合法',
          goal: '把 OPEN → PROCESSING → RESOLVED → CLOSED 的规则写进 Service。',
          result: '非法流转返回 409，前端按钮与状态一致。',
          tech: {
            name: '显式状态机',
            why: '靠前端隐藏按钮不可靠；后端必须拒绝非法流转。',
            intro: '每个动作校验当前状态：response 只允许 OPEN/REOPENED/PROCESSING；close 只允许 RESOLVED/PENDING_USER。'
          },
          role: '它保证数据不会出现「已关闭又变成处理中」的脏状态。',
          backend: [
            '`resolve` 已解决/已关闭直接 409。',
            '`close` 未解决不能关；重复关直接返回当前状态。',
            '`reopen` 只允许 RESOLVED/CLOSED，并清空 resolved_at/closed_at。'
          ],
          frontend: '按状态显示可用按钮；收到 409 时刷新详情。',
          verify: ['OPEN 直接 close 返回 409', 'RESOLVED 后 response 返回 409', '重开后 resolved_at 为空'],
          pitfall: '`updateById` 无法把 resolved_at 置空，必须用 UpdateWrapper。'
        },
        {
          title: '权限：创建人、处理人、客服角色',
          goal: 'reopen/comment 只允许相关人操作。',
          result: '路人用户不能给别人的工单加备注或重开。',
          tech: {
            name: '参与者校验',
            why: '工单可能包含手机号/订单号，越权读取和写入都是事故。',
            intro: '允许：创建人、当前处理人、AGENT/SUPERVISOR/ADMIN。'
          },
          role: '它是「水平越权」的典型练习，面试常问 IDOR。',
          backend: [
            'Service 里统一 `requireParticipant`，不要只在 Controller 判断。',
            '详情接口也要校验：非参与者返回 403。',
            '管理员可以看全部，但要记录审计日志。'
          ],
          frontend: '前端隐藏按钮只是体验，不能当权限。',
          verify: ['路人 reopen 返回 403', '创建人可以重开', '处理人可以备注'],
          pitfall: '只在 Controller 加 `requireAgent` 会漏掉「创建人」这种合法场景。'
        }
      ]
    },
    {
      day: 20,
      title: 'SLA：定时调度与超时升级',
      hours: '约 3.5 小时',
      goal: '工单快到期/已超时时自动升级优先级并通知。',
      deliver: ['SLA ZSet', '定时扫描', '幂等升级'],
      sections: [
        {
          title: 'SLA ZSet：score 是到期时间',
          goal: '把所有未完成工单放进 `tk:sla:pending`，按 respond_due_at 排序。',
          result: '调度器每次只取「已经到期」的工单。',
          tech: {
            name: 'ZSet 延时队列',
            why: '每秒扫全表太慢；ZSet 按时间排序，取到期即可。',
            intro: '`ZADD score=dueAt`；`ZRANGEBYSCORE -inf now` 取到期集合。'
          },
          role: '它是「定时任务」最常用的实现方式，也避免扫表。',
          backend: [
            '创建/重开时 ZADD；解决/关闭时 ZREM。',
            '调度器每次取 50 条，避免一次处理太多。',
            '处理成功后再 ZREM，失败留到下一轮。'
          ],
          frontend: '前端不需要知道 ZSet，只看到优先级变化/通知。',
          verify: ['创建工单后 ZCARD 增加', '解决后 ZCARD 减少'],
          pitfall: 'score 单位统一毫秒；秒和毫秒混用会提前/延后触发。'
        },
        {
          title: '升级逻辑：P3 → P2 → P1，且只升一次',
          goal: '超时工单优先级向 P1 靠拢，重复投递不重复升级。',
          result: 'P3 超时变 P2，再超时变 P1；不会反向降级。',
          tech: {
            name: '幂等标记 `sla_breached`',
            why: '调度器可能重复投递；不幂等会连续降级/重复通知。',
            intro: '第一次升级把 `sla_breached=1`，后续事件直接返回。'
          },
          role: '它体现「至少一次投递 + 幂等消费」的经典组合。',
          backend: [
            '优先级 `max(1, p-1)`，别写成 `p+1`（那会降级）。',
            '升级后重算时限并重新 ZADD。',
            '发通知给处理人/主管，写 ticket_log。'
          ],
          frontend: '工单详情显示「SLA 已超时」标签。',
          verify: ['P3 超时后变 P2', '同一工单重复投递只升一次', '日志只有一条 SLA_UPGRADE'],
          pitfall: '把「优先级数字大」当成「优先级高」会导致方向反了。'
        },
        {
          title: 'Kafka 扩散：调度与处理解耦',
          goal: '调度器只负责发现到期，升级动作由消费者执行。',
          result: '调度器可以多实例跑，消费者幂等即可。',
          tech: {
            name: '定时任务 + MQ',
            why: '调度器里直接升级会变慢且难重试；拆开后职责清晰。',
            intro: '调度器发 `ticket.sla.due`，`TicketSlaConsumer` 调 `applySlaUpgrade`。'
          },
          role: '它是「定时 + 异步」的标准组合。',
          backend: [
            '事件带 ticketId 和原因，消费失败可重试。',
            '消费者先查状态，已解决/已关闭直接忽略。',
            '多实例消费同一 topic 用同一组即可，靠幂等兜底。'
          ],
          frontend: '无感，只看到通知和优先级变化。',
          verify: ['模拟到期后收到通知', '停掉消费者，恢复后能补处理'],
          pitfall: '调度器不要在事务里发 MQ；先提交再发。'
        }
      ]
    },
    {
      day: 21,
      title: '统计看板与审计',
      hours: '约 3 小时',
      goal: '做出管理员看板：会话量、工单量、SLA 超时、坐席负载。',
      deliver: ['看板接口', '统计 SQL', '审计日志'],
      sections: [
        {
          title: '看板指标与 SQL 口径',
          goal: '定义每个指标怎么算，避免「同名不同数」。',
          result: '看板数字与工单列表能对上。',
          tech: {
            name: '聚合 SQL + 缓存',
            why: '实时 COUNT 大表会慢；演示数据量小可直接查，生产可加 10 秒缓存。',
            intro: '今日工单按 `created_at >= CURDATE()`；超时按 `sla_breached=1`。'
          },
          role: '它是项目演示的门面，也是「数据口径」训练。',
          backend: [
            '指标：今日会话、今日工单、待处理、SLA 超时、平均满意度。',
            'SQL 写在 Mapper 注解里，避免字符串拼接。',
            '时间统一用数据库时区，前端只展示。'
          ],
          frontend: '管理页只渲染数字卡片，不需要计算。',
          verify: ['手工 COUNT 与看板一致', '跨天边界正确'],
          pitfall: '`CURDATE()` 与 JVM 时区不一致会差 8 小时。'
        },
        {
          title: '审计日志：谁在什么时候改了什么',
          goal: '记录工单流转、敏感词变更、坐席操作。',
          result: '管理端能按时间/操作人筛选审计记录。',
          tech: {
            name: 'append-only 日志表',
            why: '审计不能改；只追加最安全。',
            intro: '`ticket_log` 存 action/from/to/operator/remark；管理端聚合查询。'
          },
          role: '它是「可追责」的基础，也是面试里「怎么做审计」的答案。',
          backend: [
            '所有状态变更都写一条日志，和业务更新同事务。',
            '操作人从 UserContext 取，不信任前端传。',
            '审计查询只允许 ADMIN/SUPERVISOR。'
          ],
          frontend: '工单详情时间线读日志；管理页可按人筛选。',
          verify: ['每次流转都有日志', '普通用户查审计返回 403'],
          pitfall: '日志写在事务外，业务回滚了日志还在，会出现「幽灵记录」。'
        },
        {
          title: '分页、导出与性能边界',
          goal: '列表接口支持分页、上限、关键词搜索。',
          result: '数据量变大也不会一次拉全表。',
          tech: {
            name: 'MyBatis-Plus 分页 + size 上限',
            why: '不设上限的 size 是常见事故；导出要单独限流。',
            intro: '`Page<T>` 返回 records/total；size 夹到 100。'
          },
          role: '它是「接口健壮性」的基本功。',
          backend: [
            '关键词搜索用 `like`，注意走索引的前缀匹配。',
            '导出最多 1 万行，超过提示缩小范围。',
            '慢查询加索引，不要靠加机器。'
          ],
          frontend: '表格分页传 page/size；导出按钮单独调接口。',
          verify: ['size=1000 实际只返回 100', 'total 与列表一致'],
          pitfall: '`Page` 的 size 不做上限，恶意请求会拖垮数据库。'
        }
      ]
    }
  ]
});