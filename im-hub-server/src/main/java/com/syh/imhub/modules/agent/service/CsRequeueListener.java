package com.syh.imhub.modules.agent.service;

import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.syh.imhub.modules.agent.entity.CsSession;
import com.syh.imhub.modules.agent.mapper.CsSessionMapper;
import com.syh.imhub.modules.chat.event.CustomerMessageEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

import java.util.Objects;

/**
 * 客服会话结束后，客户再发消息时复用原会话重新排队。
 *
 * 只在「最新一条 cs_session 已结束」且发送人确实是客户时触发；
 * 排队中/进行中的消息不处理，避免一条消息重复入队。
 */
@Component
public class CsRequeueListener {

    private final CsSessionMapper sessionMapper;
    private final CsSessionService sessionService;

    public CsRequeueListener(CsSessionMapper sessionMapper, CsSessionService sessionService) {
        this.sessionMapper = sessionMapper;
        this.sessionService = sessionService;
    }

    @EventListener
    public void onCustomerMessage(CustomerMessageEvent event) {
        if (event == null || event.conversationId() == null || event.senderId() == null) {
            return;
        }
        // 查该 IM 会话最近的一条客服会话
        CsSession latest = sessionMapper.selectOne(Wrappers.<CsSession>lambdaQuery()
                .eq(CsSession::getConversationId, event.conversationId())
                .orderByDesc(CsSession::getId)
                .last("LIMIT 1"));
        // 没有客服会话、或会话还没结束，都不需要重排
        if (latest == null || latest.getStatus() == null
                || latest.getStatus() != CsSessionService.STATUS_ENDED) {
            return;
        }
        // 只处理客户本人发送的消息；坐席/系统消息不触发重排
        if (!Objects.equals(latest.getUserId(), event.senderId())) {
            return;
        }
        // 复用原 IM 会话，重新进入排队；后续坐席接入时不会新建聊天窗口
        sessionService.requeue(latest, "您有新消息，已重新为您排队");
    }
}