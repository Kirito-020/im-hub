package com.syh.imhub.modules.chat.service;

import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.syh.imhub.modules.chat.eneity.ImConversationMember;
import com.syh.imhub.modules.chat.mapper.ImConversationMemberMapper;
import com.syh.imhub.modules.chat.mapper.ImMessageMapper;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

import java.util.List;

@Service
public class UnreadService {
    private final StringRedisTemplate redis;
    private final ImMessageMapper imMessageMapper;
    private final ImConversationMemberMapper memberMapper;

    public UnreadService(StringRedisTemplate redis, ImMessageMapper imMessageMapper, ImConversationMemberMapper memberMapper) {
        this.redis = redis;
        this.imMessageMapper = imMessageMapper;
        this.memberMapper = memberMapper;
    }

    private String key(Long userId) {
        return "im:unread:" + userId;
    }

    public int get(Long userId, Long conversationId, long readSeq) {
        //先读缓存
        Object cached = redis.opsForHash().get(key(userId), String.valueOf(conversationId));
        //如果缓存有
        if (cached != null) {
            //缓存值是字符串，需要转换成整数
            try {
                return Math.max(0, Integer.parseInt(cached.toString()));
            } catch (NumberFormatException ignored) {

            }
        }
        //如果缓存没有,取数据库数据
        long count = imMessageMapper.countUnread(userId, conversationId, readSeq);
        //写到缓存
        redis.opsForHash().put(key(userId), String.valueOf(conversationId), String.valueOf(count));
        //返回结果
        return (int) count;
    }

    public int getUnreadMessageCount(Long userId) {
        // 逐个会话取值：get() 会优先读缓存、缓存缺失时回源数据库，
        // 不能因为 Redis Hash 非空就直接返回，否则重启后只恢复了部分会话会少算未读。
        int sum = 0;
        List<ImConversationMember> members = memberMapper.selectList
                (Wrappers.<ImConversationMember>lambdaQuery()
                        .eq(ImConversationMember::getUserId, userId)
                        .isNull(ImConversationMember::getLeftAt));
        for (ImConversationMember member : members) {
            long readSeq = member.getReadSeq() == null ? 0 : member.getReadSeq();
            sum += get(userId, member.getConversationId(), readSeq);
        }
        return sum;
    }

    public void increment(Long userId, long conversationId, int delta) {
        redis.opsForHash().increment(key(userId), String.valueOf(conversationId), delta);
    }

    public void reset(Long userId, Long conversationId) {
        redis.opsForHash().put(key(userId), String.valueOf(conversationId), "0");
    }
}
