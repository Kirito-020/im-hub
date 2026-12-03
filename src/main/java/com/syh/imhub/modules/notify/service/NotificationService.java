package com.syh.imhub.modules.notify.service;

import com.syh.imhub.infra.ws.WsSessionRegistry;
import com.syh.imhub.modules.notify.entity.Notification;
import com.syh.imhub.modules.notify.mapper.NotificationMapper;
import org.springframework.stereotype.Service;

import java.time.LocalDateTime;
import java.util.Map;

@Service
public class NotificationService {
    private final NotificationMapper notificationMapper;
    private final WsSessionRegistry registry;

    public NotificationService(NotificationMapper notificationMapper, WsSessionRegistry registry) {
        this.notificationMapper = notificationMapper;
        this.registry = registry;
    }

    public void push(Long userId, String type, String title, String content, Long bizId) {
        Notification notification = new Notification();
        notification.setUserId(userId);
        notification.setType(type);
        notification.setTitle(title);
        notification.setContent(content);
        // 关联业务 ID；为空补 0，避免前端判空
        notification.setBizId(bizId == null ? 0L : bizId);
        // 初始为未读（0），列表与未读数都按这个字段过滤
        notification.setReadFlag(0);
        notification.setCreatedAt(LocalDateTime.now());
        // 写库，主键自增并回填到实体
        notificationMapper.insert(notification);
        // 推 WS：消息格式固定为 {type:NOTIFY, data:{...}}，字段与列表接口保持一致
        registry.sendToUser(userId, Map.of("type", "NOTIFY", "data", Map.of(
                // 通知 ID，前端用于标记已读
                "id", notification.getId(),
                // 业务类型
                "type", type,
                // 标题
                "title", title,
                // 正文，null 转空串，避免前端渲染出 null
                "content", content == null ? "" : content,
                // 关联业务 ID
                "bizId", notification.getBizId(),
                // 创建时间转字符串下发
                "createdAt", notification.getCreatedAt().toString())));
    }
}
