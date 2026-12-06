package com.syh.imhub.modules.ticket.dto;

import java.time.LocalDateTime;
import java.util.List;

// 工单视图对象（record）：给列表页和详情页共用的出参结构
// 除工单本体外，额外补创建人/处理人昵称（查不到时为空串）、slaBreached 布尔化（库里是 0/1）
// logs 只在详情页填充（TicketService.toVO 的 withLogs = true），列表页为 null，避免 N+1 查询
// 工单号、状态、优先级直接透传数据库值，前端按状态字符串做标签着色
// SLA 相关的三个时间（首次响应、响应时限、解决时限）都原样返回，前端自己算倒计时
public record TicketVO(
        // 工单主键
        Long id,
        // 工单号，TK + 日期 + 4 位序号
        String ticketNo,
        // 标题
        String title,
        // 描述
        String description,
        // 分类
        String category,
        // 优先级 1-4（1 最高）
        Integer priority,
        // 状态字符串：OPEN/PROCESSING/PENDING_USER/RESOLVED/CLOSED/REOPENED
        String status,
        // 创建人 userId
        Long creatorId,
        // 创建人昵称，查不到为空串
        String creatorName,
        // 处理人 userId，未分配为 null
        Long assigneeId,
        // 处理人昵称，未分配为空串
        String assigneeName,
        // 关联 IM 会话 id
        Long conversationId,
        // 首次响应时间，未响应为 null
        LocalDateTime firstResponseAt,
        // 响应时限
        LocalDateTime respondDueAt,
        // 解决时限
        LocalDateTime resolveDueAt,
        // 解决时间
        LocalDateTime resolvedAt,
        // 关闭时间
        LocalDateTime closedAt,
        // 是否已超时（由数据库 sla_breached == 1 转成布尔）
        boolean slaBreached,
        // 创建时间
        LocalDateTime createdAt,
        // 流转日志时间线，列表页为 null
        List<LogVO> logs) {

    // 工单流转日志视图：详情页时间线的单行数据，只在 withLogs = true 时返回
    // operatorName 由 operatorId 反查 im_user 得到，0 表示系统动作显示「系统」
    // fromStatus/toStatus 相同表示只留痕未改状态（COMMENT、SLA_UPGRADE）
    public record LogVO(Long id, String action, String fromStatus, String toStatus,
                        Long operatorId, String operatorName, String remark, LocalDateTime createdAt) {
    }
}