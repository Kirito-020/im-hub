package com.syh.imhub.infra.ws;

import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

import java.time.Duration;

@Service
public class PresenceService {

    // Redis 键前缀：im:online:{userId}
    private static final String PREFIX = "im:online:";
    // 在线 TTL：120 秒没有心跳就自动过期，比 WS 的 90 秒空闲断开略长
    private static final Duration TTL = Duration.ofSeconds(120);

    private final StringRedisTemplate redis;

    public PresenceService(StringRedisTemplate redis) {
        this.redis = redis;
    }

    public boolean isOnline(Long userId) {
        return userId != null && Boolean.TRUE.equals(redis.hasKey(PREFIX + userId));
    }

    public void online(Long userId){
        redis.opsForValue().set(PREFIX + userId, "1", TTL);
    }

    public void refresh(Long userId) {
        // 只有原本就在线的用户才续期
        if (Boolean.TRUE.equals(redis.hasKey(PREFIX + userId))) {
            // 重置 TTL 为完整的 120 秒
            redis.opsForValue().set(PREFIX + userId, "1", TTL);
        }
    }

    public void offline(Long userId) {
        // 直接删键，后续查询即判为离线
        redis.delete(PREFIX + userId);
    }
}
