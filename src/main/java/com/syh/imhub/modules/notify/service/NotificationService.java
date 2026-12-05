package com.syh.imhub.modules.notify.service;

import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.syh.imhub.infra.ws.WsSessionRegistry;
import com.syh.imhub.modules.notify.entity.Notification;
import com.syh.imhub.modules.notify.mapper.NotificationMapper;
import org.springframework.stereotype.Service;

import java.time.LocalDateTime;
import java.util.List;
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

    public List<Notification> list(Long userId, boolean unreadOnly) {
        // 基础条件：只查该用户的通知
        var wrapper = Wrappers.<Notification>lambdaQuery().eq(Notification::getUserId, userId);
        if (unreadOnly) {
            // 进一步条件：只查未读通知
            wrapper.eq(Notification::getReadFlag, 0);
        }
        // 按主键倒序（新的在前），并用 last 直接拼 LIMIT 50 限制条数
        wrapper.orderByDesc(Notification::getId).last("LIMIT 50");
        // 执行查询并返回列表
        return notificationMapper.selectList(wrapper);
    }

    public Object unreadCount(Long userId) {
        // 按 userId + read_flag=0 统计条数
        return notificationMapper.selectCount(Wrappers.<Notification>lambdaQuery()
                // 查询条件：属于该用户且未读
                .eq(Notification::getUserId, userId).eq(Notification::getReadFlag, 0));
    }

    public void markRead(Long id, Long userId) {
        Notification update = new Notification();
        update.setId(id);
        update.setReadFlag(1);
        // 带 userId 条件的更新，防越权改他人通知
        notificationMapper.update(update, Wrappers.<Notification>lambdaUpdate()
                // where id = ? and user_id = ?
                .eq(Notification::getId, id).eq(Notification::getUserId, userId));
    }

    public void markAllRead(Long userId) {
        // 构造更新对象，只设置已读标记
        Notification update = new Notification();
        // 全部置为已读
        update.setReadFlag(1);
        // 条件更新：只动该用户的通知
        notificationMapper.update(update, Wrappers.<Notification>lambdaUpdate()
                // where user_id = ? and read_flag = 0
                .eq(Notification::getUserId, userId).eq(Notification::getReadFlag, 0));
    }
}
