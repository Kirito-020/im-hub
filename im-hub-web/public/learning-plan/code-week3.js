window.CODES = window.CODES || {};
Object.assign(window.CODES, {
  'w3d15s1': {
    file: 'modules/agent/service/CsSessionService.java',
    lang: 'java',
    code: `public CsSessionVO create(Long userId) {
    // 同一用户已有进行中/排队中的客服会话：直接复用
    CsSession existing = sessionMapper.selectOne(Wrappers.<CsSession>lambdaQuery()
            .eq(CsSession::getUserId, userId)
            .in(CsSession::getStatus, STATUS_QUEUED, STATUS_ACTIVE)
            .orderByDesc(CsSession::getId)
            .last("LIMIT 1"));
    if (existing != null) return toVO(existing, true);

    String group = userMapper.selectById(userId).getSkillGroup();
    // 客服会话复用通用会话表，type=3
    ImConversation conversation = conversationService.createCustomerServiceConversation(userId);
    CsSession session = new CsSession();
    session.setConversationId(conversation.getId());
    session.setUserId(userId);
    session.setSkillGroup(group);
    session.setStatus(STATUS_QUEUED);
    session.setQueuedAt(LocalDateTime.now());
    sessionMapper.insert(session);
    return toVO(session, true);
}`
  },
  'w3d15s2': {
    file: 'modules/agent/service/CsSessionService.java',
    lang: 'java',
    code: `private void enqueue(CsSession session) {
    String key = queueKey(session.getSkillGroup());
    // member=sessionId，score=可被分配的时间（毫秒）
    redis.opsForZSet().add(key, String.valueOf(session.getId()), System.currentTimeMillis());
    // 维护“有哪些技能组队列”，worker 不用 KEYS 扫全库
    redis.opsForSet().add("cs:queue:groups", session.getSkillGroup());
}`
  },
  'w3d15s3': {
    file: 'modules/agent/service/CsSessionService.java',
    lang: 'java',
    code: `public CsSessionVO toVO(CsSession session, boolean withPosition) {
    CsSessionVO vo = new CsSessionVO();
    // ... 字段拷贝
    if (withPosition && session.getStatus() == STATUS_QUEUED) {
        Long rank = redis.opsForZSet().rank(
                queueKey(session.getSkillGroup()), String.valueOf(session.getId()));
        vo.setQueuePosition(rank == null ? null : rank.intValue() + 1);
    }
    return vo;
}`
  },
  'w3d16s1': {
    file: 'modules/agent/service/AgentPresenceService.java',
    lang: 'java',
    code: `private static final String ONLINE_SET = "cs:agent:online";
private static final String HB_PREFIX = "cs:agent:hb:";
private static final String INTENT_PREFIX = "cs:agent:intent:";
private static final Duration TTL = Duration.ofSeconds(90);

public void markOnline(Long agentId) {
    redis.opsForSet().add(ONLINE_SET, String.valueOf(agentId));
    // intent 没有 TTL：表示“我想在线”，断线重连后据此自愈
    redis.opsForValue().set(INTENT_PREFIX + agentId, "1");
    refresh(agentId);
}

public void markOffline(Long agentId) {
    redis.opsForSet().remove(ONLINE_SET, String.valueOf(agentId));
    redis.delete(HB_PREFIX + agentId);
    redis.delete(INTENT_PREFIX + agentId);
}`
  },
  'w3d16s2': {
    file: 'modules/agent/service/AgentPresenceService.java',
    lang: 'java',
    code: `public boolean heartbeat(Long agentId) {
    if (agentId == null) return false;
    // 只有点过“上线”的坐席才自动续期，避免把离线的人拉回来
    if (!Boolean.TRUE.equals(redis.hasKey(INTENT_PREFIX + agentId))) return false;
    redis.opsForSet().add(ONLINE_SET, String.valueOf(agentId));
    refresh(agentId);
    return true;
}

// 每 30 秒清理：hb 过期 = 真离线
@Scheduled(fixedDelay = 30_000)
public void sweep() {
    for (Long agentId : presence.staleAgents()) {
        presence.markOffline(agentId);
        csSessionService.releaseSessions(agentId, "心跳超时，自动释放");
    }
}`
  },
  'w3d16s3': {
    file: 'modules/agent/service/CsSessionService.java',
    lang: 'java',
    code: `@Transactional
public void releaseSessions(Long agentId, String reason) {
    List<CsSession> active = sessionMapper.selectList(Wrappers.<CsSession>lambdaQuery()
            .eq(CsSession::getAgentId, agentId)
            .eq(CsSession::getStatus, STATUS_ACTIVE));
    for (CsSession session : active) {
        // 清空坐席字段必须用 UpdateWrapper：updateById 会忽略 null
        sessionMapper.update(null, Wrappers.<CsSession>lambdaUpdate()
                .eq(CsSession::getId, session.getId())
                .set(CsSession::getStatus, STATUS_QUEUED)
                .set(CsSession::getAgentId, null)
                .set(CsSession::getQueuedAt, LocalDateTime.now()));
        enqueue(sessionMapper.selectById(session.getId()));
        // 通知客户：正在重新分配
        messageService.sendSystem(session.getConversationId(), "客服已离线，正在为你重新分配客服…");
    }
}`
  },
  'w3d17s1': {
    file: 'modules/agent/service/CsSessionService.java',
    lang: 'java',
    code: `private List<ImUser> candidates(CsSession session) {
    List<ImUser> agents = userMapper.selectList(Wrappers.<ImUser>lambdaQuery()
            .in(ImUser::getRole, "AGENT", "SUPERVISOR")
            .eq(ImUser::getStatus, 1)
            .eq(ImUser::getSkillGroup, session.getSkillGroup()));
    return agents.stream()
            // 心跳在 Redis 里才算真在线
            .filter(a -> presence.isOnline(a.getId()))
            // 手上进行中会话数 < max_sessions
            .filter(a -> sessionMapper.countActiveByAgent(a.getId())
                    < (a.getMaxSessions() == null ? 5 : a.getMaxSessions()))
            // 负载低的优先
            .sorted(Comparator.comparingLong(a -> sessionMapper.countActiveByAgent(a.getId())))
            .toList();
}`
  },
  'w3d17s2': {
    file: 'modules/agent/mapper/CsSessionMapper.java',
    lang: 'java',
    code: `@Update("""
        UPDATE cs_session
           SET agent_id = #{agentId},
               status = 2,
               accepted_at = NOW(),
               updated_at = NOW()
         WHERE id = #{sessionId}
           AND agent_id IS NULL
           AND status = 1
        """)
int acceptCas(@Param("sessionId") Long sessionId, @Param("agentId") Long agentId);

// 影响行数 = 1：抢到；= 0：被抢/已结束
int updated = sessionMapper.acceptCas(sessionId, agentId);
if (updated == 0) {
    throw BizException.of(ErrorCode.SESSION_TAKEN, "该会话已被接入或已结束");
}`
  },
  'w3d17s3': {
    file: 'modules/agent/service/AssignmentWorker.java',
    lang: 'java',
    code: `@Scheduled(fixedDelay = 2000, initialDelay = 3000)
public void tick() {
    Set<String> groups = redis.opsForSet().members("cs:queue:groups");
    if (groups == null || groups.isEmpty()) return;

    for (String group : groups) {
        String key = "cs:queue:" + group;
        Set<ZSetOperations.TypedTuple<String>> tuples = redis.opsForZSet().popMin(key, 5);
        if (tuples == null) continue;
        for (var tuple : tuples) {
            String value = tuple.getValue();
            Double score = tuple.getScore();
            if (value == null || score == null) continue;
            if (score > System.currentTimeMillis()) {   // 还没到重试时间
                redis.opsForZSet().add(key, value, score);
                continue;
            }
            try {
                sessionService.tryAssign(Long.valueOf(value));
            } catch (Exception e) {
                // 已 pop 出来，异常必须补回，否则永久卡“排队中”
                redis.opsForZSet().add(key, value, System.currentTimeMillis() + 5000);
                log.warn("auto assign failed session={}", value, e);
            }
        }
    }
}`
  },
  'w3d18s1': {
    file: 'modules/agent/service/CsSessionService.java',
    lang: 'java',
    code: `public CsSessionVO transfer(Long sessionId, Long operatorId, Long targetAgentId) {
    CsSession session = require(sessionId);
    if (session.getStatus() != STATUS_ACTIVE) {
        throw BizException.of(ErrorCode.CONFLICT, "只有进行中的会话可以转接");
    }
    requireOwnership(session, operatorId);   // 只能转自己的，主管/管理员例外

    ImUser target = userMapper.selectById(targetAgentId);
    if (target == null || !presence.isOnline(targetAgentId)) {
        throw BizException.of(ErrorCode.CONFLICT, "该坐席已离线，无法转接");
    }

    sessionMapper.updateById(updateAgent(sessionId, targetAgentId));
    // 旧坐席退出会话，否则他还能继续收发消息
    conversationService.leave(session.getConversationId(), session.getAgentId());
    conversationService.addMember(session.getConversationId(), targetAgentId, 3);
    messageService.sendSystem(session.getConversationId(), "会话已转接给 " + target.getNickname());
    return toVO(require(sessionId), false);
}`
  },
  'w3d18s2': {
    file: 'modules/agent/service/CsSessionService.java',
    lang: 'java',
    code: `@Transactional
public CsSessionVO end(Long sessionId, Long agentId, String summary, String tags, String closeReason) {
    CsSession session = require(sessionId);
    if (session.getStatus() == STATUS_ENDED) return toVO(session, true);
    requireOwnership(session, agentId);

    sessionMapper.update(null, Wrappers.<CsSession>lambdaUpdate()
            .eq(CsSession::getId, sessionId)
            .set(CsSession::getStatus, STATUS_ENDED)
            .set(CsSession::getEndedAt, LocalDateTime.now())
            .set(CsSession::getSummary, summary)
            .set(CsSession::getTags, tags)
            .set(CsSession::getCloseReason, closeReason));
    messageService.sendSystem(session.getConversationId(), "本次客服服务已结束，感谢你的咨询");
    return toVO(require(sessionId), false);
}`
  },
  'w3d18s3': {
    file: 'modules/agent/service/CsSessionService.java',
    lang: 'java',
    code: `public List<QuickReply> quickReplies(Long agentId) {
    return quickReplyMapper.selectList(Wrappers.<QuickReply>lambdaQuery()
            // owner_id=0 是全局，>0 是个人
            .and(w -> w.eq(QuickReply::getOwnerId, 0).or().eq(QuickReply::getOwnerId, agentId))
            .eq(QuickReply::getStatus, 1)
            .orderByDesc(QuickReply::getUseCount)
            .last("LIMIT 50"));
}`
  },
  'w3d19s1': {
    file: 'modules/ticket/service/TicketService.java',
    lang: 'java',
    code: `private String nextTicketNo() {
    String day = LocalDate.now().format(DateTimeFormatter.BASIC_ISO_DATE);
    String key = "tk:no:" + day;
    for (int i = 0; i < 20; i++) {
        Long seq = redis.opsForValue().increment(key);
        if (seq != null && seq == 1L) {
            redis.expire(key, Duration.ofDays(2));  // 只保留当天
        }
        String no = "TK" + day + String.format("%04d", seq);
        if (ticketMapper.selectCount(Wrappers.<Ticket>lambdaQuery()
                .eq(Ticket::getTicketNo, no)) == 0) {
            return no;
        }
    }
    throw BizException.of(ErrorCode.SYSTEM_ERROR, "工单号生成失败，请重试");
}`
  },
  'w3d19s2': {
    file: 'modules/ticket/service/TicketService.java',
    lang: 'java',
    code: `public TicketVO close(Long id, Long operatorId, String remark) {
    Ticket ticket = requireTicket(id);
    if (CLOSED.equals(ticket.getStatus())) return detail(id, operatorId, "ADMIN");
    if (!RESOLVED.equals(ticket.getStatus()) && !PENDING_USER.equals(ticket.getStatus())) {
        throw BizException.of(ErrorCode.CONFLICT, "只有已解决/待用户回复的工单可以关闭");
    }
    // ... 更新状态 + 写日志 + 移出 SLA 队列
}

public TicketVO response(Long id, Long operatorId, String remark) {
    Ticket ticket = requireTicket(id);
    if (CLOSED.equals(ticket.getStatus())) {
        throw BizException.of(ErrorCode.CONFLICT, "已关闭的工单不能响应，请先重开");
    }
    if (RESOLVED.equals(ticket.getStatus())) {
        throw BizException.of(ErrorCode.CONFLICT, "工单已解决，如需继续处理请先重开");
    }
    // ...
}`
  },
  'w3d19s3': {
    file: 'modules/ticket/service/TicketService.java',
    lang: 'java',
    code: `private void requireParticipant(Ticket ticket, Long userId, String role) {
    boolean agent = "AGENT".equals(role) || "SUPERVISOR".equals(role) || "ADMIN".equals(role);
    if (agent) return;
    // 普通用户只能是创建人，或（极少数）被指定为处理人
    if (!Objects.equals(ticket.getCreatorId(), userId)
            && !Objects.equals(ticket.getAssigneeId(), userId)) {
        throw BizException.of(ErrorCode.FORBIDDEN, "无权操作该工单");
    }
}`
  },
  'w3d20s1': {
    file: 'modules/ticket/service/TicketService.java',
    lang: 'java',
    code: `private void scheduleSla(Ticket ticket) {
    // score 用 respond_due_at 的毫秒时间戳
    long due = ticket.getRespondDueAt()
            .atZone(ZoneId.systemDefault()).toInstant().toEpochMilli();
    redis.opsForZSet().add("tk:sla:pending", String.valueOf(ticket.getId()), due);
}

// 解决/关闭时移出，避免无效扫描
redis.opsForZSet().remove("tk:sla:pending", String.valueOf(id));`
  },
  'w3d20s2': {
    file: 'modules/ticket/service/TicketService.java',
    lang: 'java',
    code: `@Transactional
public void applySlaUpgrade(Long ticketId, String reason) {
    Ticket ticket = ticketMapper.selectById(ticketId);
    if (ticket == null || RESOLVED.equals(ticket.getStatus()) || CLOSED.equals(ticket.getStatus())) {
        redis.opsForZSet().remove("tk:sla:pending", String.valueOf(ticketId));
        return;
    }
    // 幂等：重复投递只升级一次
    if (ticket.getSlaBreached() != null && ticket.getSlaBreached() == 1) {
        redis.opsForZSet().remove("tk:sla:pending", String.valueOf(ticketId));
        return;
    }
    int current = ticket.getPriority() == null ? 2 : ticket.getPriority();
    int priority = Math.max(1, current - 1);   // P1 最高，向 P1 靠拢
    Ticket update = new Ticket();
    update.setId(ticketId);
    update.setPriority(priority);
    update.setSlaBreached(1);
    ticketMapper.updateById(update);
    writeLog(ticketId, "SLA_UPGRADE", ticket.getStatus(), ticket.getStatus(), 0L, reason);
}`
  },
  'w3d20s3': {
    file: 'infra/mq/consumer/TicketSlaConsumer.java',
    lang: 'java',
    code: `@KafkaListener(topics = KafkaConfig.TOPIC_TICKET_SLA, groupId = "ticket-sla")
public void onDue(String payload, Acknowledgment ack) {
    EventEnvelope envelope = objectMapper.readValue(payload, EventEnvelope.class);
    Map<String, Object> data = objectMapper.convertValue(envelope.payload(), Map.class);
    Long ticketId = Long.valueOf(String.valueOf(data.get("ticketId")));
    ticketService.applySlaUpgrade(ticketId, String.valueOf(data.get("reason")));
    ack.acknowledge();
}

// 调度器只负责“发现到期”，不直接升级
@Scheduled(fixedDelay = 30_000)
public void scan() {
    long now = System.currentTimeMillis();
    Set<String> due = redis.opsForZSet().rangeByScore("tk:sla:pending", 0, now, 0, 50);
    for (String id : due) {
        eventPublisher.publish(KafkaConfig.TOPIC_TICKET_SLA, id, "SLA_DUE",
                Map.of("ticketId", Long.valueOf(id), "reason", "SLA 已超时"));
        redis.opsForZSet().remove("tk:sla:pending", id);   // 消费端幂等，重复投递也安全
    }
}`
  },
  'w3d21s1': {
    file: 'modules/admin/service/DashboardService.java',
    lang: 'java',
    code: `// 今日工单：按数据库时区的“今天”统计
Integer todayTickets = jdbcTemplate.queryForObject("""
        SELECT COUNT(*) FROM ticket
         WHERE created_at >= CURDATE()
           AND created_at < CURDATE() + INTERVAL 1 DAY
        """, Integer.class);

// 待处理：只算 OPEN/PROCESSING/REOPENED
Integer pending = jdbcTemplate.queryForObject("""
        SELECT COUNT(*) FROM ticket
         WHERE status IN ('OPEN','PROCESSING','REOPENED')
        """, Integer.class);

// SLA 超时：sla_breached=1
Integer breached = jdbcTemplate.queryForObject(
        "SELECT COUNT(*) FROM ticket WHERE sla_breached = 1", Integer.class);`
  },
  'w3d21s2': {
    file: 'modules/ticket/service/TicketService.java',
    lang: 'java',
    code: `private void writeLog(Long ticketId, String action, String from, String to,
                       Long operatorId, String remark) {
    TicketLog log = new TicketLog();
    log.setTicketId(ticketId);
    log.setAction(action);
    log.setFromStatus(from);
    log.setToStatus(to);
    log.setOperatorId(operatorId);   // 从 UserContext 取，不信任前端
    log.setRemark(remark);
    log.setCreatedAt(LocalDateTime.now());
    ticketLogMapper.insert(log);
}`
  },
  'w3d21s3': {
    file: 'modules/ticket/controller/TicketController.java',
    lang: 'java',
    code: `@GetMapping
public R<PageResult<TicketVO>> list(
        @RequestParam(defaultValue = "1") long page,
        @RequestParam(defaultValue = "10") long size) {
    UserContext.Principal principal = UserContext.require();
    // 上限 100：防止 size=100000 拖垮数据库
    return R.ok(ticketService.list(principal.userId(), principal.role(),
            status, keyword, page, Math.min(size, 100)));
}`
  }
});