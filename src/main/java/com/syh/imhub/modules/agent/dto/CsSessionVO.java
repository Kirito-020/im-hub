package com.syh.imhub.modules.agent.dto;

import java.time.LocalDateTime;

public record CsSessionVO(// 客服会话主键（cs_session.id），抢单/转接/结束都用它定位
                          Long id,
                          // 关联的 IM 会话 id（im_conversation.id），坐席与客户在这个会话里收发消息
                          Long conversationId,
                          // 发起咨询的客户 userId（cs_session.user_id）
                          Long userId,
                          // 客户昵称，查不到用户时由 toVO 填空串
                          String userName,
                          // 接单坐席 userId，排队中尚未分配时为 null
                          Long agentId,
                          // 坐席昵称，未分配时为空串
                          String agentName,
                          // 技能组，决定排队使用的 Redis ZSet 键 cs:queue:{skillGroup}
                          String skillGroup,
                          // 会话状态：1 排队 / 2 进行中 / 3 已结束（对应 CsSessionService.STATUS_* 常量）
                          Integer status,
                          // 优先级，pending() 列表按它降序排序，数值越大越靠前
                          Integer priority,
                          // 来源渠道，create 时固定写 "web"
                          String source,
                          // 进入排队时间，用于计算等待时长与排队位置
                          LocalDateTime queuedAt,
                          // 坐席接入时间（acceptCas 时写 NOW()），首次响应时长从这一刻开始算
                          LocalDateTime acceptedAt,
                          // 会话结束时间
                          LocalDateTime endedAt,
                          // 坐席填写的处理小结
                          String summary,
                          // 标签字符串（原样存储，未做拆分）
                          String tags,
                          // 客户满意度评分 1-5，未评价时为 null
                          Integer satisfaction,
                          // 坐席首次回复时间，用于计算首次响应时长
                          LocalDateTime firstResponseAt,
                          // 排队位置 = ZSet rank + 1，非排队状态或不在队列里时为 0
                          Integer queuePosition,
                          // 最后一条消息时间（epoch 毫秒），会话里还没有消息时为 null
                          Long lastMessageAt,
                          // 最后一条消息预览：撤回/图片/文件/系统消息各有占位文案，文本按 40 字截断
                          String lastMessagePreview,
                          // 已等待秒数 = now - queuedAt，非负
                          long waitSeconds) {
}
