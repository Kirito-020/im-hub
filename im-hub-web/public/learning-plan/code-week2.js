window.CODES = window.CODES || {};
Object.assign(window.CODES, {
  'w2d8s1': {
    file: 'infra/config/WebSocketConfig.java',
    lang: 'java',
    code: `@Configuration
@EnableWebSocket
public class WebSocketConfig implements WebSocketConfigurer {

    private final ImWebSocketHandler handler;
    private final WsHandshakeInterceptor handshakeInterceptor;

    @Override
    public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) {
        registry.addHandler(handler, "/ws")
                .addInterceptors(handshakeInterceptor)
                .setAllowedOriginPatterns("*");
    }
}`
  },
  'w2d8s2': {
    file: 'modules/chat/controller/WsTicketController.java',
    lang: 'java',
    code: `@Operation(summary = "换取一次性 WebSocket 票据")
@PostMapping("/ws/ticket")
public R<Map<String, String>> ticket() {
    UserContext.Principal principal = UserContext.require();
    String ticket = UUID.randomUUID().toString().replace("-", "");
    // value 里带角色，握手后据此判断是不是坐席
    redis.opsForValue().set("ws:ticket:" + ticket,
            principal.userId() + "|" + principal.role(),
            Duration.ofSeconds(30));
    return R.ok(Map.of("ticket", ticket, "expiresIn", "30"));
}`
  },
  'w2d8s3': {
    file: 'infra/ws/WsSessionRegistry.java',
    lang: 'java',
    code: `private final Map<Long, Set<WebSocketSession>> sessions = new ConcurrentHashMap<>();

public void register(Long userId, WebSocketSession session) {
    sessions.computeIfAbsent(userId, key -> ConcurrentHashMap.newKeySet()).add(session);
}

public void unregister(Long userId, WebSocketSession session) {
    Set<WebSocketSession> set = sessions.get(userId);
    if (set == null) return;
    set.remove(session);
    if (set.isEmpty()) sessions.remove(userId);
}

public void sendToUser(Long userId, String json) {
    Set<WebSocketSession> set = sessions.get(userId);
    if (set == null) return;
    for (WebSocketSession session : set) {
        if (!session.isOpen()) continue;
        try {
            synchronized (session) {
                session.sendMessage(new TextMessage(json));
            }
        } catch (Exception ignored) {
        }
    }
}`
  },
  'w2d9s1': {
    file: 'WS 协议（前后端共同约定）',
    lang: 'json',
    code: `// 客户端 -> 服务端
{ "type": "PING" }
{ "type": "MSG_SEND", "conversationId": 1, "clientMsgId": "uuid",
  "msgType": 1, "content": "你好", "extra": {} }
{ "type": "READ", "conversationId": 1, "seq": 12 }

// 服务端 -> 客户端
{ "type": "CONNECTED", "data": { "userId": 1 } }
{ "type": "ACK", "data": { "clientMsgId": "uuid", "serverMsgId": 99, "seq": 12, "createdAt": "..." } }
{ "type": "MSG", "data": { "id": 99, "conversationId": 1, "seq": 12, "type": 1, "content": "你好" } }
{ "type": "READ_SYNC", "data": { "conversationId": 1, "userId": 2, "readSeq": 12 } }
{ "type": "ERROR", "data": { "clientMsgId": "uuid", "code": 40001, "msg": "..." } }`
  },
  'w2d9s2': {
    file: 'infra/ws/ImWebSocketHandler.java',
    lang: 'java',
    code: `switch (type) {
    case "PING" -> send(session, Map.of("type", "PONG", "ts", System.currentTimeMillis()));
    case "MSG_SEND" -> {
        SendMessageReq req = new SendMessageReq(
                node.path("conversationId").asLong(),
                node.path("clientMsgId").asText(),
                node.path("msgType").asInt(1),   // 注意：不是外层 type
                node.path("content").asText(""),
                objectMapper.convertValue(node.path("extra"), Map.class));
        MessageVO vo = messageService.send(req.conversationId(), userId, req);
        send(session, Map.of("type", "ACK", "data", vo));
    }
    case "READ" -> messageService.markRead(node.path("conversationId").asLong(), userId, node.path("seq").asLong());
    case "TYPING" -> messageService.pushTyping(node.path("conversationId").asLong(), userId);
    default -> send(session, Map.of("type", "ERROR",
            "data", Map.of("code", 40001, "msg", "未知的消息类型: " + type)));
}`
  },
  'w2d9s3': {
    file: 'im-hub-web/src/ws/socket.ts',
    lang: 'typescript',
    code: `ws.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.type === 'PONG' && this.pongTimer) {
    // 关键：收到 PONG 必须清掉“10 秒没响应就重连”的定时器
    window.clearTimeout(this.pongTimer);
    this.pongTimer = undefined;
  }
  this.dispatch(message);
};

// 每 25 秒发一次 PING，10 秒内没 PONG 就认为连接假死
this.heartbeat = window.setInterval(() => {
  this.send({ type: 'PING', ts: Date.now() });
  this.pongTimer = window.setTimeout(() => this.ws?.close(), 10000);
}, 25000);`
  },
  'w2d10s1': {
    file: 'modules/chat/service/UnreadService.java',
    lang: 'java',
    code: `private String key(Long userId) {
    return "im:unread:" + userId;
}

public void increase(Long userId, Long conversationId) {
    // 新消息到达：只对“除发送者外”的成员 +1
    redis.opsForHash().increment(key(userId), String.valueOf(conversationId), 1);
}

public void clear(Long userId, Long conversationId) {
    redis.opsForHash().put(key(userId), String.valueOf(conversationId), "0");
}

public Map<Object, Object> all(Long userId) {
    // 会话列表一次 HMGET 拿全部未读，避免 N 次 COUNT
    return redis.opsForHash().entries(key(userId));
}`
  },
  'w2d10s2': {
    file: 'infra/ws/PresenceService.java',
    lang: 'java',
    code: `private static final String PREFIX = "im:online:";
private static final Duration TTL = Duration.ofSeconds(120);

public void online(Long userId) {
    redis.opsForValue().set(PREFIX + userId, "1", TTL);
}

public void refresh(Long userId) {
    if (Boolean.TRUE.equals(redis.hasKey(PREFIX + userId))) {
        redis.opsForValue().set(PREFIX + userId, "1", TTL);
    }
}

public boolean isOnline(Long userId) {
    // 任意实例都能查，不依赖本机 WebSocketSession
    return userId != null && Boolean.TRUE.equals(redis.hasKey(PREFIX + userId));
}`
  },
  'w2d10s3': {
    file: 'modules/chat/service/MessageService.java',
    lang: 'java',
    code: `public void markRead(Long conversationId, Long userId, Long seq) {
    conversationService.requireMember(conversationId, userId);
    long maxSeq = messageMapper.selectMaxSeq(conversationId);
    // 防止传 999999999 把 read_seq 永久顶到未来
    long target = seq == null ? maxSeq : Math.max(0, Math.min(seq, maxSeq));

    memberMapper.update(null, Wrappers.<ImConversationMember>lambdaUpdate()
            .eq(ImConversationMember::getConversationId, conversationId)
            .eq(ImConversationMember::getUserId, userId)
            .set(ImConversationMember::getReadSeq, target));

    unreadService.clear(userId, conversationId);
    // 通知对方“我已读”
    conversationService.memberIds(conversationId).stream()
            .filter(id -> !id.equals(userId))
            .forEach(id -> wsSessionRegistry.sendToUser(id,
                    Map.of("type", "READ_SYNC",
                           "data", Map.of("conversationId", conversationId, "readSeq", target))));
}`
  },
  'w2d11s1': {
    file: 'infra/config/KafkaConfig.java',
    lang: 'java',
    code: `public static final String TOPIC_MESSAGE = "im.message.dispatch";
public static final String TOPIC_SIDE_EFFECT = "im.message.side-effect";
public static final String TOPIC_TICKET_SLA = "ticket.sla.due";

@Bean
public NewTopic messageTopic() {
    return TopicBuilder.name(TOPIC_MESSAGE).partitions(3).replicas(1).build();
}

@Bean
public NewTopic sideEffectTopic() {
    return TopicBuilder.name(TOPIC_SIDE_EFFECT).partitions(3).replicas(1).build();
}`
  },
  'w2d11s2': {
    file: 'infra/mq/EventPublisher.java',
    lang: 'java',
    code: `@Transactional
public void publish(String topic, String key, String type, Object payload) {
    EventEnvelope envelope = new EventEnvelope(
            UUID.randomUUID().toString(), type, instanceId, payload, LocalDateTime.now());

    // 关键：事件先落 outbox，和业务数据在同一个事务里
    OutboxMessage outbox = new OutboxMessage();
    outbox.setEventId(envelope.eventId());
    outbox.setTopic(topic);
    outbox.setEventKey(key);
    outbox.setPayload(objectMapper.writeValueAsString(envelope));
    outbox.setStatus(0);
    outboxMapper.insert(outbox);

    // 事务提交后再真正投 Kafka，避免消费者读不到刚写的数据
    TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
        @Override
        public void afterCommit() {
            sendNow(outbox, outbox.getPayload());
        }
    });
}`
  },
  'w2d11s3': {
    file: 'infra/mq/consumer/ImDispatchConsumer.java',
    lang: 'java',
    code: `@KafkaListener(
        topics = KafkaConfig.TOPIC_MESSAGE,
        // 每个实例一个消费组：同一条消息所有实例都能收到
        groupId = "im-dispatch-" + "\${im.instance-id}")
public void onMessage(String payload, Acknowledgment ack) {
    EventEnvelope envelope = objectMapper.readValue(payload, EventEnvelope.class);
    DispatchPayload data = objectMapper.convertValue(envelope.payload(), DispatchPayload.class);

    // 本实例已经直推过，跳过，避免重复
    if (!instanceId.equals(envelope.instanceId())) {
        for (Long userId : data.memberIds()) {
            if (!userId.equals(data.senderId())) {
                wsSessionRegistry.sendToUser(userId,
                        objectMapper.writeValueAsString(Map.of("type", "MSG", "data", data.message())));
            }
        }
    }
    ack.acknowledge();
}`
  },
  'w2d12s1': {
    file: 'modules/chat/service/MessageService.java',
    lang: 'java',
    code: `public Map<Long, List<MessageVO>> sync(Long userId, String items) {
    Map<Long, List<MessageVO>> result = new LinkedHashMap<>();
    for (String item : items.split(",")) {
        String[] pair = item.split(":");
        Long conversationId = Long.valueOf(pair[0]);
        long afterSeq = Long.parseLong(pair[1]);
        conversationService.requireMember(conversationId, userId);

        List<ImMessage> rows = messageMapper.selectList(Wrappers.<ImMessage>lambdaQuery()
                .eq(ImMessage::getConversationId, conversationId)
                .gt(ImMessage::getSeq, afterSeq)
                .orderByAsc(ImMessage::getSeq)
                .last("LIMIT 200"));
        result.put(conversationId,
                rows.stream().map(m -> conversationService.toMessageVo(m, usersOf(rows))).toList());
    }
    return result;
}`
  },
  'w2d12s2': {
    file: 'modules/chat/service/MessageService.java',
    lang: 'java',
    code: `public MessageVO recall(Long messageId, Long userId) {
    ImMessage message = messageMapper.selectById(messageId);
    if (message == null) throw BizException.of(ErrorCode.NOT_FOUND, "消息不存在");
    if (!Objects.equals(message.getSenderId(), userId)) {
        throw BizException.of(ErrorCode.FORBIDDEN, "只能撤回自己的消息");
    }
    if (message.getStatus() == 2) return conversationService.toMessageVo(message, Map.of());
    if (Duration.between(message.getCreatedAt(), LocalDateTime.now()).toMinutes() >= 2) {
        throw BizException.of(ErrorCode.FORBIDDEN, "超过 2 分钟不能撤回");
    }

    // updateById 会忽略 null；必须用 UpdateWrapper 才能真正清空附件
    messageMapper.update(null, Wrappers.<ImMessage>lambdaUpdate()
            .eq(ImMessage::getId, messageId)
            .set(ImMessage::getStatus, 2)
            .set(ImMessage::getContent, "")
            .set(ImMessage::getExtra, null));

    conversationService.broadcast(message.getConversationId(), Map.of(
            "type", "RECALL", "data", Map.of("messageId", messageId)));
    return conversationService.toMessageVo(messageMapper.selectById(messageId), Map.of());
}`
  },
  'w2d12s3': {
    file: 'modules/chat/service/MessageService.java',
    lang: 'java',
    code: `public List<MessageVO> history(Long conversationId, Long userId, Long beforeSeq, int size) {
    conversationService.requireMember(conversationId, userId);
    int limit = Math.min(Math.max(size, 1), 100);

    var wrapper = Wrappers.<ImMessage>lambdaQuery()
            .eq(ImMessage::getConversationId, conversationId)
            .orderByDesc(ImMessage::getSeq)
            .last("LIMIT " + limit);
    if (beforeSeq != null && beforeSeq > 0) {
        wrapper.lt(ImMessage::getSeq, beforeSeq); // 游标，不用 offset
    }

    List<ImMessage> rows = new ArrayList<>(messageMapper.selectList(wrapper));
    rows.sort(Comparator.comparingLong(ImMessage::getSeq)); // 翻成正序给前端
    Map<Long, ImUser> users = usersOf(rows);
    return rows.stream().map(m -> conversationService.toMessageVo(m, users)).toList();
}`
  },
  'w2d13s1': {
    file: 'modules/admin/service/SensitiveWordService.java',
    lang: 'java',
    code: `private static class Node {
    Map<Character, Node> children = new HashMap<>();
    int action;      // 0 未命中；1 拦截；2 替换；3 标记
    String word;
}

private volatile Node root = new Node();

private void build(List<SensitiveWord> words) {
    Node newRoot = new Node();
    for (SensitiveWord word : words) {
        Node node = newRoot;
        for (char c : word.getWord().toCharArray()) {
            node = node.children.computeIfAbsent(c, key -> new Node());
        }
        node.action = word.getAction();
        node.word = word.getWord();
    }
    // 整树替换，读线程无锁
    this.root = newRoot;
}`
  },
  'w2d13s2': {
    file: 'modules/admin/service/SensitiveWordService.java',
    lang: 'java',
    code: `public FilterResult filter(String text) {
    if (text == null || text.isEmpty()) return new FilterResult(false, text, List.of());
    Node node = root;
    int action = 0;
    List<String> hits = new ArrayList<>();

    for (int i = 0; i < text.length(); i++) {
        char c = text.charAt(i);
        node = node.children.get(c);
        if (node == null) continue;
        if (node.action > 0) {
            action = Math.max(action, node.action);
            hits.add(node.word);
        }
    }

    if (action == 1) return new FilterResult(true, text, hits);       // 拦截
    if (action == 2) {                                                // 替换 ***
        StringBuilder sb = new StringBuilder(text);
        for (String hit : hits) {
            int idx = sb.indexOf(hit);
            while (idx >= 0) {
                sb.replace(idx, idx + hit.length(), "*".repeat(hit.length()));
                idx = sb.indexOf(hit, idx + hit.length());
            }
        }
        return new FilterResult(false, sb.toString(), hits);
    }
    return new FilterResult(false, text, hits);                       // 仅标记
}`
  },
  'w2d13s3': {
    file: 'modules/admin/service/SensitiveWordService.java',
    lang: 'java',
    code: `public void reload() {
    List<SensitiveWord> words = wordMapper.selectList(
            Wrappers.<SensitiveWord>lambdaQuery().eq(SensitiveWord::getStatus, 1));
    build(words);   // 内部新建整棵树再赋值给 volatile root
    log.info("sensitive words reloaded: {}", words.size());
}

// 管理端保存后调用，不重启服务即可生效
@PostMapping("/sensitive-words/reload")
public R<Void> reload() {
    sensitiveWordService.reload();
    return R.ok(null);
}`
  },
  'w2d14s1': {
    file: '启动双实例并验证跨节点',
    lang: 'bash',
    code: `java -jar target/im-hub-server.jar --server.port=8081
java -jar target/im-hub-server.jar --server.port=8082 --im.instance-id=node-2

# 两个实例都能看到，且 instance 不同
curl -s http://127.0.0.1:8081/api/health
curl -s http://127.0.0.1:8082/api/health

# WS 连 8082，HTTP 打 8081，验证消息跨实例
node scripts/cluster-check.mjs`
  },
  'w2d14s2': {
    file: '故障演练命令（本地）',
    lang: 'bash',
    code: `# 1) 停 Kafka：发消息应仍落库，outbox 状态为 0
#    恢复 Kafka 后 10 秒内 outbox 变为 1
redis-cli hgetall im:unread:2

# 2) 清掉 seq：下一条消息会重新用 MAX(seq) 初始化
redis-cli del im:seq:1

# 3) 模拟 WS 断开：浏览器 DevTools -> Network -> Offline 5 秒
#    恢复后应自动重连并调用 /api/messages/sync

# 4) 查消费组堆积
kafka-consumer-groups.bat --bootstrap-server 127.0.0.1:9092 --describe --group im-dispatch-node-1`
  },
  'w2d14s3': {
    file: '第二周复盘问答（示例答案）',
    lang: 'text',
    code: `Q: 为什么 WebSocket 用 ticket 而不是直接带 JWT？
A: WS 握手不能带自定义 Header，只能放 URL；URL 会进日志/Referer。
   用 30 秒一次性 ticket，泄露也只能用一次，且不包含用户信息。

Q: 为什么每个实例要用独立 Kafka 消费组？
A: 同组内 Kafka 是“一条消息只给一个消费者”；独立组才能广播到所有实例，
   本机已直推的消息再用 envelope.instanceId 跳过。

Q: 消息会不会丢？
A: 落库成功才返回 ACK；推送失败由 outbox 重投 + 客户端重连 sync 补齐。`
  }
});