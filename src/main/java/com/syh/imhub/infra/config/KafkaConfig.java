package com.syh.imhub.infra.config;

import org.apache.kafka.clients.admin.NewTopic;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.kafka.config.TopicBuilder;

@Configuration
public class KafkaConfig {

    // 消息分发主题：消息落库后广播给其他实例，由各实例推给自己持有的 WebSocket 连接
    public static final String TOPIC_DISPATCH = "im.message.dispatch";
    // 消息副作用主题：未读数 +1 这类最终一致的操作，与主推送链路解耦
    public static final String TOPIC_SIDE_EFFECT = "im.message.side-effect";
    // 客服会话事件主题：排队/接入/转接/结束等状态变更，供看板与统计消费
    public static final String TOPIC_CS_EVENT = "cs.session.event";
    // 工单事件主题：工单创建/流转/SLA 升级的通知类事件
    public static final String TOPIC_TICKET_EVENT = "ticket.event";
    // 工单 SLA 到期主题：由 TicketSlaScheduler 投递，TicketSlaConsumer 收到后自动升级优先级
    public static final String TOPIC_TICKET_SLA = "ticket.sla.due";

    /** 建 im.message.dispatch 主题：6 分区、单副本，分区多是为了让多实例推送并行消费。返回主题定义 Bean，由 KafkaAdmin 在启动时创建。 */
    @Bean
    public NewTopic dispatchTopic() {
        // 分区 6、副本 1：单机开发环境；上生产按 Broker 数量调副本
        return TopicBuilder.name(TOPIC_DISPATCH).partitions(6).replicas(1).build();
    }

    /** 建 im.message.side-effect 主题：3 分区，消费端只做未读累加，压力小于分发主题。返回主题定义 Bean。 */
    @Bean
    public NewTopic sideEffectTopic() {
        // 3 分区足够，同组消费者按分区并行处理
        return TopicBuilder.name(TOPIC_SIDE_EFFECT).partitions(3).replicas(1).build();
    }

    /** 建 cs.session.event 主题：客服会话状态事件，3 分区保证同一 sessionId 上的事件有序。返回主题定义 Bean。 */
    @Bean
    public NewTopic csEventTopic() {
        // 3 分区；生产者用 sessionId 做 key，同一会话的事件落到同一分区、顺序不乱
        return TopicBuilder.name(TOPIC_CS_EVENT).partitions(3).replicas(1).build();
    }

    /** 建 ticket.event 主题：工单流转与 SLA 升级事件。返回主题定义 Bean。 */
    @Bean
    public NewTopic ticketEventTopic() {
        // 3 分区，key 用 ticketId
        return TopicBuilder.name(TOPIC_TICKET_EVENT).partitions(3).replicas(1).build();
    }

    /** 建 ticket.sla.due 主题：SLA 到期事件，由 TicketSlaConsumer 消费后升级工单优先级。返回主题定义 Bean。 */
    @Bean
    public NewTopic ticketSlaTopic() {
        // 3 分区，key 用 ticketId，保证同一工单的到期事件有序
        return TopicBuilder.name(TOPIC_TICKET_SLA).partitions(3).replicas(1).build();
    }
}
