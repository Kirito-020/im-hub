package com.syh.imhub.modules.agent.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Getter;
import lombok.Setter;

import java.time.LocalDateTime;

@Getter
@Setter
@TableName("cs_session")
public class CsSession {

    // 主键：数据库自增 id，同时作为 Redis 排队 ZSet 的 member
    @TableId(type = IdType.AUTO)
    private Long id;
    // 关联的 IM 会话 id（im_conversation.id），客户与坐席在该会话内聊天
    private Long conversationId;
    // 发起咨询的客户 userId
    private Long userId;
    // 接单坐席 userId，null 表示仍在排队未被抢到
    private Long agentId;
    // 技能组，决定排队键 cs:queue:{skillGroup}，自动分配也要求坐席 skill_group 与之一致
    private String skillGroup;
    // 会话状态：1 排队 / 2 进行中 / 3 已结束
    private Integer status;
    // 优先级，pending() 列表按它降序，数值越大越靠前；create 时固定 0
    private Integer priority;
    // 来源渠道，create 时固定写 "web"
    private String source;
    // 进入排队时间，每次 requeue 都会刷新，用于算等待时长
    private LocalDateTime queuedAt;
    // 坐席接入时间，acceptCas 里用数据库 NOW() 写入
    private LocalDateTime acceptedAt;
    // 会话结束时间，仅在 end 时写入
    private LocalDateTime endedAt;
    // 结束原因，requeue 时清空为 ""，end 时默认「坐席结束会话」
    private String closeReason;
    // 处理小结，create 时写 ""，end 时由坐席填写
    private String summary;
    // 标签字符串，create 时写 ""，end 时由坐席填写
    private String tags;
    // 客户满意度评分 1-5，rate 时写入，未评价为 null
    private Integer satisfaction;
    // 坐席首次回复时间，用于统计首次响应时长（当前 write 路径未赋值，始终为 null）
    private LocalDateTime firstResponseAt;
}
