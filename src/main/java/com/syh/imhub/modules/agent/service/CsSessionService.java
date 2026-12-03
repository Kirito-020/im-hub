package com.syh.imhub.modules.agent.service;


import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.syh.imhub.common.exception.BizException;
import com.syh.imhub.common.exception.ErrorCode;
import com.syh.imhub.infra.config.KafkaConfig;
import com.syh.imhub.infra.mq.EventPublisher;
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
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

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





    public CsSessionService(AgentPresenceService agentPresenceService, CsSessionMapper sessionMapper, StringRedisTemplate redis, ImUserMapper userMapper, ImMessageMapper messageMapper, ConversationService conversationService, ImConversationMapper conversationMapper, MessageService messageService, EventPublisher eventPublisher, WsSessionRegistry registry, NotificationService notificationService) {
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
            throw BizException.of(ErrorCode.CONFLICT, "你手上的会话已达上限（\" + max + \"），请先结束部分会话");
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
}
