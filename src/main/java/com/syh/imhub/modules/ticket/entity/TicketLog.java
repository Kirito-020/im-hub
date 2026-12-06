package com.syh.imhub.modules.ticket.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Getter;
import lombok.Setter;

import java.time.LocalDateTime;

// 工单流转日志实体，映射 MySQL 表 ticket_log：工单每一次动作留一条不可变的审计记录
// action 取值：CREATE / ASSIGN / RESPONSE / RESOLVE / CLOSE / REOPEN / COMMENT / SLA_UPGRADE
// fromStatus / toStatus 记录状态变化；COMMENT 与 SLA_UPGRADE 前后状态相同，只留痕不改状态
// operatorId = 0 表示系统动作（SLA 自动升级），其余为操作人 userId
// 表只增不改：没有任何更新入口，唯一写入点是 TicketService.writeLog
// 字段驼峰转下划线由 MyBatis-Plus 自动映射：ticketId → ticket_id、fromStatus → from_status 等
@TableName("ticket_log")
@Getter
@Setter
public class TicketLog {

    // 主键：数据库自增 id，同时决定时间线顺序（详情页按它升序）
    @TableId(type = IdType.AUTO)
    private Long id;
    // 所属工单 id
    private Long ticketId;
    // 动作类型：CREATE/ASSIGN/RESPONSE/RESOLVE/CLOSE/REOPEN/COMMENT/SLA_UPGRADE
    private String action;
    // 动作发生前的状态，CREATE 时为空串
    private String fromStatus;
    // 动作发生后的状态，COMMENT 时与 fromStatus 相同
    private String toStatus;
    // 操作人 userId，0 表示系统（如 SLA 自动升级）
    private Long operatorId;
    // 备注：分配时写处理人昵称、解决/关闭时写坐席填的原因，为空写空串
    private String remark;
    // 日志写入时间，由 TicketService.writeLog 用 LocalDateTime.now() 赋值
    private LocalDateTime createdAt;
}