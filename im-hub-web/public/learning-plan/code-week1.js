window.CODES = window.CODES || {};
Object.assign(window.CODES, {
  'w1d1s1': {
    file: '终端 / PowerShell',
    lang: 'bash',
    code: `java -version          # 需要 21（本项目 release=21）
mvn -v                 # 需要 3.9+
node -v                # 需要 18+
mysql -uroot -p6666 -e "select version()"
redis-cli ping         # PONG
kafka-topics.bat --bootstrap-server 127.0.0.1:9092 --list`
  },
  'w1d1s2': {
    file: 'im-hub-server/src/main/java/com/yg/imhub',
    lang: 'text',
    code: `com.yg.imhub
├── ImHubApplication.java        # @MapperScan + 启动类
├── common/                      # R、ErrorCode、BizException、UserContext、TraceId
├── infra/
│   ├── config/                  # MyBatis-Plus、Redis、Kafka、WebSocket、CORS
│   ├── interceptor/             # AuthInterceptor、TraceIdInterceptor
│   ├── mq/                      # outbox、EventPublisher、消费者
│   └── ws/                      # ImWebSocketHandler、WsSessionRegistry
└── modules/
    ├── auth/ user/ chat/        # 认证、用户、会话与消息
    ├── agent/ ticket/           # 客服工作台、工单
    └── admin/ notify/ system/   # 敏感词、通知、健康检查、上传`
  },
  'w1d1s3': {
    file: 'modules/system/controller/HealthController.java',
    lang: 'java',
    code: `@Tag(name = "09-系统")
@RestController
@RequestMapping("/api")
public class HealthController {

    private final StringRedisTemplate redis;
    private final String instanceId;

    @Operation(summary = "健康检查")
    @GetMapping("/health")
    public R<Map<String, Object>> health() {
        String pong = redis.getConnectionFactory().getConnection().ping();
        return R.ok(Map.of("status", "UP", "redis", pong, "instance", instanceId));
    }
}`
  },
  'w1d2s1': {
    file: 'db/init.sql',
    lang: 'sql',
    code: `CREATE TABLE \`im_message\` (
  \`id\`              BIGINT NOT NULL AUTO_INCREMENT,
  \`conversation_id\` BIGINT NOT NULL,
  \`seq\`             BIGINT NOT NULL,
  \`sender_id\`       BIGINT NOT NULL,
  \`client_msg_id\`   VARCHAR(64) NOT NULL,
  \`type\`            TINYINT NOT NULL DEFAULT 1 COMMENT '1文本 2图片 3文件 4系统 5卡片',
  \`content\`         TEXT,
  \`extra\`           JSON,
  \`status\`          TINYINT NOT NULL DEFAULT 1 COMMENT '1正常 2撤回 3拦截',
  \`created_at\`      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`uk_conv_seq\` (\`conversation_id\`, \`seq\`),
  UNIQUE KEY \`uk_client_msg\` (\`sender_id\`, \`client_msg_id\`),
  KEY \`idx_conv_created\` (\`conversation_id\`, \`created_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;`
  },
  'w1d2s2': {
    file: 'db/init.sql',
    lang: 'sql',
    code: `-- 同一发送者 + 同一客户端消息 ID 只能落一条：发送幂等
UNIQUE KEY \`uk_client_msg\` (\`sender_id\`, \`client_msg_id\`),

-- 同一会话 seq 不能重复：Redis 分配冲突时由它兜底
UNIQUE KEY \`uk_conv_seq\` (\`conversation_id\`, \`seq\`),

-- 单聊 biz_key = 小id:大id；群聊 = group:uuid；客服 = cs:userId:uuid
UNIQUE KEY \`uk_biz_key\` (\`biz_key\`)`
  },
  'w1d2s3': {
    file: 'infra/config/DataSeeder.java',
    lang: 'java',
    code: `ImUser user = new ImUser();
user.setUsername("demo");
user.setPassword(passwordEncoder.encode("demo123")); // BCrypt，每次结果不同
user.setNickname("林小满");
user.setRole("USER");
userMapper.insert(user);

ImUser agent = new ImUser();
agent.setUsername("agent1");
agent.setPassword(passwordEncoder.encode("demo123"));
agent.setNickname("陈屿");
agent.setRole("AGENT");
agent.setSkillGroup("default");
agent.setMaxSessions(5);
userMapper.insert(agent);`
  },
  'w1d3s1': {
    file: 'common/result/R.java',
    lang: 'java',
    code: `public record R<T>(int code, String msg, T data, String traceId) {

    public static <T> R<T> ok(T data) {
        return new R<>(0, "ok", data, TraceId.current());
    }

    public static <T> R<T> fail(int code, String msg) {
        return new R<>(code, msg, null, TraceId.current());
    }
}`
  },
  'w1d3s2': {
    file: 'common/exception/GlobalExceptionHandler.java',
    lang: 'java',
    code: `@RestControllerAdvice
public class GlobalExceptionHandler {

    @ExceptionHandler(BizException.class)
    public ResponseEntity<R<Void>> onBiz(BizException e) {
        HttpStatus status = e.getCode() == 40101 ? HttpStatus.UNAUTHORIZED
                : e.getCode() == 40301 ? HttpStatus.FORBIDDEN
                : e.getCode() == 40401 ? HttpStatus.NOT_FOUND
                : e.getCode() == 40901 ? HttpStatus.CONFLICT
                : HttpStatus.BAD_REQUEST;
        return ResponseEntity.status(status).body(R.fail(e.getCode(), e.getMessage()));
    }

    @ExceptionHandler(Exception.class)
    public ResponseEntity<R<Void>> onUnknown(Exception e) {
        log.error("unhandled error traceId={}", TraceId.current(), e);
        return ResponseEntity.status(500).body(R.fail(50000, "系统繁忙，请稍后再试"));
    }
}`
  },
  'w1d3s3': {
    file: 'infra/config/MybatisPlusConfig.java',
    lang: 'java',
    code: `@Bean
public MybatisPlusInterceptor mybatisPlusInterceptor() {
    MybatisPlusInterceptor interceptor = new MybatisPlusInterceptor();
    // 分页：没有它 selectPage 会退化成全表查询
    interceptor.addInnerInterceptor(new PaginationInnerInterceptor(DbType.MYSQL));
    // 乐观锁：Ticket.version 并发更新时生效
    interceptor.addInnerInterceptor(new OptimisticLockerInnerInterceptor());
    return interceptor;
}`
  },
  'w1d4s1': {
    file: 'modules/auth/service/AuthService.java',
    lang: 'java',
    code: `public LoginResp register(RegisterReq req) {
    String username = req.username().trim().toLowerCase(Locale.ROOT);
    if (userMapper.selectCount(Wrappers.<ImUser>lambdaQuery()
            .eq(ImUser::getUsername, username)) > 0) {
        throw BizException.of(ErrorCode.CONFLICT, "用户名已存在");
    }
    ImUser user = new ImUser();
    user.setUsername(username);
    user.setPassword(passwordEncoder.encode(req.password()));
    user.setNickname(req.nickname() == null ? username : req.nickname());
    // 注册永远只能拿到 USER，role 入参直接忽略
    user.setRole("USER");
    userMapper.insert(user);
    return issueTokens(user);
}`
  },
  'w1d4s2': {
    file: 'modules/auth/service/JwtService.java',
    lang: 'java',
    code: `public TokenPair issue(Long userId, String role) {
    String jti = UUID.randomUUID().toString();
    Date now = new Date();
    Date accessExp = new Date(now.getTime() + accessTtl.toMillis());

    String access = Jwts.builder()
            .subject(String.valueOf(userId))
            .claim("role", role)
            .claim("typ", "access")
            .id(jti)
            .issuedAt(now)
            .expiration(accessExp)
            .signWith(key)
            .compact();

    String refresh = Jwts.builder()
            .subject(String.valueOf(userId))
            .claim("role", role)
            .claim("typ", "refresh")
            .issuedAt(now)
            .expiration(new Date(now.getTime() + refreshTtl.toMillis()))
            .signWith(key)
            .compact();

    // refresh 存 Redis，刷新时校验并轮换
    redis.opsForValue().set("auth:refresh:" + userId, refresh, refreshTtl);
    return new TokenPair(access, refresh, accessTtl.toSeconds());
}`
  },
  'w1d4s3': {
    file: 'infra/interceptor/AuthInterceptor.java',
    lang: 'java',
    code: `@Override
public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler)
        throws Exception {
    if ("OPTIONS".equalsIgnoreCase(request.getMethod())) return true;

    String header = request.getHeader("Authorization");
    if (header == null || !header.startsWith("Bearer ")) {
        write401(response, "未登录或登录已过期");
        return false;
    }
    try {
        UserContext.Principal principal = jwtService.parseAccess(header.substring(7));
        UserContext.set(principal);
        return true;
    } catch (Exception e) {
        write401(response, "未登录或登录已过期");
        return false;
    }
}

@Override
public void afterCompletion(...) {
    UserContext.clear(); // 线程池复用，必须清理
}`
  },
  'w1d5s1': {
    file: 'modules/chat/service/ConversationService.java',
    lang: 'java',
    code: `Long userId = UserContext.userId();
Long targetId = req.targetUserId();
// 与顺序无关的业务键：A→B 和 B→A 得到同一个 key
String bizKey = Math.min(userId, targetId) + ":" + Math.max(userId, targetId);

ImConversation exists = conversationMapper.selectOne(
        Wrappers.<ImConversation>lambdaQuery().eq(ImConversation::getBizKey, bizKey));
if (exists != null) return detail(exists.getId(), userId);

ImConversation conversation = new ImConversation();
conversation.setType(1);
conversation.setBizKey(bizKey);
conversation.setStatus(1);
try {
    conversationMapper.insert(conversation);
} catch (DuplicateKeyException e) {
    // 并发下唯一键兜底：回查已有会话
    ImConversation current = conversationMapper.selectOne(
            Wrappers.<ImConversation>lambdaQuery().eq(ImConversation::getBizKey, bizKey));
    if (current != null) return detail(current.getId(), userId);
    throw BizException.of(ErrorCode.CONFLICT, "创建会话冲突，请重试");
}`
  },
  'w1d5s2': {
    file: 'modules/chat/service/ConversationService.java',
    lang: 'java',
    code: `ImConversation conversation = new ImConversation();
conversation.setType(2);
// 群聊没有天然唯一键，用随机 key 占位，避免空串撞 uk_biz_key
conversation.setBizKey("group:" + UUID.randomUUID());
conversation.setTitle(req.title() == null || req.title().isBlank() ? "新的群聊" : req.title().trim());
conversation.setOwnerId(userId);
conversation.setStatus(1);
conversationMapper.insert(conversation);

addMember(conversation.getId(), userId, 2); // 群主
for (Long memberId : req.memberIds()) {
    if (!Objects.equals(memberId, userId) && userMapper.selectById(memberId) != null) {
        addMember(conversation.getId(), memberId, 1);
    }
}`
  },
  'w1d5s3': {
    file: 'modules/chat/service/ConversationService.java',
    lang: 'java',
    code: `public void requireMember(Long conversationId, Long userId) {
    ImConversation conversation = conversationMapper.selectById(conversationId);
    if (conversation == null) {
        throw BizException.of(ErrorCode.NOT_FOUND, "会话不存在");
    }
    Long count = memberMapper.selectCount(Wrappers.<ImConversationMember>lambdaQuery()
            .eq(ImConversationMember::getConversationId, conversationId)
            .eq(ImConversationMember::getUserId, userId)
            .isNull(ImConversationMember::getLeftAt));
    if (count == null || count == 0) {
        throw BizException.of(ErrorCode.FORBIDDEN, "你不在该会话中");
    }
}`
  },
  'w1d6s1': {
    file: 'modules/chat/service/MessageService.java',
    lang: 'java',
    code: `int type = req.type() == null ? 1 : req.type();
if (type == 4) {
    // 系统消息只能服务端写，客户端伪造直接拒绝
    throw BizException.of(ErrorCode.PARAM_INVALID, "系统消息只能由服务端发送");
}
Map<String, Object> extra = req.extra() == null ? Map.of() : req.extra();
if (type != 1) {
    String url = String.valueOf(extra.getOrDefault("url", ""));
    // 只允许本地上传目录，挡住 javascript:/data:/外链
    if (!url.matches("^/uploads/[A-Za-z0-9/_.\\\\-]+$")) {
        throw BizException.of(ErrorCode.PARAM_INVALID, "附件地址不合法");
    }
}`
  },
  'w1d6s2': {
    file: 'modules/chat/service/MessageService.java',
    lang: 'java',
    code: `private long nextSeq(Long conversationId) {
    String key = "im:seq:" + conversationId;
    Long max = messageMapper.selectMaxSeq(conversationId);
    // 首次或 Redis 重启后，用数据库 MAX(seq) 初始化
    redis.opsForValue().setIfAbsent(key, String.valueOf(max == null ? 0 : max));
    Long seq = redis.opsForValue().increment(key);
    if (seq == null) {
        throw BizException.of(ErrorCode.SYSTEM_ERROR, "消息序号分配失败");
    }
    return seq;
}`
  },
  'w1d6s3': {
    file: 'modules/chat/service/MessageService.java',
    lang: 'java',
    code: `try {
    messageMapper.insert(message);
} catch (DuplicateKeyException e) {
    // 并发同 clientMsgId：唯一键兜底，回查并返回已有消息
    ImMessage duplicated = messageMapper.selectOne(Wrappers.<ImMessage>lambdaQuery()
            .eq(ImMessage::getSenderId, senderId)
            .eq(ImMessage::getClientMsgId, req.clientMsgId()));
    if (duplicated != null) {
        return conversationService.toMessageVo(duplicated, usersOf(List.of(duplicated)));
    }
    throw BizException.of(ErrorCode.CONFLICT, "消息发送冲突，请重试");
}`
  },
  'w1d7s1': {
    file: '终端（Knife4j 也可以）',
    lang: 'bash',
    code: `# 1) 登录拿 token
curl -s http://127.0.0.1:8081/api/auth/login \\
  -H "Content-Type: application/json" \\
  -d '{"username":"demo","password":"demo123"}'

# 2) 建单聊（把 TOKEN 换成上一步的 accessToken）
curl -s http://127.0.0.1:8081/api/conversations \\
  -H "Authorization: Bearer $TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"type":1,"targetUserId":2}'

# 3) 发消息
curl -s http://127.0.0.1:8081/api/messages \\
  -H "Authorization: Bearer $TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"conversationId":1,"clientMsgId":"demo-1","type":1,"content":"你好"}'`
  },
  'w1d7s2': {
    file: 'tests/e2e.test.mjs',
    lang: 'javascript',
    code: `test('发消息幂等：同一个 clientMsgId 只落一条', async () => {
  const body = { conversationId: state.conversationId, clientMsgId: 'dup-1', type: 1, content: 'hi' };
  const first = await call('/api/messages', { method: 'POST', token: state.token, body });
  const second = await call('/api/messages', { method: 'POST', token: state.token, body });
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(first.body.data.id, second.body.data.id);
});`
  },
  'w1d7s3': {
    file: '一条消息的调用链（对照源码看）',
    lang: 'text',
    code: `浏览器 POST /api/messages
  └─ ChatController.send
      └─ MessageService.send
          ├─ conversationService.requireMember      // 403 拦截
          ├─ sensitiveWordService.filter            // 敏感词
          ├─ nextSeq (Redis INCR)                   // 分配 seq
          ├─ messageMapper.insert                   // 唯一键兜底
          ├─ conversationMapper.updateById          // 更新最后一条
          ├─ eventPublisher.publish (outbox)        // 事务内落事件
          └─ wsSessionRegistry.sendToUser           // 本机直推`
  }
});