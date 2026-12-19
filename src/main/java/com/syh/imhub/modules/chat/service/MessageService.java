package com.syh.imhub.modules.chat.service;

import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.syh.imhub.common.exception.BizException;
import com.syh.imhub.common.exception.ErrorCode;
import com.syh.imhub.infra.config.KafkaConfig;
import com.syh.imhub.infra.mq.DispatchPayload;
import com.syh.imhub.infra.mq.EventPublisher;
import com.syh.imhub.infra.ws.WsSessionRegistry;
import com.syh.imhub.modules.admin.service.SensitiveWordService;
import com.syh.imhub.modules.chat.dto.MessageVO;
import com.syh.imhub.modules.chat.dto.SendMessageReq;
import com.syh.imhub.modules.chat.eneity.ImConversation;
import com.syh.imhub.modules.chat.eneity.ImConversationMember;
import com.syh.imhub.modules.chat.eneity.ImMessage;
import com.syh.imhub.modules.chat.event.CustomerMessageEvent;
import com.syh.imhub.modules.chat.mapper.ImConversationMapper;
import com.syh.imhub.modules.chat.mapper.ImConversationMemberMapper;
import com.syh.imhub.modules.chat.mapper.ImMessageMapper;
import com.syh.imhub.modules.user.entity.ImUser;
import com.syh.imhub.modules.user.mapper.ImUserMapper;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.time.Duration;
import java.time.LocalDateTime;
import java.util.*;
import java.util.stream.Collectors;

@Service
public class MessageService {

    // 撤回窗口：只允许撤回 2 分钟内发送的消息，与前端提示文案保持一致
    private static final Duration RECALL_WINDOW = Duration.ofMinutes(2);


    private final ConversationService conversationService;
    private final StringRedisTemplate redis;
    private final int msgPer10s;
    private final ImMessageMapper messageMapper;
    private final ImUserMapper userMapper;
    private final SensitiveWordService sensitiveWordService;
    private final ObjectMapper objectMapper;
    private final ImConversationMapper conversationMapper;
    private final ImConversationMemberMapper memberMapper;
    private final EventPublisher eventPublisher;
    private final ApplicationEventPublisher applicationEventPublisher;
    private final WsSessionRegistry registry;
    private final UnreadService unreadService;


    public MessageService(ConversationService conversationService, StringRedisTemplate redis,
                          @Value("${im.rate-limit.msg-per-10s:10}") int msgPer10s, ImMessageMapper messageMapper, ImUserMapper userMapper,
                          SensitiveWordService sensitiveWordService, ObjectMapper objectMapper,
                          ImConversationMapper conversationMapper, ImConversationMemberMapper memberMapper,
                          EventPublisher eventPublisher, ApplicationEventPublisher applicationEventPublisher,
                          WsSessionRegistry registry, UnreadService unreadService) {
        this.conversationService = conversationService;
        this.redis = redis;
        this.msgPer10s = msgPer10s;
        this.messageMapper = messageMapper;
        this.userMapper = userMapper;
        this.sensitiveWordService = sensitiveWordService;
        this.objectMapper = objectMapper;
        this.conversationMapper = conversationMapper;
        this.memberMapper = memberMapper;
        this.eventPublisher = eventPublisher;
        this.applicationEventPublisher = applicationEventPublisher;
        this.registry = registry;
        this.unreadService = unreadService;
    }

    @Transactional
    public MessageVO sendMessage(Long conversationId, Long senderId, SendMessageReq req) {
        //成员校验
        conversationService.requireMember(conversationId, senderId);
        //type=4是系统信息，只允许服务端发送
        if (req.type()!=null && req.type() == 4) {
            throw BizException.of(ErrorCode.PARAM_INVALID,"系统信息只允许服务端发送");
        }
        //频率限制，避免刷屏
        String ratekey = "im:rate:msg:"+senderId;
        //自增
        Long count = redis.opsForValue().increment(ratekey);
        //设置过期时间
        if(count != null && count == 1L){
            redis.expire(ratekey, Duration.ofSeconds(10));
        }
        if(count != null && count > msgPer10s){
            throw BizException.of(ErrorCode.RATE_LIMITED,"发送消息过快，请稍后再试");
        }
        //查看该信息是否已存在
        ImMessage existing = messageMapper.selectOne(Wrappers.<ImMessage>lambdaQuery()
                .eq(ImMessage::getClientMsgId, req.clientMsgId())
                .eq(ImMessage::getSenderId, senderId));
        //如果存在则返回旧信息
        if (existing != null) {
            // 取旧信息的发送者
            Map<Long, ImUser> users = userOf(List.of(existing));//传list数组是为了方便方法复用
            return conversationService.toMessageVO(existing,users);
        }

        //修饰内容
        String content = req.content() == null ? "": req.content().trim();
        //敏感词过滤
        SensitiveWordService.FilterResult filtered = sensitiveWordService.filter(content);
        //命中拦截词直接拒绝发送
        if (filtered.blocked()) {
            throw BizException.of(ErrorCode.SENSITIVE_BLOCKED,"消息内容包含敏感词，发送失败");
        }
        content = filtered.text();
        //类型缺少默认1（文本）
        int type = req.type() == null ? 1 : req.type();
        //extra缺少默认Map
        Map<String, Object> extra = req.extra() == null ? Map.of() : req.extra();
        //文本消息必须带内容
        if (type == 1 && content.isBlank()) {
            throw BizException.of(ErrorCode.PARAM_INVALID,"消息内容不能为空");
        }
        //非文本消息必须带合法附件地址
        if(type !=1){
            String url = String.valueOf(extra.getOrDefault("url", ""));
            // 只允许站内 /uploads/ 相对路径，挡住 http(s)、file: 等外链与目录穿越
            if(!url.matches("^/uploads/[A-Za-z0-9/_.\\-]+$")){
                throw BizException.of(ErrorCode.PARAM_INVALID,"附件地址不合法");
            }
        }
        long seq = nextSeq(conversationId);
        //保存消息
        ImMessage message = new ImMessage();
        message.setConversationId(conversationId);
        message.setSeq(seq);
        message.setSenderId(senderId);
        message.setClientMsgId(req.clientMsgId());
        message.setType(type);
        message.setContent(content);
        message.setExtra(extra.isEmpty() ? null : toJson(extra));
        message.setStatus(1);
        message.setCreatedAt(LocalDateTime.now());
        //保存
        try {
            messageMapper.insert(message);
        //唯一键冲突：并发重发，进入回查分支
        } catch (DuplicateKeyException e) {
            // 并发同 clientMsgId：唯一键兜底，回查并返回已有消息
            ImMessage duplicated = messageMapper.selectOne(Wrappers.<ImMessage>lambdaQuery()
                    // 同一发送者
                    .eq(ImMessage::getSenderId, senderId)
                    // 同一条客户端消息 ID
                    .eq(ImMessage::getClientMsgId, req.clientMsgId()));
            // 查到了就按幂等返回已有消息
            if (duplicated != null) {
                // 转 VO，顺带补发送者信息
                return conversationService.toMessageVO(duplicated, userOf(List.of(duplicated)));
            }
            // 撞了唯一键却查不到，按冲突让前端重试
            throw BizException.of(ErrorCode.CONFLICT, "消息发送冲突，请重试");
        }
        //回写会话：lastmessage_id和lastmessage_at更新
        ImConversation conversation = new ImConversation();
        conversation.setId(conversationId);
        conversation.setLastMsgId(message.getId());
        conversation.setLastMsgAt(message.getCreatedAt());
        //更新会话
        conversationMapper.updateById(conversation);
        //查发送者在该会话的成员记录，起边推进已读位置
        ImConversationMember senderMember = memberMapper.selectOne(Wrappers.<ImConversationMember>lambdaQuery()
                .eq(ImConversationMember::getConversationId, conversationId)
                .eq(ImConversationMember::getUserId, senderId));
        //更新成员已读位置记录
        if(senderMember != null){
            ImConversationMember member = new ImConversationMember();
            member.setId(senderMember.getId());
            member.setReadSeq(seq);
            memberMapper.updateById(member);
        }
        //取发送者信息用于组装 VO
        Map<Long, ImUser> users = userOf(List.of(message));
        //生成vo,同时作为Kafka与Ws的payload
        MessageVO vo = conversationService.toMessageVO(message, users);
        //去会话成员id作为广播目标
        List<Long> memberIds = conversationService.memberIds(conversationId);

        //投dispatch topic
        eventPublisher.publish(KafkaConfig.TOPIC_DISPATCH, String.valueOf(conversationId), "IM_MESSAGE_CREATED",
                new DispatchPayload("MSG",conversationId,memberIds,vo));
        //投side_effect topic
        eventPublisher.publish(KafkaConfig.TOPIC_SIDE_EFFECT, String.valueOf(conversationId), "IM_MESSAGE_CREATED",
                new DispatchPayload("MSG",conversationId,memberIds,vo));

        //发布进程内事件
        applicationEventPublisher.publishEvent(new CustomerMessageEvent(conversationId, senderId, message.getId()));
        // 事务提交后再推 WS，避免前端收到消息却查不到，回滚时也不会误推
        afterCommit(() -> registry.sendToUsers(memberIds, Map.of(
                // 本实例的连接直接推；其它实例的连接由 Kafka 消费者补推
                "type", "MSG", "conversationId", conversationId, "data", vo)));
        return vo;
    }

    private void afterCommit(Runnable action) {
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    action.run();
                }
            });
        }else {
            action.run();
        }
    }

    private String toJson(Object value) {
        //交给json序列化
        try {
            return objectMapper.writeValueAsString(value);
        } catch (Exception e) {
            throw BizException.of(ErrorCode.PARAM_INVALID, "消息扩展字段不合法" );
        }
    }

    private long nextSeq(Long conversationId) {
        String key = "im:seq:" + conversationId;
        // 以数据库最大 seq 为下限：Redis 里可能是旧版本/另一个实例留下的过期值，
        // 直接 INCR 会生成已存在的 seq，触发 uk_conv_seq 冲突。
        long max = messageMapper.selectMaxSeq(conversationId);
        String cached = redis.opsForValue().get(key);
        if (cached == null || parseLong(cached) < max) {
            redis.opsForValue().set(key, String.valueOf(max));
        }
        //redis自增
        Long seq = redis.opsForValue().increment(key);
        //Redis 不可用时降级：取库内最大值 + 1
        if(seq == null){
            return messageMapper.selectMaxSeq(conversationId) + 1;
        }
        return seq;
    }

    private long parseLong(String value) {
        try {
            return Long.parseLong(value);
        } catch (NumberFormatException e) {
            return -1;
        }
    }

    private Map<Long, ImUser> userOf(List<ImMessage> messages) {
        // 获取发送者Id,筛掉ID：0是系统信息
        Set<Long> ids = messages.stream().map(ImMessage::getSenderId).filter(id -> id != null && id > 0)
                .collect(Collectors.toSet());
        //判空
        if (ids.isEmpty()) {
            return Map.of();
        }
        //一次查完
        return userMapper.selectBatchIds(ids).stream().collect(Collectors.toMap(ImUser::getId, u -> u));
    }

    public List<MessageVO> historyMessages(Long conversationId, Long userId, Long beforeSeq, int size) {
        //会话成员校验
        conversationService.requireMember(conversationId, userId);
        // 夹住单页上限，防止 size 传太大把数据库拖垮
        int limit = Math.min(Math.max(size, 1), 100);
        var wrapper = Wrappers.<ImMessage>lambdaQuery()
                // 限定会话
                .eq(ImMessage::getConversationId, conversationId)
                // 倒序，配合 LIMIT 才能拿到最新一页
                .orderByDesc(ImMessage::getSeq)
                // limit 已夹到安全区间，可直接拼进 SQL
                .last("LIMIT " + limit);
        // 只有传了有效游标才追加 seq < beforeSeq，否则就是第一页
        if (beforeSeq != null && beforeSeq > 0) {
            // 严格小于，避免把游标那条消息重复返回
            wrapper.lt(ImMessage::getSeq, beforeSeq);
        }
        // 查询结果拷贝成可变列表
        List<ImMessage> rows = new ArrayList<>(messageMapper.selectList(wrapper));
        // 倒序结果翻成正序，前端按数组顺序直接渲染
        rows.sort((a, b) -> Long.compare(a.getSeq(), b.getSeq()));
        // 批量取发送者信息
        Map<Long, ImUser> users = userOf(rows);
        // 逐条转 VO 返回
        return rows.stream().map(m -> conversationService.toMessageVO(m, users)).toList();
    }

    public Map<Long, List<MessageVO>> syncMessages(String items, Long userId) {
        // 用 LinkedHashMap 保留请求里的会话顺序
        Map<Long, List<MessageVO>> result = new LinkedHashMap<>();
        // 没有增量参数就返回空结果，不查库
        if (items == null || items.isBlank()) {
            // 早退
            return result;
        }
        // 逐个会话处理，单个会话出错不影响其它会话
        for (String item : items.split(",")) {
            // 按冒号切成 conversationId 与 lastSeq 两段
            String[] parts = item.split(":");
            // 段数不对说明格式非法，跳过该分段
            if (parts.length != 2) {
                // 跳过
                continue;
            }
            // 会话 ID，与下面的 lastSeq 一起在 try 内解析，失败就整段跳过
            Long conversationId;
            // 本地已有的最大 seq
            long lastSeq;
            // 解析这一段，格式不合法会在 catch 里被跳过
            try {
                // 会话 ID
                conversationId = Long.valueOf(parts[0].trim());
                // 只拉取比本地更新的消息
                lastSeq = Long.parseLong(parts[1].trim());
                // 数字解析失败：跳过本段，不中断其它会话的同步
            } catch (NumberFormatException e) {
                // 非法数字直接忽略该分段，不影响其它会话同步
                continue;
            }
            // 每个会话都单独校验成员身份，防止用 items 探测别人的会话
            conversationService.requireMember(conversationId, userId);
            // 查该会话 seq 大于 lastSeq 的消息
            List<ImMessage> rows = messageMapper.selectList(Wrappers.<ImMessage>lambdaQuery()
                    // 限定会话
                    .eq(ImMessage::getConversationId, conversationId)
                    // 只要本地还没有的新消息
                    .gt(ImMessage::getSeq, lastSeq)
                    // 升序，前端按顺序追加
                    .orderByAsc(ImMessage::getSeq)
                    // 单会话最多补 200 条，剩余部分等下次同步
                    .last("LIMIT 200"));
            // 批量取发送者
            Map<Long, ImUser> users = userOf(rows);
            // 转 VO 后按会话放进结果集
            result.put(conversationId, rows.stream().map(m -> conversationService.toMessageVO(m, users)).toList());
        }
        // 返回按请求顺序排列的会话到消息列表的映射
        return result;
    }

    @Transactional
    public void recallMessage(Long messageId, Long userId) {
        //获取消息
        ImMessage message = messageMapper.selectById(messageId);
        if (message == null) {
            throw BizException.of(ErrorCode.NOT_FOUND, "消息不存在");
        }
        //校验成员还在该会话
        conversationService.requireMember(message.getConversationId(), userId);
        //只允许撤回自己的信息
        if(!Objects.equals(message.getSenderId(), userId)){
            throw BizException.of(ErrorCode.FORBIDDEN, "只能撤回自己的消息");
        }
        //已撤回的消息不能重复撤回
        if(message.getStatus() != null && message.getStatus() == 2){
            throw BizException.of(ErrorCode.CONFLICT, "消息已撤回");
        }
        //超过两分钟不可撤回
        if(message.getCreatedAt().plus(RECALL_WINDOW).isBefore(LocalDateTime.now())){
            throw BizException.of(ErrorCode.FORBIDDEN, "超过两分钟不可撤回");
        }
        //构造更新对象
        ImMessage update = new ImMessage();
        update.setId(messageId);
        update.setStatus(2);
        //正文清空
        update.setContent("");
        messageMapper.update(update,Wrappers.<ImMessage>lambdaUpdate()
                .eq(ImMessage::getId, messageId)
                .set(ImMessage::getStatus, 2)
                .set(ImMessage::getContent, "")
                .set(ImMessage::getExtra, null));
        //广播目标：会话成员
        List<Long> memberIds = conversationService.memberIds(message.getConversationId());
        //撤回事件
        Map<String, Object> payload = Map.of("messageId", messageId, "conversationId", message.getConversationId());
        //广播事件:将撤回通知推给在线成员
        eventPublisher.publish(KafkaConfig.TOPIC_DISPATCH,String.valueOf(message.getConversationId()),
                "IM_MESSAGE_RECALL",new DispatchPayload("RECALL",message.getConversationId(), memberIds , payload));
        //事务提交后再推WS，避免回滚后前端收到消息
        afterCommit(() -> {
            //推WS
            registry.sendToUsers(memberIds,Map.of("type" , "RECALL" ,
                    "conversationId", message.getConversationId() , "data", payload));
        });
    }

    @Transactional
    public long markRead(Long conversationId, Long userId, Long seq) {
        //成员校验
        ImConversationMember member = conversationService.requireMember(conversationId, userId);
        //会话当前最大seq，作为最大上报值
        long maxSeq = messageMapper.selectMaxSeq(conversationId);
        // 客户端没传就按最大 seq 全读；传了则夹在 0..maxSeq 之间
        long target = seq == null ? maxSeq : Math.max(0, Math.min(seq, maxSeq));
        if(target <= 0){
            target = maxSeq;
        }
        //只有向前推进时才能写进库中
        long oldReadSeq = member.getReadSeq() == null ? 0L : member.getReadSeq();
        boolean advanced = oldReadSeq < target;
        if(advanced){
            //更新已读位置
            ImConversationMember update = new ImConversationMember();
            update.setId(member.getId());
            update.setReadSeq(target);
            memberMapper.updateById(update);
            // 只有 readSeq 真正前进时才清未读；否则旧 READ 重试会把新消息的未读一起清掉
            unreadService.reset(userId, conversationId);
        }
        //广播目标成员
        List<Long> memberIds = conversationService.memberIds(conversationId);
        //广播内容
        Map<String, Object> payload = Map.of("conversationId", conversationId,"userId", userId, "seq", target);
        //广播事件
        eventPublisher.publish(KafkaConfig.TOPIC_DISPATCH,String.valueOf(conversationId),
                "IM_MESSAGE_READ",new DispatchPayload("READ",conversationId, memberIds , payload));
        //事务提交后再推WS，避免回滚后前端收到消息
        afterCommit(() -> {
            // 除自己以外，其他成员收到 READ_SYNC 用于刷新对端已读位置
            for (Long memberId : memberIds) {
                // 跳过自己，自己的回执单独发
                if (!Objects.equals(memberId, userId)) {
                    // 推给其他成员
                    registry.sendToUser(memberId, Map.of("type", "READ_SYNC", "conversationId", conversationId,
                            "data", payload));
                }
            }
            // 回执只发给上报人，前端据此把气泡标成已读
            registry.sendToUser(userId, Map.of("type", "READ_ACK", "conversationId", conversationId,
                    // 回执同样带上 readSeq
                    "data", payload));
        });
        return target;
    }

    public MessageVO sendSystem(Long conversationId, String content) {
        // 与用户消息共用同一个 seq 发号器，保证会话内顺序一致
        long seq = nextSeq(conversationId);
        // 组装系统消息实体
        ImMessage message = new ImMessage();
        // 所属会话
        message.setConversationId(conversationId);
        // 会话内序号
        message.setSeq(seq);
        // 0 表示系统发送，VO 里会显示成「系统」
        message.setSenderId(0L);
        // 随机客户端消息 ID，系统消息不参与幂等，只需唯一
        message.setClientMsgId("sys-" + java.util.UUID.randomUUID());
        // type=4 即系统消息
        message.setType(4);
        // 系统提示文案
        message.setContent(content);
        // 正常状态
        message.setStatus(1);
        // 落库时间
        message.setCreatedAt(LocalDateTime.now());
        // 写入消息表
        messageMapper.insert(message);

        // 回写会话摘要，让会话列表能显示这条系统提示
        ImConversation update = new ImConversation();
        // 只更新时间与最后一条消息
        update.setId(conversationId);
        // 最新消息 ID
        update.setLastMsgId(message.getId());
        // 最新消息时间
        update.setLastMsgAt(message.getCreatedAt());
        // 执行更新
        conversationMapper.updateById(update);

        // 系统消息没有发送者实体，users 传空 Map，VO 里会走「系统」分支
        MessageVO vo = conversationService.toMessageVO(message, Map.of());
        // 广播目标
        List<Long> memberIds = conversationService.memberIds(conversationId);
        // 投 dispatch topic 让各实例推送系统提示
        eventPublisher.publish(KafkaConfig.TOPIC_DISPATCH, String.valueOf(conversationId), "IM_MESSAGE_CREATED",
                // 与用户消息同一 payload 结构
                new DispatchPayload("MSG", conversationId, memberIds, vo));
        // 事务提交后再推 WS
        afterCommit(() -> registry.sendToUsers(memberIds, Map.of(
                // 推给会话内全部在线成员
                "type", "MSG", "conversationId", conversationId, "data", vo)));
        // 返回系统消息视图
        return vo;
    }

    public void pushTyping(Long conversationId, Long userId) {
        // 成员校验，避免非成员借接口向会话内发提示
        conversationService.requireMember(conversationId, userId);
        // 取昵称用于前端展示「某某正在输入」
        ImUser user = userMapper.selectById(userId);
        // 广播目标
        List<Long> memberIds = conversationService.memberIds(conversationId);
        // 提示内容：会话、用户、昵称
        Map<String, Object> payload = Map.of("conversationId", conversationId, "userId", userId,
                // 用户不存在时给空串，前端只显示「正在输入」
                "name", user == null ? "" : user.getNickname());
        // 先推本实例的连接（正在输入丢一条无副作用）
        registry.sendToUsers(memberIds, Map.of("type", "TYPING", "conversationId", conversationId, "data", payload));
        // 再投 Kafka，让其它实例上的成员也能收到
        eventPublisher.publish(KafkaConfig.TOPIC_DISPATCH, String.valueOf(conversationId), "IM_TYPING",
                // 事件类型 TYPING
                new DispatchPayload("TYPING", conversationId, memberIds, payload));
    }
}
