package com.syh.imhub.modules.ticket.service;

import com.syh.imhub.infra.mq.EventPublisher;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.util.Set;

// SLA 调度器：把 Redis ZSet 当轻量定时器，避免为每个工单起延迟消息
// 数据来源：TicketService 创建/重开时把「响应时限的毫秒值」写成 tk:sla:pending 的 score，成员是工单 id
// 每轮动作：rangeByScore(0, now, 0, 100) 取最多 100 条已到期工单，逐条投 Kafka topic ticket.sla.due
// 这里只负责「投递」，不删除 ZSet 成员：真正的移除由 TicketService.applySlaUpgrade 在业务处理完后做，
//   这样消费失败时下一轮仍会重新投递，靠 sla_breached 与终态判断保证幂等
// 多实例同时跑也没问题：最坏情况同一条工单被投递多次，由消费端幂等兜住（重复升级会被 sla_breached 拦住）

/**
 * SLA 调度器：Redis ZSet 当定时器，每 30 秒把到期工单投到 ticket.sla.due。
 */
@Component
public class TicketSlaScheduler {

    // Redis 模板：SLA 待处理 ZSet 的读取入口
    private final StringRedisTemplate redis;
    // 事件发布器：把到期工单写成 ticket.sla.due 消息，交给 TicketSlaConsumer 消费
    private final EventPublisher eventPublisher;

    // 构造器注入 Redis 与事件发布器
    // 参数 redis Redis 模板、eventPublisher 事件发布器（全限定名，避免与本类同名字段混淆）
    public TicketSlaScheduler(StringRedisTemplate redis, EventPublisher eventPublisher) {
        // 保存 Redis 模板
        this.redis = redis;
        // 保存事件发布器
        this.eventPublisher = eventPublisher;
    }

    // 定时扫描：固定延迟 30 秒，首次延迟 15 秒（给启动时的事件表/Redis 恢复留时间）
    // 无参数、无返回值；单轮最多处理 100 条，积压时下一轮继续
    @Scheduled(fixedDelay = 30_000, initialDelay = 15_000)
    public void scan() {
        // 当前时间毫秒，作为「到期」判定上界
        long now = System.currentTimeMillis();
        // 取 score 在 [0, now] 区间的最多 100 个工单 id（按 score 升序，最早的先处理）
        Set<String> due = redis.opsForZSet().rangeByScore("tk:sla:pending", 0, now, 0, 100);
        // 没有到期工单就直接结束本轮
        if (due == null || due.isEmpty()) {
            // 没有到期工单，本轮空转结束
            return;
        }
        // 逐条投递到期事件
        for (String ticketId : due) {
            // 消息 key 用工单 id，保证同一工单的事件进同一分区、消费有序
            eventPublisher.publish("ticket.sla.due", ticketId, "TICKET_SLA_DUE",
                    java.util.Map.of("ticketId", Long.valueOf(ticketId)));
        }
    }
}