window.CODES = window.CODES || {};
Object.assign(window.CODES, {
  'w4d22s1': {
    file: 'modules/agent/service/CsSessionService.java',
    lang: 'java',
    code: `private void requireOwnership(CsSession session, Long operatorId) {
    if (Objects.equals(session.getAgentId(), operatorId)) return;
    ImUser operator = userMapper.selectById(operatorId);
    String role = operator == null ? "USER" : operator.getRole();
    // 主管/管理员可以代为操作，普通坐席只能操作自己的会话
    if (!"SUPERVISOR".equals(role) && !"ADMIN".equals(role)) {
        throw BizException.of(ErrorCode.FORBIDDEN, "只能操作自己接入的会话");
    }
}

// 工单侧：创建人/处理人/客服角色
private void requireParticipant(Ticket ticket, Long userId, String role) {
    boolean agent = "AGENT".equals(role) || "SUPERVISOR".equals(role) || "ADMIN".equals(role);
    if (agent) return;
    if (!Objects.equals(ticket.getCreatorId(), userId)
            && !Objects.equals(ticket.getAssigneeId(), userId)) {
        throw BizException.of(ErrorCode.FORBIDDEN, "无权操作该工单");
    }
}`
  },
  'w4d22s2': {
    file: 'modules/chat/service/MessageService.java',
    lang: 'java',
    code: `if (type != 1) {
    String url = String.valueOf(extra.getOrDefault("url", ""));
    // 白名单：只允许本地上传目录的相对路径
    if (!url.matches("^/uploads/[A-Za-z0-9/_.\\\\-]+$")) {
        throw BizException.of(ErrorCode.PARAM_INVALID, "附件地址不合法");
    }
}`
  },
  'w4d22s3': {
    file: 'application.yml + GlobalExceptionHandler.java',
    lang: 'yaml',
    code: `spring:
  servlet:
    multipart:
      max-file-size: 10MB
      max-request-size: 12MB

# 超过上限时 Spring 会抛 MaxUploadSizeExceededException
# 不映射就是 500，映射后返回 413：
@ExceptionHandler(MaxUploadSizeExceededException.class)
public ResponseEntity<R<Void>> onUploadTooLarge(MaxUploadSizeExceededException e) {
    return ResponseEntity.status(HttpStatus.PAYLOAD_TOO_LARGE)
            .body(R.fail(ErrorCode.PARAM_INVALID.code(), "文件不能超过 10MB"));
}`
  },
  'w4d23s1': {
    file: 'infra/mq/consumer/SideEffectConsumer.java',
    lang: 'java',
    code: `@KafkaListener(topics = KafkaConfig.TOPIC_SIDE_EFFECT, groupId = "im-side-effect")
@Transactional
public void onEvent(String payload, Acknowledgment ack) {
    EventEnvelope envelope = objectMapper.readValue(payload, EventEnvelope.class);

    // 消费幂等：同一 eventId + consumer 只处理一次
    try {
        consumeRecordMapper.insert(new ConsumeRecord(envelope.eventId(), "side-effect"));
    } catch (DuplicateKeyException e) {
        ack.acknowledge();
        return;
    }

    // 未读 +1、通知等副作用
    unreadService.increase(...);
    ack.acknowledge();
}`
  },
  'w4d23s2': {
    file: 'infra/mq/OutboxScheduler.java',
    lang: 'java',
    code: `@Scheduled(fixedDelay = 10_000, initialDelay = 15_000)
public void resend() {
    // status=0 表示待发送；Kafka 恢复后这里会补发
    List<OutboxMessage> pending = outboxMapper.selectPending(100);
    for (OutboxMessage message : pending) {
        eventPublisher.sendNow(message, message.getPayload());
    }
}

@Scheduled(fixedDelay = 86_400_000, initialDelay = 60_000)
public void cleanup() {
    jdbcTemplate.update("DELETE FROM outbox_message WHERE status = 1 AND created_at < DATE_SUB(NOW(), INTERVAL 2 DAY)");
    jdbcTemplate.update("DELETE FROM consume_record WHERE created_at < DATE_SUB(NOW(), INTERVAL 7 DAY)");
}`
  },
  'w4d23s3': {
    file: 'infra/interceptor/TraceIdInterceptor.java',
    lang: 'java',
    code: `public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) {
    String traceId = request.getHeader("X-Trace-Id");
    if (traceId == null || traceId.isBlank()) {
        traceId = UUID.randomUUID().toString().replace("-", "").substring(0, 16);
    }
    MDC.put("traceId", traceId);
    TraceId.set(traceId);
    response.setHeader("X-Trace-Id", traceId);
    return true;
}

public void afterCompletion(...) {
    MDC.remove("traceId");
    TraceId.clear();
}`
  },
  'w4d24s1': {
    file: 'scripts/start-all.ps1（核心两行）',
    lang: 'powershell',
    code: `# 同一个 jar 起两个实例：端口 + instanceId 不同
Start-Process java -ArgumentList "-jar","target\\im-hub-server.jar","--server.port=8081"
Start-Process java -ArgumentList "-jar","target\\im-hub-server.jar","--server.port=8082","--im.instance-id=node-2"

# 健康检查：两个实例都应返回自己的 instance
Invoke-RestMethod http://127.0.0.1:8081/api/health
Invoke-RestMethod http://127.0.0.1:8082/api/health`
  },
  'w4d24s2': {
    file: 'im-hub-server/src/main/resources/application.yml',
    lang: 'yaml',
    code: `spring:
  datasource:
    username: \${DB_USER:root}
    password: \${DB_PASSWORD:6666}   # 生产必须用环境变量覆盖

im:
  instance-id: \${IM_INSTANCE_ID:node-1}
  jwt:
    # 生产必须覆盖：默认值只能用于本地
    secret: \${JWT_SECRET:im-hub-dev-secret-please-change-me-32bytes-minimum}
  seed:
    enabled: false   # 生产关闭演示数据`
  },
  'w4d24s3': {
    file: 'deploy/nginx.conf（示例，未启用）',
    lang: 'nginx',
    code: `upstream imhub_backend {
    server 127.0.0.1:8081;
    server 127.0.0.1:8082;
}

server {
    listen 80;
    root /var/www/im-hub-web/dist;

    location / { try_files $uri $uri/ /index.html; }
    location /api/ { proxy_pass http://imhub_backend; }

    location /ws {
        proxy_pass http://imhub_backend;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 3600s;   # 必须大于心跳间隔
    }
}`
  },
  'w4d25s1': {
    file: 'im-hub-web/src/api/request.ts',
    lang: 'typescript',
    code: `http.interceptors.response.use(
  (response) => response,
  async (error) => {
    const status = error.response?.status;
    const url = error.config?.url || '';
    const isAuthCall = /\\/auth\\/(login|register|refresh)/.test(url);

    if (status === 401 && !isAuthCall && !error.config.__retried) {
      error.config.__retried = true;
      // 单飞：并发 401 只刷新一次
      if (!refreshing) refreshing = refreshSession().finally(() => { refreshing = null; });
      if (await refreshing) {
        error.config.headers.Authorization = \`Bearer \${localStorage.getItem('imhub.token')}\`;
        return http.request(error.config);   // 重放原请求
      }
    }
    if (status === 401) window.dispatchEvent(new CustomEvent('imhub:auth-expired'));
    return Promise.reject(error);
  }
);`
  },
  'w4d25s2': {
    file: 'im-hub-web/src/ws/socket.ts',
    lang: 'typescript',
    code: `// 前端只按 type 分发，不关心业务细节
private dispatch(message: any) {
  const handlers = this.handlers.get(message.type);
  if (!handlers) return;            // 未知类型忽略
  handlers.forEach((handler) => handler(message.data, message));
}

// 页面注册事件
socket.on('MSG', (data) => upsertIncoming(data));
socket.on('ACK', (data) => replaceOptimistic(data.clientMsgId, data));
socket.on('READ_SYNC', (data) => { if (data.userId !== me.id) peerReadSeq.value = data.readSeq; });
socket.on('CS_QUEUED', () => refreshConversations());
socket.on('CS_ACCEPTED', (data) => { agentName.value = data.agentNickname; });`
  },
  'w4d25s3': {
    file: 'im-hub-web/src/api/index.ts',
    lang: 'typescript',
    code: `export const chatApi = {
  conversations: () => request<Conversation[]>({ url: '/conversations', method: 'get' }),
  history: (id: number, beforeSeq?: number, size = 40) =>
    request<Message[]>({ url: '/messages', method: 'get', params: { conversationId: id, beforeSeq, size } }),
  send: (body: SendMessageReq) => request<Message>({ url: '/messages', method: 'post', data: body }),
  read: (id: number, seq?: number) =>
    request<void>({ url: \`/conversations/\${id}/read\`, method: 'post', params: { seq } }),
  upload: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<Uploaded>({ url: '/upload', method: 'post', data: form });
  },
};`
  },
  'w4d26s1': {
    file: 'README.md（启动段落）',
    lang: 'bash',
    code: `# 1) 建库
mysql -uroot -p < db/init.sql

# 2) 启动 Redis / Kafka（Windows 便携版）
scripts\\redis-start.bat
scripts\\kafka-start.bat

# 3) 后端
cd im-hub-server && mvn -DskipTests package
java -jar target/im-hub-server.jar

# 4) 前端
cd im-hub-web && npm install && npm run dev

# 5) 验证
node --test tests/e2e.test.mjs`
  },
  'w4d26s2': {
    file: 'docs/ARCHITECTURE.md（拓扑）',
    lang: 'text',
    code: `浏览器
  │  HTTP /api        WS /ws
  ▼
Vite(5173) ──代理──► node-1(8081) ─┐
                       node-2(8082) ─┼── MySQL 3306
                                     ├── Redis 6379
                                     └── Kafka 9092
                                          │
                    im.message.dispatch ──┴──► 各实例独立消费组
                                          │
                                   WebSocket 推给本机连接`
  },
  'w4d26s3': {
    file: '3 分钟演示脚本（curl 版）',
    lang: 'bash',
    code: `# 1) 用户登录并进入客服排队
TOKEN=$(curl -s .../auth/login -d '{"username":"demo","password":"demo123"}' | jq -r .data.accessToken)
curl -s .../api/cs/sessions -X POST -H "Authorization: Bearer $TOKEN"

# 2) 坐席上线并接入
AGENT=$(curl -s .../auth/login -d '{"username":"agent1","password":"demo123"}' | jq -r .data.accessToken)
curl -s .../api/cs/agent/online -X POST -H "Authorization: Bearer $AGENT"
curl -s .../api/cs/sessions/1/accept -X POST -H "Authorization: Bearer $AGENT"

# 3) 发消息、结束、评价；4) 创建工单并演示 SLA 升级`
  },
  'w4d27s1': {
    file: 'tests/e2e.test.mjs',
    lang: 'javascript',
    code: `test('客服链路：排队 → 接入 → 回复 → 结束 → 评价', async () => {
  const session = await call('/api/cs/sessions', { method: 'POST', token: state.token, body: {} });
  const accepted = await call(\`/api/cs/sessions/\${session.body.data.id}/accept\`, {
    method: 'POST', token: state.agentToken,
  });
  assert.equal(accepted.status, 200);

  const reply = await call('/api/messages', {
    method: 'POST', token: state.agentToken,
    body: { conversationId: accepted.body.data.conversationId, clientMsgId: 'cs-1',
            type: 1, content: '你好，我是客服' },
  });
  assert.equal(reply.status, 200);

  const ended = await call(\`/api/cs/sessions/\${session.body.data.id}/end\`, {
    method: 'POST', token: state.agentToken, body: {},
  });
  assert.equal(ended.body.data.status, 3);
});`
  },
  'w4d27s2': {
    file: 'scripts/ui-sweep.mjs',
    lang: 'javascript',
    code: `await open('/login', 1500);
await evaluate(\`localStorage.setItem('imhub.token', 'bad.token'); location.href = '/#/chat'\`);
await sleep(3000);

const state = await evaluate(\`({
  hash: location.hash,
  token: localStorage.getItem('imhub.token'),
  messages: [...document.querySelectorAll('.el-message')].map(e => e.textContent.trim()),
})\`);

check('过期 token 自动回到登录页', state.hash === '#/login', state.hash);
check('过期 token 被清除', state.token === null);
check('不重复弹错误', state.messages.length <= 1, state.messages.join(' | '));`
  },
  'w4d27s3': {
    file: '排查命令（按层）',
    lang: 'bash',
    code: `# 1) 接口层：看 HTTP 状态与业务 code
curl -i http://127.0.0.1:8081/api/conversations -H "Authorization: Bearer $TOKEN"

# 2) 数据库：确认是否真的落库
mysql -uroot -p6666 im_hub -e "SELECT id,seq,status,content FROM im_message ORDER BY id DESC LIMIT 5"

# 3) Redis：队列 / 未读 / 在线
redis-cli zrange cs:queue:default 0 -1 withscores
redis-cli hgetall im:unread:2

# 4) Kafka：消费组有没有堆积
kafka-consumer-groups.bat --bootstrap-server 127.0.0.1:9092 --describe --group im-dispatch-node-1

# 5) 日志：按 traceId 串起来
Select-String -Path logs\\server-8081.log -Pattern "traceId=abc123"`
  },
  'w4d28s1': {
    file: '简历 bullet（可直接改）',
    lang: 'text',
    code: `· 基于 Spring Boot + MySQL + Redis + Kafka 实现 IM 客服中台，覆盖单聊/群聊/
  客服会话、工单流转与 SLA 升级。
· 消息链路用 Redis INCR 分配会话内 seq + 唯一索引幂等，Outbox + Kafka
  独立消费组实现双实例跨节点推送，断线按 seq 增量补偿。
· 客服分配用 Redis ZSet 排队 + 数据库 CAS 抢单，配合 90s 心跳与下线释放，
  避免重复接入和会话悬空；e2e 19 条用例覆盖核心业务规则。`
  },
  'w4d28s2': {
    file: '高频追问速答',
    lang: 'text',
    code: `Q: 为什么不用 Redis Pub/Sub 做跨实例推送？
A: Pub/Sub 不持久化，实例重启/断线期间消息直接丢；Kafka 有分区和位点，
   配合 outbox 可以重放，才敢说“消息不丢”。

Q: 为什么 seq 不用数据库自增？
A: 自增 id 是全局的，不保证会话内连续；而且跨实例插入顺序不可控。
   Redis INCR 按会话分配，唯一索引兜底，才是会话内单调。

Q: 坐席下线为什么不会丢客户？
A: 下线把进行中的会话改回排队并重新 ZADD，客户收到“重新分配”；
   其他在线坐席的 worker 2 秒内会接到。

Q: 你的项目难点是什么？
A: 并发抢单与跨实例推送：CAS 防重复接入，独立消费组 + instanceId 去重，
   断线 sync 补齐。`
  },
  'w4d28s3': {
    file: '下一步学习清单',
    lang: 'text',
    code: `1. 把 e2e 从 19 条扩到 30 条：补工单状态机、SLA、坐席容量边界。
2. 给消息表做按月分表（先写方案，不急着实现）。
3. 用 JMeter/wrk 压消息发送，记录 P95、错误率、Redis/MySQL 连接数。
4. 把 uploads 换成 MinIO，练习对象存储与签名 URL。
5. 读一遍 Spring Security 文档，理解认证/授权分离。
6. 把项目部署到一台云服务器：Nginx + 双实例 + MySQL/Redis/Kafka。`
  }
});