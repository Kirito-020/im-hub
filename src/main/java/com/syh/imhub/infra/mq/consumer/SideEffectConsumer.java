package com.syh.imhub.infra.mq.consumer;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.syh.imhub.infra.mq.EventEnvelope;
import com.syh.imhub.modules.chat.service.UnreadService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.support.Acknowledgment;
import org.springframework.stereotype.Component;

import java.util.List;

@Component
public class SideEffectConsumer {

    private static final Logger log = LoggerFactory.getLogger(SideEffectConsumer.class);
    private static final String CONSUMER = "im-side-effect";

    private final ObjectMapper objectMapper;
    private final JdbcTemplate jdbcTemplate;
    private final UnreadService unreadService;

    public SideEffectConsumer(ObjectMapper objectMapper, JdbcTemplate jdbcTemplate, UnreadService unreadService) {
        this.objectMapper = objectMapper;
        this.jdbcTemplate = jdbcTemplate;
        this.unreadService = unreadService;
    }

    @KafkaListener(topics = "im.message.side-effect", groupId = "im-side-effect")
    public void onMessage(String value, Acknowledgment ack) {
        EventEnvelope envelope;
        try {
            envelope = objectMapper.readValue(value, EventEnvelope.class);
        } catch (Exception e) {
            // 坏 JSON 无法重试出结果，记录后 ack，避免卡住整个分区
            log.error("side effect 消息解析失败 value={}", value, e);
            ack.acknowledge();
            return;
        }

        try {
            JsonNode payload = envelope.payload();
            if (payload == null) {
                throw new IllegalArgumentException("side effect payload 为空");
            }
            JsonNode data = payload.get("data");
            if (data == null || !data.hasNonNull("senderId")) {
                throw new IllegalArgumentException("side effect payload.data.senderId 缺失");
            }
            long conversationId = payload.path("conversationId").asLong();
            long senderId = data.get("senderId").asLong();
            List<Long> memberIds = objectMapper.convertValue(payload.path("memberIds"),
                    objectMapper.getTypeFactory().constructCollectionType(List.class, Long.class));
            if (memberIds == null) {
                memberIds = List.of();
            }

            // 幂等记录：重复消息直接跳过
            int inserted = jdbcTemplate.update(
                    "INSERT IGNORE INTO consume_record (event_id,consumer) VALUES (?,?)",
                    envelope.eventId(), CONSUMER);
            if (inserted == 0) {
                ack.acknowledge();
                return;
            }

            try {
                for (Long memberId : memberIds) {
                    if (memberId != null && memberId != senderId) {
                        unreadService.increment(memberId, conversationId, 1);
                    }
                }
            } catch (RuntimeException e) {
                // 处理失败要把幂等记录删掉，否则重投时会被当成已消费直接跳过
                jdbcTemplate.update("DELETE FROM consume_record WHERE event_id=? AND consumer=?",
                        envelope.eventId(), CONSUMER);
                throw e;
            }
            ack.acknowledge();
        } catch (Exception e) {
            // 不 ack，交给 Kafka 重试；生产环境可再接重试/DLT
            log.error("side effect 消费失败 value={}", value, e);
        }
    }
}