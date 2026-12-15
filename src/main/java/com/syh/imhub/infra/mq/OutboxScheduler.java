package com.syh.imhub.infra.mq;

import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.util.List;

/**
 * 发件箱补偿：每 10 秒扫描待发事件重投（降级 Kafka 短暂不可用）。
 * 关键注意点：多实例会同时扫到同一条待发记录，重复投递靠消费端幂等（consume_record）兜底；
 *   重试满 5 次的记录会被标成 status=2 不再自动重投，需要人工排查。
 */
@Component
public class OutboxScheduler {

    // 发件箱 Mapper：捞待重投记录
    private final OutboxMapper outboxMapper;
    // 事件发布器：复用它的 sendNow 做真实投递
    private final EventPublisher eventPublisher;
    // JDBC 模板：清理任务直接执行 DELETE，不必为两条语句单写 Mapper 方法
    private final org.springframework.jdbc.core.JdbcTemplate jdbcTemplate;

    /** 构造注入：发件箱 Mapper、发布器与 JDBC 模板。参数 outboxMapper 发件箱 Mapper、eventPublisher 发布器、jdbcTemplate JDBC 模板；无返回值。 */
    public OutboxScheduler(OutboxMapper outboxMapper, EventPublisher eventPublisher,
                           org.springframework.jdbc.core.JdbcTemplate jdbcTemplate) {
        // 保存发件箱 Mapper
        this.outboxMapper = outboxMapper;
        // 保存发布器
        this.eventPublisher = eventPublisher;
        // 保存 JDBC 模板
        this.jdbcTemplate = jdbcTemplate;
    }

    /** 补偿任务：每 10 秒（首轮延迟 15 秒，等容器和 Kafka 客户端就绪）捞一批待发送事件重投。无参数、无返回值；单条失败不影响其他记录。 */
    @Scheduled(fixedDelay = 10_000, initialDelay = 15_000)
    public void resend() {
        // 取最多 100 条到期待重投的记录，按 id 升序保证先产生的事件先重投
        List<OutboxMessage> pending = outboxMapper.selectPending(100);
        // 逐条重投
        for (OutboxMessage message : pending) {
            // 复用发布器的投递逻辑：成功置 1，失败累加重试次数并推迟下次重试
            eventPublisher.sendNow(message, message.getPayload());
        }
    }

    /**
     * 每天清理已发送的发件箱与过期幂等记录，避免表无限膨胀。
     * 只删「已发送且 2 天前」的发件箱记录，以及 7 天前的消费幂等记录；幂等记录保留窗口要大于消息最大滞留时间，否则重投会变成重复消费。
     */
    @Scheduled(fixedDelay = 86_400_000, initialDelay = 60_000)
    public void cleanup() {
        // 整体包一层 try：清理失败不应该影响主流程
        try {
            // 删除 2 天前已成功发送的发件箱记录，控制表体积
            jdbcTemplate.update("DELETE FROM outbox_message WHERE status = 1 AND created_at < DATE_SUB(NOW(), INTERVAL 2 DAY)");
            // 删除 7 天前的消费幂等记录
            jdbcTemplate.update("DELETE FROM consume_record WHERE created_at < DATE_SUB(NOW(), INTERVAL 7 DAY)");
        // 清理异常直接吞掉：定时任务抛异常只会刷错误日志
        } catch (Exception ignored) {
            // 清理失败不影响主流程
        }
    }
}