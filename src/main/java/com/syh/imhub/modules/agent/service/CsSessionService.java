package com.syh.imhub.modules.agent.service;


import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.syh.imhub.common.exception.BizException;
import com.syh.imhub.common.exception.ErrorCode;
import com.syh.imhub.infra.config.KafkaConfig;
import com.syh.imhub.infra.mq.EventPublisher;
import com.syh.imhub.infra.ws.PresenceService;
import com.syh.imhub.infra.ws.WsSessionRegistry;
import com.syh.imhub.modules.agent.dto.CsSessionVO;
import com.syh.imhub.modules.agent.entity.CsSession;
import com.syh.imhub.modules.agent.mapper.CsSessionMapper;
import com.syh.imhub.modules.chat.eneity.ImConversation;
import com.syh.imhub.modules.chat.eneity.ImMessage;
import com.syh.imhub.modules.chat.mapper.ImConversationMapper;
import com.syh.imhub.modules.chat.mapper.ImMessageMapper;
import com.syh.imhub.modules.chat.service.ConversationService;
import com.syh.imhub.modules.chat.service.MessageService;
import com.syh.imhub.modules.notify.service.NotificationService;
import com.syh.imhub.modules.user.entity.ImUser;
import com.syh.imhub.modules.user.mapper.ImUserMapper;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Duration;
import java.time.LocalDateTime;
import java.util.*;

@Service
public class CsSessionService {
    // 会话状态：1 排队中，尚未被任何坐席接入
    public static final int STATUS_QUEUED = 1;
    // 会话状态：2 进行中，已有坐席接入（转接后仍是 2）
    public static final int STATUS_ACTIVE = 2;
    // 会话状态：3 已结束（客户再发消息会被 CsRequeueListener 复用同一条记录重新排队）
    public static final int STATUS_ENDED = 3;

    // 坐席在线状态服务：转接时判断目标坐席是否在线（90 秒心跳）
    private final AgentPresenceService agentPresence;
    private final CsSessionMapper sessionMapper;
    private final StringRedisTemplate redis;
    private final ImUserMapper userMapper;
    private final ImMessageMapper messageMapper;
    private final ConversationService conversationService;
    private final ImConversationMapper conversationMapper;
    private final MessageService messageService;
    private final EventPublisher eventPublisher;
    private final WsSessionRegistry registry;
    private final NotificationService notificationService;
    private final PresenceService presenceService;
    private final AgentPresenceService presence;


    public CsSessionService(AgentPresenceService agentPresenceService, CsSessionMapper sessionMapper, StringRedisTemplate redis, ImUserMapper userMapper, ImMessageMapper messageMapper, ConversationService conversationService, ImConversationMapper conversationMapper, MessageService messageService, EventPublisher eventPublisher, WsSessionRegistry registry, NotificationService notificationService, PresenceService presenceService, AgentPresenceService presence) {
        this.agentPresence = agentPresenceService;
        this.sessionMapper = sessionMapper;
        this.redis = redis;
        this.userMapper = userMapper;
        this.messageMapper = messageMapper;
        this.conversationService = conversationService;
        this.conversationMapper = conversationMapper;
        this.messageService = messageService;
        this.eventPublisher = eventPublisher;
        this.registry = registry;
        this.notificationService = notificationService;
        this.presenceService = presenceService;
        this.presence = presence;
    }

    public void heartBeat(Long agentId) {
        agentPresence.heartBeat(agentId);
    }

    public String normalizeGroup(String skillGroup) {
        //去除空格并统一小写
        return skillGroup == null || skillGroup.isBlank() ? "default" : skillGroup.trim().toLowerCase(Locale.ROOT);
    }

    private String queueKey(String skillGroup) {
        // 空值/空白统一归到 default，保证同一批未分组的会话排在同一条队列里
        return "cs:queue:" + (skillGroup == null || skillGroup.isBlank() ? "default" : skillGroup);
    }

    // 技能组登记集合键：AssignmentWorker 靠它遍历所有需要分配的排队 ZSet，Dashboard 也用它统计各队列长度
    private static final String GROUPS_KEY = "cs:queue:groups";
    private void trackGroup(String skillGroup) {
        // 技能组为空时登记 default，与 queueKey 的归一化规则保持一致
        redis.opsForSet().add(GROUPS_KEY, skillGroup == null || skillGroup.isBlank() ? "default" : skillGroup);
    }

    @Transactional
    public CsSessionVO createSession(Long userId, String skillGroup) {
        //获取该用户最近一条会话
        CsSession existing = sessionMapper.selectOne(Wrappers.<CsSession>lambdaQuery()
                .eq(CsSession::getUserId, userId)
                .orderByDesc(CsSession::getId).last("LIMIT 1"));
        // 还处在排队中或进行中：不重复建会话，直接把已有会话返回
        if (existing != null && (existing.getStatus() == STATUS_QUEUED || existing.getStatus() == STATUS_ACTIVE)) {
            // 排队中的会话要确认它还在 ZSet 里，防止重复点咨询造成「位置丢失」
            if (existing.getStatus() == STATUS_QUEUED) {
                // 按会话技能组算出排队键
                String key = queueKey(existing.getSkillGroup());
                // 顺带登记技能组，保证分配 worker 会轮询这条队列
                trackGroup(existing.getSkillGroup());
                // 队列里查不到这条会话（被 worker 弹出后分配失败或 Redis 丢数据）才补回
                if (redis.opsForZSet().score(key, String.valueOf(existing.getId())) == null) {
                    // 队列条目可能被 worker 弹出后丢失，命中已有排队会话时补回去
                    // 用当前时间做 score，保证下一轮 2 秒内就能被再次尝试分配
                    redis.opsForZSet().add(key, String.valueOf(existing.getId()), System.currentTimeMillis());
                }
            }
            // 返回已有会话（带排队位置），客户看到的位置与真实队列一致
            return toVO(existing, true);
        }
        // 首次咨询：技能组为空时用 default
        String group = skillGroup == null || skillGroup.isBlank() ? "default" : skillGroup;
        // IM 会话：客户与坐席后续在这里收发消息，是聊天能力的载体
        ImConversation conversation = new ImConversation();
        // 会话类型 3 = 客服会话，CsRequeueListener 与前端都按这个值识别
        conversation.setType(3);
        // 业务唯一键：cs:{客户id}:{8 位随机串}，避免同一客户并发创建时撞唯一索引
        conversation.setBizKey("cs:" + userId + ":" + UUID.randomUUID().toString().substring(0, 8));
        // 会话标题固定为「客服咨询」，前端会话列表直接展示
        conversation.setTitle("客服咨询");
        // 归属人记为发起咨询的客户
        conversation.setOwnerId(userId);
        // 会话状态 1 = 正常（结束后 end 会改成 3）
        conversation.setStatus(1);
        // 还没有消息，最后消息 id 先写 0
        conversation.setLastMsgId(0L);
        // 插入 IM 会话，拿到自增 id 供后面建成员和客服会话引用
        conversationMapper.insert(conversation);
        // 把客户加成会话成员，memberRole = 4 表示客户方
        conversationService.addMember(conversation.getId(), userId, 4);

        // 客服会话记录：一条记录对应客户的一次排队/服务过程
        CsSession session = new CsSession();
        // 关联刚创建的 IM 会话
        session.setConversationId(conversation.getId());
        // 记录发起咨询的客户
        session.setUserId(userId);
        // 记录技能组，决定排队 ZSet 键与自动分配时的坐席匹配
        session.setSkillGroup(group);
        // 初始状态：排队中
        session.setStatus(STATUS_QUEUED);
        // 优先级默认 0（目前没有提级入口，仅排序列使用）
        session.setPriority(0);
        // 来源渠道固定 web，后续可扩展小程序/APP
        session.setSource("web");
        // 排队开始时间，用于算等待时长和排队位置
        session.setQueuedAt(LocalDateTime.now());
        // 小结先写空串，结束时由坐席补充
        session.setSummary("");
        // 标签先写空串，结束时由坐席补充
        session.setTags("");
        // 插入客服会话，自增 id 作为 ZSet 成员
        sessionMapper.insert(session);

        // 入队：score = 当前时间，表示立即可被分配；成员是 sessionId
        redis.opsForZSet().add(queueKey(group), String.valueOf(session.getId()), System.currentTimeMillis());
        // 登记技能组，让 AssignmentWorker 知道要轮询这条队列
        trackGroup(group);
        // 在 IM 会话里发一条系统消息（type = 4），客户能看到「已进入排队」
        messageService.sendSystem(conversation.getId(), "已进入客服排队，请稍候…");
        // 给所有在线坐席推 WS 提醒，让他们在等待列表里看到新会话
        notifyAgents("CS_QUEUED", "新的客服会话", "用户 " + userName(userId) + " 正在排队", session.getId());
        // 发布 CS_QUEUED 事件到 cs.session.event，供下游统计/外部系统消费
        eventPublisher.publish(KafkaConfig.TOPIC_CS_EVENT, String.valueOf(session.getId()), "CS_QUEUED",
                Map.of("sessionId", session.getId(), "skillGroup", group, "userId", userId));
        // 返回视图，withQueue = true 会去 ZSet 取实时排队位置
        return toVO(session, true);
    }

    private void notifyAgents(String type, String title, String content, Long sessionId) {
        //找出所有在线的坐席
        List<ImUser> agents = userMapper.selectList(Wrappers.<ImUser>lambdaQuery()
                .in(ImUser::getRole, List.of("AGENT", "SUPERVISOR", "ADMIN"))
                .eq(ImUser::getStatus, 1));
        //给每个坐席发一条 WS 提醒
        for (ImUser agent : agents) {
            //只有坐席在线时才发提醒
            if(registry.isOnline(agent.getId())){
                registry.sendToUser(agent.getId(), Map.of("type", type, "data" , Map.of(
                        "sessionId", sessionId, "title", title, "content", content)));
            }
        }
    }

    private String userName(Long userId) {
        if(userId == null){
            return "系统";
        }
        //查用户拿昵称
        ImUser user = userMapper.selectById(userId);
        return user == null ? "用户" : user.getNickname();
    }

    private CsSessionVO toVO(CsSession session, boolean withQueue) {
        //查客户
        ImUser customer = userMapper.selectById(session.getUserId());
        //查坐席
        ImUser agent = session.getAgentId() != null ? userMapper.selectById(session.getAgentId()) : null;
        //取会话
        ImMessage last = messageMapper.selectLast(session.getConversationId());
        //排队默认为0
        int queuePosition = 0;
        //只有调用方要排队位置且会话正在排队时才查询
        if(withQueue && session.getStatus() != null && session.getStatus() == STATUS_QUEUED){
            //差该会话在队列中的位置
            Long rank = redis.opsForZSet().rank(queueKey(session.getSkillGroup()), String.valueOf(session.getId()));
            queuePosition = rank != null ? rank.intValue() + 1 : 0;
        }
        // 等待秒数：queued_at 为空按 0；时钟回拨导致负数时取 0
        long waitSeconds = session.getQueuedAt() == null ? 0
                : Math.max(0, Duration.between(session.getQueuedAt(), LocalDateTime.now()).toSeconds());
        //组装VO返回
        return new CsSessionVO(session.getId(), session.getConversationId(), session.getUserId(),
                customer == null ? "" : customer.getNickname(), session.getAgentId(),
                agent == null ? "" : agent.getNickname(), session.getSkillGroup(), session.getStatus(),
                session.getPriority(), session.getSource(), session.getQueuedAt(), session.getAcceptedAt(),
                session.getEndedAt(), session.getSummary(), session.getTags(), session.getSatisfaction(),
                session.getFirstResponseAt(), queuePosition,
                last == null ? null : last.getCreatedAt().atZone(java.time.ZoneId.systemDefault()).toInstant().toEpochMilli(),
                last == null ? "" : preview(last), waitSeconds);
    }



    // 生成最后一条消息的预览文案：撤回/图片/文件给占位符，系统消息原样，文本截 40 字
    // 参数 message 最后一条消息；返回预览字符串，永不为 null
    private String preview(ImMessage message) {
        //判断状态：2表示撤回，不展示原文
        if(message.getStatus() != null && message.getStatus() == 2){
            return "[消息已撤回]";
        }
        //判断类型：1文本，2图片，3文件，4系统
        return switch (message.getType() == null ? 1 : message.getType()){
            case 2 -> "[图片]";
            case 3 -> "[文件]";
            case 4 -> message.getContent();
            // 文本消息：null 当空串，超过 40 字截断
            default -> message.getContent() == null ? ""
                    : message.getContent().substring(0, Math.min(40, message.getContent().length()));
        };
    }


    public Map<String, Object> queueSession(Long sessionId) {
        //读会话，不存在直接404
        CsSession session = require(sessionId);
        //查改会话的位置
        Long rank = redis.opsForZSet().rank(queueKey(session.getSkillGroup()), String.valueOf(sessionId));
        // rank 从 0 开始；不在队列里时位置显示 0
        int position = rank == null ? 0 : rank.intValue() + 1;
        // 返回排队信息，预计等待 = 位置 × 45 秒
        return Map.of("sessionId", sessionId, "status", session.getStatus(),
                "position", position, "estimatedWaitSeconds", position * 45);
    }

    private CsSession require(Long sessionId) {
        CsSession session = sessionMapper.selectById(sessionId);
        if(session == null){
            throw BizException.of(ErrorCode.NOT_FOUND, "会话不存在");
        }
        return session;
    }

    public List<CsSessionVO> pending() {
        //查询所有状态为排队的会话，priority降序，queuedAt升序
        List<CsSession> sessions = sessionMapper.selectList(Wrappers.<CsSession>lambdaQuery()
                .eq(CsSession::getStatus, STATUS_QUEUED)
                .orderByDesc(CsSession::getPriority)
                .orderByAsc(CsSession::getQueuedAt));
        //返回会话VO列表
        return sessions.stream().map(session -> toVO(session, true)).toList();
    }

    @Transactional
    public CsSessionVO acceptSession(Long sessionId, Long agentId) {
        //读会话，不存在直接404
        CsSession session = require(sessionId);
        //判断会话状态，不是排队中则报错
        if(session.getStatus() != STATUS_QUEUED){
            throw BizException.of(ErrorCode.SESSION_TAKEN, "该会话已被接入或已结束");
        }
        //查询坐席信息，用于查询会话收否到达上限
        ImUser agent = userMapper.selectById(agentId);
        //上限默认为5,坐席没配 maxSessions 时用默认值
        int max = agent == null || agent.getMaxSessions() == null ? 5 : agent.getMaxSessions();
        //判断会话是否超过坐席最大会话数
        if(sessionMapper.countActiveByAgent(agentId) >= max){
            throw BizException.of(ErrorCode.CONFLICT, "你手上的会话已达上限（" + max + "），请先结束部分会话");
        }
        //CAS抢单：只有当会话的agent_id 为空时，才将 agent_id 更新为指定的 agentId
        int updated = sessionMapper.acceptCas(sessionId, agentId);
        // 影响行数 0 说明刚被别人抢走或状态已变，这里不再重试，直接告知前端
        if(updated == 0){
            throw BizException.of(ErrorCode.CONFLICT);
        }
        //抢到了，从队列里移除
        redis.opsForZSet().remove(queueKey(session.getSkillGroup()), String.valueOf(sessionId));
        conversationService.addMember(session.getConversationId(), agentId, 3);
        // 在会话里发系统消息，告知客户坐席已接入
        messageService.sendSystem(session.getConversationId(), "客服 " + userName(agentId) + " 已接入");
        // WS 推给客户：接入成功，前端切到聊天界面
        registry.sendToUser(session.getUserId(), Map.of("type", "CS_ACCEPTED", "data", Map.of(
                "sessionId", sessionId,
                "agentId", agentId,
                "agentName", userName(agentId))));
        // 站内信持久化通知客户（WS 不在线时也能看到）
        notificationService.push(session.getUserId(), "CS_ACCEPTED", "客服已接入",
                "客服 " + userName(agentId) + " 已接入你的咨询", sessionId);
        // 发布 CS_ACCEPTED 事件
        eventPublisher.publish(KafkaConfig.TOPIC_CS_EVENT, String.valueOf(sessionId), "CS_ACCEPTED",
                Map.of("sessionId", sessionId, "agentId", agentId));
        // 重新读库拼 VO（accepted_at 是数据库 NOW() 写的，必须回查）
        return toVO(require(sessionId), true);
    }

    @Transactional
    public CsSessionVO transferSession(Long sessionId, Long operatorId, Long targetAgentId) {
        CsSession session = require(sessionId);
        //判断会话状态
        if(session.getStatus() != STATUS_ACTIVE){
            throw BizException.of(ErrorCode.CONFLICT, "只有进行中的会话可以转接");
        }
        //判断该会话是否属于当前操作员
        requireOwnership(session, operatorId);
        //查目标坐席是否存在
        ImUser targetAgent = userMapper.selectById(targetAgentId);
        if(targetAgent == null){
            throw BizException.of(ErrorCode.NOT_FOUND, "目标坐席不存在");
        }
        // 只有客服角色可以接手，普通用户/管理员没有客服工作台
        if(!"AGENT".equals(targetAgent.getRole()) && !"SUPERVISOR".equals(targetAgent.getRole())
                && !"ADMIN".equals(targetAgent.getRole())){
            throw BizException.of(ErrorCode.PARAM_INVALID, "只能转接给客服、主管或管理员");
        }
        //目标坐席必须在线
        if(!presence.isOnline(targetAgentId)){
            throw BizException.of(ErrorCode.CONFLICT, "目标坐席不在线");
        }
        //更新客服会话信息
        CsSession update = new CsSession();
        update.setId(sessionId);
        update.setAgentId(targetAgentId);
        update.setStatus(STATUS_ACTIVE);
        update.setAcceptedAt(LocalDateTime.now());
        sessionMapper.updateById(update);
        // 原坐席存在且不是目标坐席时，把他从 IM 会话成员里移除（写 left_at）
        if (session.getAgentId() != null && !Objects.equals(session.getAgentId(), targetAgentId)) {
            // 旧坐席退出会话，之后收不到该会话的消息
            conversationService.leave(session.getConversationId(), session.getAgentId());
        }
        // 目标坐席加入 IM 会话成员，角色 3 = 客服坐席
        conversationService.addMember(session.getConversationId(), targetAgentId, 3);
        //系统消息：转接通知
        messageService.sendSystem(session.getConversationId(), "会话已转接给 " + targetAgent.getNickname());
        // WS 通知目标坐席：有新会话转给你
        registry.sendToUser(targetAgentId, Map.of("type", "CS_TRANSFER", "data", Map.of(
                "sessionId", sessionId, "conversationId", session.getConversationId())));
        // WS 通知客户：换坐席了，带上新坐席昵称
        registry.sendToUser(session.getUserId(), Map.of("type", "CS_TRANSFER", "data", Map.of(
                "sessionId", sessionId, "agentName", targetAgent.getNickname())));
        // 站内信持久化给目标坐席，避免他 WS 不在线时漏掉
        notificationService.push(targetAgentId, "CS_TRANSFER", "收到转接会话",
                "用户 " + userName(session.getUserId()) + " 的会话已转接给你", sessionId);
        // 发布 CS_TRANSFER 事件，payload 记录操作人与目标坐席
        eventPublisher.publish(KafkaConfig.TOPIC_CS_EVENT, String.valueOf(sessionId), "CS_TRANSFER",
                Map.of("sessionId", sessionId, "from", operatorId, "to", targetAgentId));
        // 回查最新会话状态返回
        return toVO(require(sessionId), true);
    }

    private void requireOwnership(CsSession session, Long operatorId) {
        if(Objects.equals(session.getAgentId(), operatorId)){
            return;
        }
        //其余情况下判断操作人是否是admin或SUPERVISOR
        ImUser operator = userMapper.selectById(operatorId);
        String role = operator == null ? "USER" : operator.getRole();
        if(!"ADMIN".equals(role) && !"SUPERVISOR".equals(role)){
            throw BizException.of(ErrorCode.CONFLICT, "无权限操作");
        }
    }

    @Transactional
    public CsSessionVO endSession(Long sessionId, Long agentId, String summary, String tags, String closeReason) {
        CsSession session = require(sessionId);
        //判断会话状态
        if(session.getStatus() == STATUS_ENDED){
            return toVO(session, true);
        }
        //只有归属坐席本人或主管/管理员能结束
        requireOwnership(session, agentId);
        //更新客服会话信息
        CsSession update = new CsSession();
        update.setId(sessionId);
        update.setStatus(STATUS_ENDED);
        update.setSummary(summary == null ? "" : summary);
        update.setTags(tags == null ? "" : tags);
        update.setCloseReason(closeReason == null ? "坐席结束会话" : closeReason);
        update.setEndedAt(LocalDateTime.now());
        sessionMapper.updateById(update);

        //更新IM会话
        ImConversation conversation = new ImConversation();
        conversation.setId(session.getConversationId());
        conversation.setStatus(3);
        conversationMapper.updateById(conversation);

        // 结束会话后把归属坐席移出 IM 会话，避免会话已结束后双方还能继续收发消息
        if (session.getAgentId() != null) {
            conversationService.leave(session.getConversationId(), session.getAgentId());
        }

        //会话内系统消息：会话结束
        messageService.sendSystem(session.getConversationId(), "会话已结束");
        // WS 推给客户，satisfactionPending 提示前端弹出评价框
        registry.sendToUser(session.getUserId(), Map.of("type", "CS_ENDED", "data", Map.of(
                "sessionId", sessionId, "satisfactionPending", true)));
        // 发布 CS_ENDED 事件
        eventPublisher.publish(KafkaConfig.TOPIC_CS_EVENT, String.valueOf(sessionId), "CS_ENDED",
                Map.of("sessionId", sessionId, "agentId", agentId));
        // 回查最新状态返回
        return toVO(require(sessionId), true);
    }

    @Transactional
    public void rateSession(Long sessionId, Long userId, int stars) {
        CsSession session = require(sessionId);
        //会话不属于当前用户就不能评价
        if(!Objects.equals(session.getUserId(), userId)){
            throw BizException.of(ErrorCode.CONFLICT, "无权限评价");
        }
        // 只有已结束会话才能评价，避免排队中/进行中被刷评分
        if(session.getStatus() != STATUS_ENDED){
            throw BizException.of(ErrorCode.CONFLICT, "会话结束后才能评价");
        }
        // 已经评价过就不允许覆盖，保证满意度统计口径稳定
        if(session.getSatisfaction() != null){
            throw BizException.of(ErrorCode.CONFLICT, "该会话已评价");
        }
        //stars 必须在 1-5 之间
        if(stars < 1 || stars > 5){
            throw BizException.of(ErrorCode.CONFLICT, "评分必须在 1-5 之间");
        }
        //更新会话评分
        CsSession update = new CsSession();
        update.setId(sessionId);
        update.setSatisfaction(stars);
        sessionMapper.updateById(update);
        //会话有归属坐席时，通知坐席
        if(session.getAgentId() != null){
            notificationService.push(session.getAgentId(), "CS_RATED", "收到服务评价",
                    "用户对本次服务打了 " + stars + " 星", sessionId);
        }
        //发布 CS_RATED 事件
        eventPublisher.publish(KafkaConfig.TOPIC_CS_EVENT, String.valueOf(sessionId), "CS_RATED",
                Map.of("sessionId", sessionId,  "stars", stars));
    }

    public List<CsSessionVO> mySessions(Long agentId) {
        return sessionMapper.selectActiveByAgent(agentId)
                .stream()
                .map(s -> toVO(s, false)).toList();
    }

    public List<CsSessionVO> mySessionsAsUser(Long userId) {
        return sessionMapper.selectList(Wrappers.<CsSession>lambdaQuery()
                .eq(CsSession::getUserId, userId)
                .orderByDesc(CsSession::getId)
                //返回最近20条记录
                .last("limit 20"))
                .stream()
                .map(s -> toVO(s, true)).toList();
    }

    @Transactional
    public void agentOnline(Long agentId, boolean online) {
        //上线
        if(online){
            // 标记在线
            presence.markOnline(agentId);
            return;
        }
        //下线
        presence.markOffline(agentId);
        // 下线时把手里正在服务的客户放回队列，交给其他在线坐席
        releaseSessions(agentId);
    }

    @Transactional
    public void releaseSessions(Long agentId) {
        // 查出该坐席所有 status = 2（进行中）的会话
        List<CsSession> active = sessionMapper.selectList(Wrappers.<CsSession>lambdaQuery()
                .eq(CsSession::getAgentId, agentId)
                .eq(CsSession::getStatus, STATUS_ACTIVE));
        // 逐条重新入队，客户会在 IM 里看到「客服已离线」提示
        for (CsSession session : active) {
            // 先把原坐席从 IM 会话成员中移除，否则他离线后仍能收消息/发消息，
            // 新坐席接入后一个会话里会出现两个客服成员。
            conversationService.leave(session.getConversationId(), agentId);
            // 清空坐席并重新入队，等待其他坐席接手或原坐席重连后再抢
            requeue(session, "客服已离线，正在为你重新分配客服…");
        }
    }

    @Transactional
    public void requeue(CsSession session, String systemText) {
        // 统一时间基准，queued_at 用它，保证位置与预计等待都从这一刻算
        LocalDateTime now = LocalDateTime.now();
        // 用 lambdaUpdate 而不是 updateById：只有显式 set 才能把 agentId 等字段置回 null
        sessionMapper.update(null, Wrappers.<CsSession>lambdaUpdate()
                .eq(CsSession::getId, session.getId())
                .set(CsSession::getStatus, STATUS_QUEUED)
                .set(CsSession::getAgentId, null)
                .set(CsSession::getQueuedAt, now)
                .set(CsSession::getAcceptedAt, null)
                .set(CsSession::getEndedAt, null)
                .set(CsSession::getFirstResponseAt, null)
                .set(CsSession::getCloseReason, "")
                .set(CsSession::getSummary, "")
                .set(CsSession::getSatisfaction, null));

        // 只构造 id + status 的增量对象，避免整行覆盖
        ImConversation conversation = new ImConversation();
        // 指定要更新的 IM 会话
        conversation.setId(session.getConversationId());
        // 状态恢复为 1（正常），客户可以继续发消息
        conversation.setStatus(1);
        // 按 id 更新，其余字段不动
        conversationMapper.updateById(conversation);

        // 重新入队：score = now，下一轮分配（2 秒内）就能被抢
        redis.opsForZSet().add(queueKey(session.getSkillGroup()), String.valueOf(session.getId()),
                System.currentTimeMillis());
        // 登记技能组，保证该队列会被 worker 轮询
        trackGroup(session.getSkillGroup());
        // 给客户发系统提示（首次咨询/重新咨询文案由调用方传入）
        messageService.sendSystem(session.getConversationId(), systemText);

        // 入队后立刻查 rank，把实时位置告诉客户
        Long rank = redis.opsForZSet().rank(queueKey(session.getSkillGroup()), String.valueOf(session.getId()));
        // rank 从 0 开始，展示位置要 +1；查不到时按第 1 位兜底
        int position = rank == null ? 1 : rank.intValue() + 1;
        // 推给客户的数据体：会话、IM 会话、排队位置、客户昵称
        Map<String, Object> payload = Map.of(
                "sessionId", session.getId(),
                "conversationId", session.getConversationId(),
                "position", position,
                "userName", userName(session.getUserId()));
        // WS 实时推排队消息给客户，前端据此刷新「前面还有 N 位」
        registry.sendToUser(session.getUserId(), Map.of("type", "CS_QUEUED", "data", payload));
        // 再提醒一遍在线坐席有新会话排队
        notifyAgents("CS_QUEUED", "新的客服会话", "用户 " + userName(session.getUserId()) + " 正在排队", session.getId());
        // 发布 CS_REQUEUED 事件，区分「新建排队」与「重排」
        eventPublisher.publish(KafkaConfig.TOPIC_CS_EVENT, String.valueOf(session.getId()), "CS_REQUEUED",
                Map.of("sessionId", session.getId(), "userId", session.getUserId()));
    }

    public Map<String, Object> agentStats(Long agentId) {
        //当前进行的会话列表
        List<CsSessionVO> active = mySessions(agentId);
        // 今日接入的会话数
        int todayAccepted = 0;
        // 首次响应秒数累计
        long responseSum = 0;
        // 参与平均的响应样本数
        int responseCount = 0;
        // 评分累计
        int ratingSum = 0;
        // 参与平均的评分样本数
        int ratingCount = 0;
        // 查该坐席今天排队时间在 0 点之后的全部会话（统计口径按 queued_at）
        List<CsSession> today = sessionMapper.selectList(Wrappers.<CsSession>lambdaQuery()
                .eq(CsSession::getAgentId, agentId)
                .ge(CsSession::getQueuedAt, LocalDateTime.now().toLocalDate().atStartOfDay()));
        // 逐条累加今日指标
        for (CsSession s : today) {
            // 今日会话数 +1
            todayAccepted++;
            // 首次响应时间与接入时间都存在时才能算响应时长
            if (s.getFirstResponseAt() != null && s.getAcceptedAt() != null) {
                // 累计「接入 → 首次回复」的秒数
                responseSum += Duration.between(s.getAcceptedAt(), s.getFirstResponseAt()).toSeconds();
                // 样本数 +1
                responseCount++;
            }
            // 有评分才纳入满意度平均
            if (s.getSatisfaction() != null) {
                // 累计星级
                ratingSum += s.getSatisfaction();
                // 评分样本数 +1
                ratingCount++;
            }
        }
        // 组装指标：平均响应秒数为整数除法，平均满意度保留小数
        return Map.of("activeSessions", active.size(), "todaySessions", todayAccepted,
                "avgFirstResponseSeconds", responseCount == 0 ? 0 : responseSum / responseCount,
                "avgSatisfaction", ratingCount == 0 ? 0 : (double) ratingSum / ratingCount,
                "online", presence.isOnline(agentId));
    }

    public void heartbeat(Long agentId) {
        presence.heartBeat(agentId);
    }

    public void agentDisconnected(Long userId) {
        // 断连不立即释放：保留 90 秒心跳宽限期，重连后自动恢复；
        // 超过宽限期仍未重连的坐席由 AgentPresenceSweeper 统一释放会话。
    }

    /**
     * 自动分配：从 Redis 队列取一个会话，挑选负载最低的在线坐席，CAS 抢单。
     */
    // 自动分配单条会话：筛同技能组在线坐席 → 按负载升序 → 逐个 CAS，全失败则 10 秒后重试
    // 参数 sessionId 会话 id；无返回值，异常向上抛给 AssignmentWorker 记账
    public void tryAssign(Long sessionId) {
        // 直接 selectById（不走 require），会话状态不对时安静返回，不抛异常
        CsSession session = sessionMapper.selectById(sessionId);
        // 会话不存在或已被接走/已结束，什么都不做
        if (session == null || session.getStatus() != STATUS_QUEUED) {
            // 状态已变（被抢/已结束），本轮不分配，也不抛异常打扰 worker
            return;
        }
        // 候选坐席来源：同技能组的 AGENT / SUPERVISOR，且用户状态为 1（正常）
        List<ImUser> agents = userMapper.selectList(Wrappers.<ImUser>lambdaQuery()
                .in(ImUser::getRole, List.of("AGENT", "SUPERVISOR"))
                .eq(ImUser::getStatus, 1)
                .eq(ImUser::getSkillGroup, session.getSkillGroup()));

        // 过滤后的候选坐席列表
        List<ImUser> candidates = new ArrayList<>();
        // 逐个检查在线状态与负载上限
        for (ImUser agent : agents) {
            // 心跳过期的坐席不参与分配（90 秒内无心跳视为离线）
            if (!presence.isOnline(agent.getId())) {
                // continue 到下一个坐席，连负载都不用查
                continue;
            }
            // 该坐席当前进行中的会话数
            int load = sessionMapper.countActiveByAgent(agent.getId());
            // 未达到 maxSessions（默认 5）上限才可能接单
            if (load < (agent.getMaxSessions() == null ? 5 : agent.getMaxSessions())) {
                // 负载未达上限，纳入候选池
                candidates.add(agent);
            }
        }
        // 按当前负载升序排列，负载最低的坐席优先接；这里会再查一次库，保证排序用的是最新负载
        candidates.sort(Comparator.comparingInt(a -> sessionMapper.countActiveByAgent(a.getId())));
        // 依次尝试抢单：CAS 保证同一条会话最终只有一个坐席成功
        for (ImUser candidate : candidates) {
            // 条件 UPDATE，返回 1 表示这个坐席抢到了
            int updated = sessionMapper.acceptCas(sessionId, candidate.getId());
            // 抢到了才做后续的入会、通知、发事件
            if (updated == 1) {
                // 从排队 ZSet 移除（worker 已 pop 过，这里兜底清理）
                redis.opsForZSet().remove(queueKey(session.getSkillGroup()), String.valueOf(sessionId));
                // 坐席加入 IM 会话成员（角色 3）
                conversationService.addMember(session.getConversationId(), candidate.getId(), 3);
                // 会话内系统消息告知客户谁接入了
                messageService.sendSystem(session.getConversationId(), "客服 " + candidate.getNickname() + " 已接入");
                // WS 通知客户：已分配坐席（带坐席昵称）
                registry.sendToUser(session.getUserId(), Map.of("type", "CS_ACCEPTED", "data", Map.of(
                        "sessionId", sessionId, "agentId", candidate.getId(), "agentName", candidate.getNickname())));
                // WS 通知坐席：自动分配给他一个会话，前端弹提醒
                registry.sendToUser(candidate.getId(), Map.of("type", "CS_ASSIGNED", "data", Map.of(
                        "sessionId", sessionId, "conversationId", session.getConversationId())));
                // 站内信持久化给坐席
                notificationService.push(candidate.getId(), "CS_ASSIGNED", "自动分配新会话",
                        "用户 " + userName(session.getUserId()) + " 的会话已分配给你", sessionId);
                // 发布 CS_ASSIGNED 事件（与人工接入的 CS_ACCEPTED 区分）
                eventPublisher.publish(KafkaConfig.TOPIC_CS_EVENT, String.valueOf(sessionId), "CS_ASSIGNED",
                        Map.of("sessionId", sessionId, "agentId", candidate.getId()));
                // 分配完成，本轮结束
                return;
            }
        }
        // 没人接：放回队列，10 秒后再试
        // score 设为 now + 10s，AssignmentWorker 下轮取到时会判断未到期而继续等待
        redis.opsForZSet().add(queueKey(session.getSkillGroup()), String.valueOf(sessionId),
                System.currentTimeMillis() + 10_000);
    }
}
