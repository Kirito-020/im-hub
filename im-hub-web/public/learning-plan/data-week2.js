window.PLAN = window.PLAN || [];
window.PLAN.push({
  week: 2,
  theme: '实时与可靠消息：WebSocket、Redis、Kafka、内容安全',
  desc: '这一周把「HTTP 轮询」升级成「长连接推送」，并解决三个问题：消息不丢、不重、跨实例能收到。学完你应该能画出一条消息从 A 浏览器到 B 浏览器的完整路径。',
  days: [
    {
      day: 8,
      title: 'WebSocket 基础：握手、ticket、会话表',
      hours: '约 3.5 小时',
      goal: '让浏览器用一次性 ticket 建立 WS 连接，服务端能按 userId 找到连接。',
      deliver: ['WS 能连上', 'ticket 30 秒过期', '多端可同时在线'],
      sections: [
        {
          title: '为什么用 WebSocket，不用轮询',
          goal: '说清楚轮询、长轮询、SSE、WebSocket 的差别，以及本项目为什么选 WS。',
          result: '能解释「聊天要双向、低延迟、服务端主动推」，并知道 WS 的代价是要自己管心跳和重连。',
          tech: {
            name: 'WebSocket（RFC6455）',
            why: '轮询浪费连接且延迟高；SSE 只能服务端推；WS 全双工，适合聊天和坐席状态。',
            intro: '一次 HTTP Upgrade 握手后保持 TCP 长连接，双方用帧通信；本项目用文本帧传 JSON。'
          },
          role: '它是实时消息的主通道，消息、已读、撤回、输入中、客服事件都走它。',
          backend: [
            'Spring 用 `spring-boot-starter-websocket`，`WebSocketConfig` 注册 `/ws`。',
            '握手前校验 ticket，不把 accessToken 放 URL（会被日志/Referer 泄露）。',
            '连接建立后按 userId 注册到 `WsSessionRegistry`，支持同一账号多标签页。'
          ],
          frontend: '前端用 `new WebSocket(url)`；地址由 Vite 代理 `/ws` 到 8081，不需要写死后端端口。',
          verify: ['浏览器 Network → WS 能看到 101 Switching Protocols', '`hello/CONNECTED` 消息里有 userId'],
          pitfall: 'WS 不是永远在线；网络切换、代理超时都会断，必须有心跳和重连。'
        },
        {
          title: '一次性 ticket：把 token 从 URL 里拿掉',
          goal: '实现 `GET /api/ws/ticket`，30 秒有效，用一次就删。',
          result: '浏览器拿 ticket 连 WS；ticket 过期或重复使用都连不上。',
          tech: {
            name: 'Redis SETEX + 一次性凭证',
            why: 'WS 握手带不了自定义 Header，只能放 URL；直接放 JWT 会泄露到日志。',
            intro: '登录用户换 ticket，Redis 存 `ws:ticket:{ticket}=userId|role`，握手时读取并删除。'
          },
          role: '它是 WS 鉴权的入口，也决定断线重连时怎么重新拿票。',
          backend: [
            'ticket 用 UUID，Redis TTL 30 秒；握手成功立即 delete，防重放。',
            'ticket 值里带 role，WS 层据此判断是不是坐席，用于心跳。',
            '握手失败返回 401 并关闭 socket，不要让匿名连接挂住。'
          ],
          frontend: '重连时重新调 `/api/ws/ticket`，不要缓存 ticket 复用。',
          verify: ['同一 ticket 连第二次被拒绝', '30 秒后连接被拒绝'],
          pitfall: '先 get 再 delete 有极小并发窗口；演示够用，生产可用 Lua 原子取删。'
        },
        {
          title: '会话注册表：userId → 多个连接',
          goal: '实现 `WsSessionRegistry`，支持注册、注销、按用户发送、统计在线。',
          result: '给一个 userId 发消息，他所有标签页都能收到。',
          tech: {
            name: 'ConcurrentHashMap<Long, Set<WebSocketSession>>',
            why: '一个用户可能开多个页面；只存单个 session 会导致另一个页面收不到。',
            intro: '注册时 add，断开时 remove；发送时遍历集合并加锁写。'
          },
          role: '它是本机推送的核心数据结构，也是「在线状态」的本地依据。',
          backend: [
            '发送前判断 `session.isOpen()`，异常要捕获，避免一个坏连接拖垮整个广播。',
            '`sendRaw` 对 session 加 `synchronized`，防止并发写同一连接。',
            '关闭连接时从集合移除；集合空了再删 userId。'
          ],
          frontend: '前端不需要知道注册表；只要处理收到的 JSON 消息。',
          verify: ['同一账号开两个页面，发一条消息两边都收到', '关掉一个页面，另一个仍在线'],
          pitfall: '`WebSocketSession` 不是线程安全的，多线程同时 send 会报错。'
        }
      ]
    },
    {
      day: 9,
      title: '实时消息协议：MSG_SEND、ACK、心跳、重连',
      hours: '约 4 小时',
      goal: '定义一套前后端都能看懂的 WS 协议，并让发送方拿到 ACK。',
      deliver: ['协议文档', 'ACK 回执', '心跳与重连'],
      sections: [
        {
          title: '协议设计：类型、载荷、错误',
          goal: '定义客户端→服务端和服务端→客户端的消息类型，字段固定。',
          result: '一张协议表：PING/PONG、MSG_SEND、ACK、MSG、READ、TYPING、ERROR。',
          tech: {
            name: 'JSON 文本协议',
            why: '调试友好、前端零依赖；二进制协议性能更好但学习成本高。',
            intro: '统一结构 `{type, data, conversationId?}`；错误用 `ERROR` + code/msg。'
          },
          role: '协议是前后端的合同，改字段必须同步改前端和文档。',
          backend: [
            '`MSG_SEND` 里消息类型字段叫 `msgType`，不要和外层 `type` 重名（Jackson 会覆盖）。',
            '收到未知类型返回 ERROR，不要静默丢弃。',
            '处理异常要回 ERROR 并带 clientMsgId，前端才能把气泡标失败。'
          ],
          frontend: '前端按 `type` 分发事件；未识别类型忽略即可。',
          verify: ['WS 发 MSG_SEND 收到 ACK', '发未知 type 收到 ERROR'],
          pitfall: '字段重名是真实踩过的坑：外层 type=MSG_SEND 被内层 type=1 覆盖。'
        },
        {
          title: '发送链路：先落库，再推送',
          goal: 'WS 发送和 HTTP 发送走同一套 `MessageService.send`，保证两条通道行为一致。',
          result: '无论从 WS 还是 HTTP 发，seq、幂等、敏感词、事件都一样。',
          tech: {
            name: '统一 Service + 通道适配',
            why: '两套发送逻辑必然会分叉，最后只有一条通道是对的。',
            intro: 'Controller 和 WS Handler 都只做参数转换，业务全部交给 MessageService。'
          },
          role: '这是「实时」和「可靠」的交汇点：先保证数据正确，再谈推送快不快。',
          backend: [
            'WS 收到 MSG_SEND → 转成 `SendMessageReq` → 调 `send` → 返回 ACK。',
            'ACK 带 clientMsgId、serverMsgId、seq，前端据此替换临时消息。',
            '推送失败不影响落库；客户端重连后靠 sync 补齐。'
          ],
          frontend: '前端可以用 HTTP 发送、WS 接收；本项目就是这么做的，简单且不容易重复。',
          verify: ['WS 发送后数据库有记录', 'ACK 的 seq 与历史接口一致'],
          pitfall: '不要在 WS 线程里做长事务；发送失败要快速返回 ERROR。'
        },
        {
          title: '心跳、PONG 与重连（真实踩坑）',
          goal: '让连接在 40 秒内不自我断开，断网后能指数退避重连。',
          result: '浏览器 40 秒内只建立 1 次 WS；断网恢复后自动重连并补消息。',
          tech: {
            name: '应用层心跳 + 指数退避',
            why: 'TCP 层感知不到中间代理断连；必须应用层 PING/PONG 才能发现假连接。',
            intro: '客户端 25 秒 PING，10 秒内没 PONG 就重连；服务端 90 秒无活动断开。'
          },
          role: '心跳决定「在线状态」是否可信，也决定坐席会不会被误判离线。',
          backend: [
            '服务端收到 PING 回 PONG；WS 活动同时刷新在线状态和坐席心跳。',
            '空闲超过 90 秒关闭连接；关闭后不要立即释放坐席会话（留宽限）。',
            '重连后客户端应重新拿 ticket、重新 sync。'
          ],
          frontend: '收到 PONG 必须 `clearTimeout`；否则每 35 秒会自杀式重连（本项目修过这个 bug）。',
          verify: ['浏览器 40 秒内 `new WebSocket` 只调用 1 次', '手动断网 5 秒再恢复，能自动重连'],
          pitfall: '只发 PING 不处理 PONG，等于每隔 35 秒主动断一次。'
        }
      ]
    },
    {
      day: 10,
      title: 'Redis：未读、在线、已读回执',
      hours: '约 3.5 小时',
      goal: '用 Redis 把「未读数、在线状态、已读」做成 O(1) 操作。',
      deliver: ['未读准确', '在线可见', '已读同步'],
      sections: [
        {
          title: '未读数：Hash 增量维护',
          goal: '每个用户每个会话的未读数在 Redis 里维护，读列表时不打数据库。',
          result: '会话列表一次 HMGET 就能拿到所有未读数。',
          tech: {
            name: 'Redis Hash `im:unread:{userId}`',
            why: '每次列表都 COUNT 消息表会随消息量变慢；Hash 按会话存计数，读写都是 O(1)。',
            intro: 'field=conversationId，value=未读条数；新消息 HINCRBY，已读 HSET 0。'
          },
          role: '未读红点是 IM 的门面，算错会被用户立刻发现。',
          backend: [
            '消息发送后给除发送者外的成员 `HINCRBY +1`。',
            '已读上报把对应 field 置 0，并更新成员表 `read_seq`。',
            '缓存丢了用 `COUNT(seq > read_seq)` 重算，不能长期相信内存。'
          ],
          frontend: '前端只展示 unread 字段；清零靠调用已读接口，不要本地直接改。',
          verify: ['发 2 条消息，对方未读=2', '对方进入会话后未读=0'],
          pitfall: '群聊里发送者自己也会收到推送，计数时要排除 sender。'
        },
        {
          title: '在线状态：Redis TTL + WebSocket',
          goal: '任意实例都能查到某个用户是否在线。',
          result: 'node-1 上能看到连在 node-2 的用户在线。',
          tech: {
            name: 'Redis key `im:online:{userId}`（TTL 120s）',
            why: '本机 Map 只能看到自己实例的连接，双实例会显示错。',
            intro: 'WS 连接建立写 key，心跳刷新 TTL，断开删除；查询只看 key 是否存在。'
          },
          role: '在线状态影响客服转接列表、会话头像灰绿点、消息是否需要补拉。',
          backend: [
            '连接建立写 key，任何 WS 活动刷新 TTL，关闭时删除。',
            '查询统一走 `PresenceService`，不要再用本机 registry 判断在线。',
            'TTL 要比心跳间隔长，避免网络抖动就掉线。'
          ],
          frontend: '前端只读 `online` 布尔值；不需要自己维持在线表。',
          verify: ['8081 登录的用户，在 8082 的接口里 online=true', '关掉页面 2 分钟后变 false'],
          pitfall: '只写不过期会导致「幽灵在线」，用户关了页面还显示在线。'
        },
        {
          title: '已读回执：read_seq 与 READ_SYNC',
          goal: 'A 读完消息后，B 能实时看到「已读」。',
          result: '单聊里对方已读后，自己消息旁显示已读标记。',
          tech: {
            name: '成员表 read_seq + WS READ_SYNC',
            why: '用消息级回执表会爆炸；按「读到第几条 seq」记录最省。',
            intro: '每个成员存 `read_seq`，已读时更新并广播；对方比较自己的 seq 是否 ≤ 对方 read_seq。'
          },
          role: '它让「已读/未读」有可信依据，也用于未读重算。',
          backend: [
            '已读 seq 必须 `min(seq, maxSeq)`，否则用户传超大值会永久清空未读。',
            '更新成员表后广播 `READ_SYNC`，只发给对方，不用发给所有人。',
            'Redis 未读计数同时清零。'
          ],
          frontend: '前端收到 READ_SYNC 更新 peerReadSeq，用来渲染「已读」。',
          verify: ['A 发消息、B 打开会话，A 收到 READ_SYNC', '传 seq=999999999 不会把未读永久清零'],
          pitfall: '群聊的「已读」通常展示「x 人已读」，不要直接套单聊逻辑。'
        }
      ]
    },
    {
      day: 11,
      title: 'Kafka 与 Outbox：跨实例推送',
      hours: '约 4 小时',
      goal: '让消息在两个后端实例之间广播，并保证「数据库写了，MQ 一定发出去」。',
      deliver: ['双实例互通', 'outbox 补偿', '消费幂等'],
      sections: [
        {
          title: '为什么需要 MQ：三个非用不可的理由',
          goal: '说清楚跨实例推送、副作用扩散、削峰分别解决什么问题。',
          result: '能回答「不用 Kafka 行不行」：单实例行，双实例不行。',
          tech: {
            name: 'Kafka（KRaft 单节点）',
            why: 'WS 连接在本机，消息落在 node-1 时，node-2 的用户收不到；必须有一个广播通道。',
            intro: '生产者按 key 发到 topic，多个消费组各自消费；本项目每个实例一个独立消费组。'
          },
          role: '它是「多实例部署」的地基，也是面试里最能展开的技术点。',
          backend: [
            'topic：`im.message.dispatch`（推送）、`im.message.side-effect`（未读）、`ticket.sla.due`（SLA）。',
            'key 用 conversationId，保证同一会话进入同一分区、局部有序。',
            '消费失败要能重试；`missing-topics-fatal=false` 让首次启动自动建 topic。'
          ],
          frontend: '前端完全不接触 Kafka，只感知「另一台服务器上的用户也收到了」。',
          verify: ['`kafka-topics.bat --list` 能看到 5 个 topic', '双实例各发一条消息，两边都能收到'],
          pitfall: '所有实例共用一个 group，Kafka 会轮询分配，只有一个实例收到——这是必踩的坑。'
        },
        {
          title: 'Outbox：本地消息表保证最终一致',
          goal: '业务事务和「要发的事件」在同一个数据库事务里落库，提交后再投 Kafka。',
          result: 'Kafka 短暂不可用时消息不丢，恢复后自动补发。',
          tech: {
            name: 'Transactional Outbox + 定时补偿',
            why: '先写库再发 MQ，中间宕机会丢事件；先发 MQ 再写库，可能发出不存在的消息。',
            intro: '`outbox_message` 存事件 JSON 和状态；提交后异步发送，失败由定时任务重投。'
          },
          role: '它是「消息不丢」的核心设计，也是分布式事务最常见的落地方式。',
          backend: [
            '`EventPublisher.publish` 在事务内 insert outbox，`afterCommit` 再发 Kafka。',
            '`OutboxScheduler` 每 10 秒扫描 status=0 的记录重投。',
            '消费端用 `consume_record(event_id, consumer)` 唯一键做幂等。'
          ],
          frontend: '前端无感；它只看到消息最终到达。',
          verify: ['停掉 Kafka 发消息，outbox 有 status=0；恢复后变成 1', '重复投递同一事件，未读不会加两次'],
          pitfall: '不要在事务提交前发 Kafka；消费者可能读不到刚插入的数据。'
        },
        {
          title: '独立消费组：每个实例都要收到',
          goal: '配置 `im-dispatch-{instanceId}`，让每条事件被所有实例消费。',
          result: 'node-1 发的消息，node-2 的用户也能收到。',
          tech: {
            name: 'Kafka 消费组 + instanceId 去重',
            why: 'Kafka 同组内是「一条消息只给一个消费者」，共用组就无法广播。',
            intro: '每个实例用不同 groupId；事件里带 `instanceId`，本实例已直推的消息跳过。'
          },
          role: '它决定「横向扩容」是否真的成立。',
          backend: [
            '`@KafkaListener(groupId = "im-dispatch-${im.instance-id}")`。',
            '消费到事件后按 memberIds 找本机 session 推送，找不到就忽略。',
            '本机直推 + Kafka 消费两条路，必须靠 instanceId 去重。'
          ],
          frontend: '前端可能收到重复推送，要按 message.id 去重（本项目已做）。',
          verify: ['`kafka-consumer-groups.bat --describe` 能看到两个 dispatch 组', 'cluster-check 脚本 300ms 内收到'],
          pitfall: '把 groupId 写成固定值，双实例只有一个能收到，现象是「一半用户收不到消息」。'
        }
      ]
    },
    {
      day: 12,
      title: '消息完整性：sync、撤回、历史分页',
      hours: '约 3.5 小时',
      goal: '断线期间漏掉的消息能补齐，撤回能同步，历史能往上翻。',
      deliver: ['重连补消息', '撤回同步', '上拉历史'],
      sections: [
        {
          title: '断线补偿：lastSeq + /messages/sync',
          goal: '客户端记录每个会话最后一条 seq，重连后只拉增量。',
          result: '断网 3 分钟再恢复，消息不重不漏。',
          tech: {
            name: 'seq 增量拉取',
            why: '全量拉历史浪费流量；按 seq 拉增量最简单可靠。',
            intro: '`GET /api/messages/sync?items=convId:lastSeq,...`，返回每个会话 seq 更大的消息。'
          },
          role: '它是「消息不丢」的客户端侧闭环。',
          backend: [
            'sync 每次最多返回 200 条，防止一次拉爆。',
            '必须是会话成员才能拉；非成员返回 403。',
            '返回结构按 conversationId 分组，前端逐会话合并。'
          ],
          frontend: '重连收到 CONNECTED 后调用 sync，按 id/seq 去重后插入列表。',
          verify: ['断开 WS 后发 2 条消息，重连能补齐', '重复调用 sync 不会插入重复气泡'],
          pitfall: 'lastSeq 要持久化在内存/本地，刷新页面就丢会导致重复拉取。'
        },
        {
          title: '撤回：2 分钟窗口与内容清空',
          goal: '发送者 2 分钟内可撤回，双方实时看到「已撤回」。',
          result: '撤回后数据库 content/extra 为空，历史与推送一致。',
          tech: {
            name: '状态位 + 时间窗 + 广播',
            why: '物理删除会破坏 seq 连续性；软删除 + 清空内容更安全。',
            intro: 'status=2 表示撤回；超过 2 分钟返回 403；撤回事件广播给会话成员。'
          },
          role: '它是 IM 的常规能力，也是「权限校验」的练习：只能撤回自己的消息。',
          backend: [
            '校验发送者、会话成员、时间窗、是否已撤回。',
            '用 `LambdaUpdateWrapper.set(extra, null)` 真正清空附件，`updateById` 会忽略 null。',
            '广播 `RECALL`，前端把气泡替换成「已撤回」。'
          ],
          frontend: '只对自己 2 分钟内的消息显示撤回按钮；收到 RECALL 后更新本地状态。',
          verify: ['2 分钟内撤回成功，历史 content 为空', '超时撤回返回 403', '撤回别人消息返回 403'],
          pitfall: '只改 status 不清 content，历史接口仍会把原文返回。'
        },
        {
          title: '历史分页：游标比 offset 稳',
          goal: '实现「上拉加载更早消息」，用 beforeSeq 而不是 page。',
          result: '消息很多时也能快速翻页，不会因为新消息插入导致重复/漏条。',
          tech: {
            name: '游标分页（seek method）',
            why: 'offset 分页在新消息插入后会错位；seq 游标天然稳定。',
            intro: '`WHERE seq < beforeSeq ORDER BY seq DESC LIMIT 40`，返回前翻正序。'
          },
          role: '它决定长会话的体验，也是面试常问的「深分页」答案。',
          backend: [
            'size 夹在 1..100；beforeSeq 为空取最新一页。',
            '返回 `hasMore`（取满一页即认为可能还有）。',
            '索引 `(conversation_id, seq)` 必须存在。'
          ],
          frontend: '顶部「加载更早」按钮传当前第一条的 seq；加载后保持滚动位置。',
          verify: ['连续加载 3 页，seq 不重复', '新增消息后继续上拉不重复'],
          pitfall: '用 offset 分页时，一边收新消息一边翻页会看到重复消息。'
        }
      ]
    },
    {
      day: 13,
      title: '敏感词 DFA：内容安全',
      hours: '约 3 小时',
      goal: '实现敏感词拦截/替换/标记三种动作，并支持管理端热更新。',
      deliver: ['DFA 词库', '三种动作', '热 reload'],
      sections: [
        {
          title: 'DFA 前缀树：为什么不用 contains',
          goal: '理解 DFA 如何用一次扫描匹配多个敏感词。',
          result: '1000 个词也能 O(n) 扫描完一条消息。',
          tech: {
            name: 'DFA（Deterministic Finite Automaton）+ Trie',
            why: '每个词都 `contains` 是 O(词数×长度)；DFA 把所有词建成树，一次遍历。',
            intro: '每个字符一个节点，词尾标记 action；匹配到词尾就按动作处理。'
          },
          role: '它是内容安全的基础设施，也让你理解「用数据结构换性能」。',
          backend: [
            '启动时从 `sensitive_word` 表加载，构建 `volatile Node root`。',
            '管理端增删改后调用 `reload()` 重建整棵树。',
            '匹配时记录命中词与动作：1 拦截、2 替换 `***`、3 仅标记。'
          ],
          frontend: '前端不需要做敏感词校验，后端会返回 422 或替换后的文本。',
          verify: ['发「代开发票」被拦截（422）', '发「赌博」变成「**」', '管理端加词后立即生效'],
          pitfall: '每次请求都查库建树会拖垮性能；必须缓存 + 变更时重建。'
        },
        {
          title: '三种动作与业务取舍',
          goal: '决定什么词拦截、什么词替换、什么词只记录。',
          result: '拦截类直接拒绝发送；替换类正常落库但内容被掩码；标记类保留原文供审计。',
          tech: {
            name: '策略字段 action',
            why: '一刀切拦截会误伤正常对话；分级处理更贴近真实业务。',
            intro: 'action 存在词表里，DFA 节点记录动作，发送时按命中最高优先级处理。'
          },
          role: '它体现「技术服务于业务规则」，面试可以讲取舍。',
          backend: [
            '拦截：抛 `SENSITIVE_BLOCKED`，前端显示发送失败。',
            '替换：把命中区间替换成 `*`，继续走后续落库。',
            '标记：内容不变，但可以记日志/打标签供运营审核。'
          ],
          frontend: '拦截时把气泡标「发送失败」；替换时正常显示掩码后的文本。',
          verify: ['三种词分别验证结果', '被拦截的消息不落库'],
          pitfall: '替换后长度变化会影响下标，替换要从后往前或一次性构建新字符串。'
        },
        {
          title: '热更新：管理端改词不重启',
          goal: '管理端新增敏感词后，发送接口立刻生效。',
          result: '不用重启服务，DFA 立即使用新词库。',
          tech: {
            name: 'volatile 整树替换',
            why: '读写锁会影响发送性能；整棵树替换是原子引用赋值，读线程无锁。',
            intro: '构建新树 → 赋值给 volatile 字段 → 旧树等待 GC。'
          },
          role: '它是「配置热更新」的典型案例。',
          backend: [
            '`reload()` 里新建 root，最后一步才赋值。',
            '管理端接口加 ADMIN 权限，普通用户不能改词库。',
            '多实例时每个实例各自 reload，或通过广播通知。'
          ],
          frontend: '管理页保存后提示「已生效」，不需要刷新页面。',
          verify: ['加词后立即拦截', '删词后立即放行'],
          pitfall: '在旧树上直接改会有并发读写问题，必须整树替换。'
        }
      ]
    },
    {
      day: 14,
      title: '第二周收口：双实例、断网演练、复盘',
      hours: '约 3 小时',
      goal: '用两个实例验证跨节点推送，模拟断网，整理本周面试题。',
      deliver: ['双实例通过', '断网演练', '10 个问题'],
      sections: [
        {
          title: '双实例联调：8081 + 8082',
          goal: '同时启动两个实例，验证 A 在 8081、B 在 8082 时消息互通。',
          result: '`cluster-check` 脚本 300ms 内收到跨实例消息。',
          tech: {
            name: '水平扩展 + Kafka 广播',
            why: '单实例无法证明架构可扩展；双实例能暴露「本机 Map」「消费组」等问题。',
            intro: '两个 jar 用不同 `server.port` 和 `im.instance-id`，共享 MySQL/Redis/Kafka。'
          },
          role: '这是项目最值钱的技术点：多实例下消息不丢。',
          backend: [
            '启动命令：`--server.port=8082 --im.instance-id=node-2`。',
            '确认两个 dispatch 消费组都存在。',
            'WS 连 8082、HTTP 打 8081，验证跨实例。'
          ],
          frontend: '前端默认只连 8081；验证跨实例用脚本或第二个浏览器直连 8082。',
          verify: ['`node scripts/cluster-check.mjs` 输出延迟', '两个实例健康检查 instance 不同'],
          pitfall: '两个实例共用同一个本地 uploads 目录时没问题，但部署到不同机器要换成对象存储。'
        },
        {
          title: '断网/重启演练',
          goal: '模拟 WS 断开、Redis 重启、Kafka 停机，观察系统行为。',
          result: '知道每种故障的现象、恢复方式和数据是否会丢。',
          tech: {
            name: '故障注入',
            why: '只会跑通不算懂；知道坏了会怎样、怎么恢复，才是工程能力。',
            intro: '手动停服务、断网、清 Redis key，观察日志和前端表现。'
          },
          role: '面试官很爱问「Redis 挂了怎么办」「消息会不会丢」。',
          backend: [
            '停 Kafka：消息仍落库，outbox 堆积，恢复后补发。',
            '停 Redis：seq 不可用，发送应快速失败而不是卡死。',
            '停 WS：前端重连 + sync 补消息。'
          ],
          frontend: '断网时前端显示重连状态；恢复后自动补消息。',
          verify: ['记录三种故障的现象与恢复步骤', '恢复后数据一致'],
          pitfall: '不要在演练时删生产库；用测试库或先备份。'
        },
        {
          title: '复盘：本周 10 个高频问题',
          goal: '把「为什么这么设计」写成 10 个问答。',
          result: '能不看资料回答：为什么双 token、为什么 seq、为什么独立消费组、为什么 outbox。',
          tech: {
            name: '费曼学习法',
            why: '能讲出来才算真懂；写问答能暴露「以为懂」的地方。',
            intro: '每个问题用 3 句话回答：问题是什么、方案是什么、代价是什么。'
          },
          role: '这些问答就是你第 4 周面试章的素材。',
          backend: [
            '问题清单：WS 鉴权、心跳、消息不丢、消息不重、顺序、跨实例、未读、已读、撤回、敏感词。',
            '每个答案都要落到本项目的类名/Redis key/topic。',
            '答不上来的标红，第三周补。'
          ],
          frontend: '不需要准备前端八股；知道前端如何调用即可。',
          verify: ['10 个问题都能 3 句话回答', '每个答案有代码位置'],
          pitfall: '背结论没用；要能说出「如果不这样做会怎样」。'
        }
      ]
    }
  ]
});