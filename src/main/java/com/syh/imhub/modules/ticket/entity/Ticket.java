package com.syh.imhub.modules.ticket.entity;

import com.baomidou.mybatisplus.annotation.*;
import lombok.Getter;
import lombok.Setter;

import java.time.LocalDateTime;

// 工单实体，映射 MySQL 表 ticket：一条记录 = 一张工单的全生命周期
// status 取值：OPEN / PROCESSING / PENDING_USER / RESOLVED / CLOSED / REOPENED（常量定义在 TicketService）
// SLA：respond_due_at 是响应时限（创建时 now + 优先级时长），resolve_due_at 是解决时限（响应时长的 3 倍）
//   respond_due_at 的毫秒值同时作为 Redis ZSet tk:sla:pending 的 score，超时由调度器取出后升级优先级
// sla_breached：0 未超时 / 1 已超时（resolve 时按实际时间判断，或 SLA 升级时由系统置位）
// version 字段带 @Version，updateById 自动走乐观锁；deleted 字段带 @TableLogic，所有查询自动过滤已删数据
// createdAt/updatedAt 由数据库默认值/自动更新维护，应用层不显式赋值
@TableName("ticket")
@Getter
@Setter
public class Ticket {

    // 主键：数据库自增 id（IdType.AUTO），同时是 SLA ZSet 的成员
    @TableId(type = IdType.AUTO)
    private Long id;
    // 工单号：TK + yyyyMMdd + 4 位当日序号，由 TicketService.nextTicketNo 生成
    private String ticketNo;
    // 标题，创建时必填并 trim
    private String title;
    // 描述，可为空（空时存空串）
    private String description;
    // 分类，空时默认 other（如 billing/technical/other）
    private String category;
    // 优先级 1-4：1 最高、4 最低，创建默认 2，SLA 超时会减 1 提级
    private Integer priority;
    // 状态字符串：OPEN/PROCESSING/PENDING_USER/RESOLVED/CLOSED/REOPENED
    private String status;
    // 创建人 userId
    private Long creatorId;
    // 处理人 userId，未分配时为 null（坐席的公共池就是 assignee_id IS NULL）
    private Long assigneeId;
    // 关联的 IM 会话 id，客服会话转工单时带上，便于回溯聊天记录
    private Long conversationId;
    // 乐观锁版本号：插入时写 0，updateById 会带上 version 条件并自增
    @Version
    private Integer version;
    // 首次响应时间，只有第一次 response 时写入，用于统计首次响应时长
    private LocalDateTime firstResponseAt;
    // 响应时限：创建时 now + 优先级对应时长，超时（且仍未响应）即判定 SLA 违约
    private LocalDateTime respondDueAt;
    // 解决时限：创建时 now + 优先级时长 × 3，超过即判定解决超时
    private LocalDateTime resolveDueAt;
    // 解决时间，resolve 时写入；reopen 时被置回 null
    private LocalDateTime resolvedAt;
    // 关闭时间，close 时写入；reopen 时被置回 null
    private LocalDateTime closedAt;
    // 超时标记：0 未超时 / 1 已超时（SLA 升级或 resolve 判超时后置 1，且只置一次）
    private Integer slaBreached;
    // 创建时间，由数据库默认值维护
    private LocalDateTime createdAt;
    // 更新时间，由数据库自动更新维护
    private LocalDateTime updatedAt;
    // 逻辑删除标记：0 正常 / 1 已删，@TableLogic 让查询自动附加 deleted = 0
    @TableLogic
    private Integer deleted;
}