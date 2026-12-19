package com.syh.imhub.infra.config;

import com.syh.imhub.modules.user.entity.ImUser;
import com.syh.imhub.modules.user.mapper.ImUserMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.CommandLineRunner;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.core.annotation.Order;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.stereotype.Component;

/**
 * 空库启动时写入演示账号，密码统一 demo123。
 * 只要 im_user 已有任意数据就整体跳过，不会影响已有环境。
 */
@Component
@Order(1)
@ConditionalOnProperty(name = "im.seed.enabled", havingValue = "true", matchIfMissing = true)
public class DataSeeder implements CommandLineRunner {

    private static final Logger log = LoggerFactory.getLogger(DataSeeder.class);
    private final ImUserMapper userMapper;
    private final BCryptPasswordEncoder encoder = new BCryptPasswordEncoder();

    public DataSeeder(ImUserMapper userMapper) {
        this.userMapper = userMapper;
    }

    @Override
    public void run(String... args) {
        Long count = userMapper.selectCount(null);
        if (count != null && count > 0) {
            log.info("用户表已有数据，跳过演示账号初始化");
            return;
        }
        seed("demo", "林小满", "USER", 1);
        seed("agent1", "陈屿", "AGENT", 5);
        seed("agent2", "苏晚", "AGENT", 5);
        seed("supervisor", "周野", "SUPERVISOR", 5);
        seed("admin", "顾清", "ADMIN", 1);
        seed("guest", "访客用户", "USER", 1);
        log.info("演示账号初始化完成，密码统一为 demo123");
    }

    private void seed(String username, String nickname, String role, int maxSessions) {
        ImUser user = new ImUser();
        user.setUsername(username);
        user.setPassword(encoder.encode("demo123"));
        user.setNickname(nickname);
        user.setAvatar("");
        user.setRole(role);
        user.setSkillGroup("default");
        user.setMaxSessions(maxSessions);
        user.setStatus(1);
        user.setDeleted(0);
        userMapper.insert(user);
    }
}