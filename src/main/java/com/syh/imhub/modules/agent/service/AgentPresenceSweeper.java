package com.syh.imhub.modules.agent.service;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.util.Set;

/**
 * 坐席心跳清理：定时扫描 cs:agent:online，把心跳已经过期的坐席下线，并释放他手里的会话。
 *
 * 背景：WebSocket 断开时 agentDisconnected 只保留 90 秒宽限期，不做立即释放；
 * 如果坐席在宽限期内没有重连，必须由本任务兜底，否则客户会话会一直挂在离线坐席名下。
 */
@Component
public class AgentPresenceSweeper {

    private static final Logger log = LoggerFactory.getLogger(AgentPresenceSweeper.class);

    private final StringRedisTemplate redis;
    private final AgentPresenceService presence;
    private final CsSessionService sessionService;

    public AgentPresenceSweeper(StringRedisTemplate redis, AgentPresenceService presence,
                                CsSessionService sessionService) {
        this.redis = redis;
        this.presence = presence;
        this.sessionService = sessionService;
    }

    /** 每 30 秒扫一次；释放失败时保留在线集合成员，下一轮继续重试。 */
    @Scheduled(fixedDelay = 30_000, initialDelay = 15_000)
    public void sweep() {
        Set<String> online = redis.opsForSet().members(AgentPresenceService.ONLINE_SET);
        if (online == null || online.isEmpty()) {
            return;
        }
        for (String value : online) {
            Long agentId;
            try {
                agentId = Long.valueOf(value);
            } catch (NumberFormatException e) {
                // 脏成员直接清掉，避免每轮都解析失败
                redis.opsForSet().remove(AgentPresenceService.ONLINE_SET, value);
                continue;
            }
            if (presence.isOnline(agentId)) {
                continue;
            }
            try {
                // 先释放会话，再删在线标记；释放失败则保留标记，下轮重试
                sessionService.releaseSessions(agentId);
                presence.markOffline(agentId);
                log.info("坐席心跳过期，已下线并释放会话 agentId={}", agentId);
            } catch (Exception e) {
                log.warn("坐席心跳过期释放失败 agentId={}", agentId, e);
            }
        }
    }
}