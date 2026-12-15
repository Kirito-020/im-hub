package com.syh.imhub.infra.mq.consumer;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.syh.imhub.infra.mq.EventEnvelope;
import com.syh.imhub.modules.ticket.service.TicketService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.support.Acknowledgment;
import org.springframework.stereotype.Component;

/**
 * SLA 到期消费者：订阅 ticket.sla.due，收到后调用 TicketService 把工单优先级上调一级并标记已超时。
 * 链路位置：TicketSlaScheduler 扫 tk:sla:pending 到期项 → 投 ticket.sla.due → 本消费者 → TicketService.applySlaUpgrade
 *   → 通知处理人与主管、写流转日志、把工单从 tk:sla:pending 移除。
 * 关键注意点：幂等由 applySlaUpgrade 内部的 sla_breached 判断保证（已升级过直接返回）；
 *   消费异常只记 warn 并照常 ack，避免一条坏消息卡住整个分区。
 */
@Component
public class TicketSlaConsumer {

    // 消费失败日志
    private static final Logger log = LoggerFactory.getLogger(TicketSlaConsumer.class);

    // 工单服务：真正执行优先级升级、通知与日志
    private final TicketService ticketService;
    // JSON 解析：反序列化事件信封
    private final ObjectMapper objectMapper;

    /** 构造注入工单服务与 JSON 工具。参数 ticketService 工单服务、objectMapper JSON 工具；无返回值。 */
    public TicketSlaConsumer(TicketService ticketService, ObjectMapper objectMapper) {
        // 保存工单服务
        this.ticketService = ticketService;
        // 保存 ObjectMapper
        this.objectMapper = objectMapper;
    }

    /** 消费 SLA 到期事件：取出 ticketId 后触发自动升级，处理完无条件 ack。参数 value Kafka 消息体、ack 手动提交确认；无返回值。 */
    @KafkaListener(topics = "ticket.sla.due", groupId = "ticket-sla")
    public void onMessage(String value, Acknowledgment ack) {
        // 解析或升级失败只记日志，不向外抛
        try {
            // 反序列化事件信封
            EventEnvelope envelope = objectMapper.readValue(value, EventEnvelope.class);
            // payload 里关键字段只有 ticketId，缺失时 asLong 给 0
            long ticketId = envelope.payload().path("ticketId").asLong();
            // ticketId 有效才处理，避免脏消息触发无意义的查询
            if (ticketId > 0) {
                // 升级优先级并通知处理人/主管；已升级过的工单会被内部的幂等判断跳过
                ticketService.applySlaUpgrade(ticketId, "首次响应超时，自动升级优先级");
            }
        // 任何异常只记 warn，不能阻塞分区
        } catch (Exception e) {
            // 打印失败原因
            log.warn("SLA 消费失败: {}", e.getMessage());
        // finally 保证 ack
        } finally {
            // 提交位点
            ack.acknowledge();
        }
    }
}