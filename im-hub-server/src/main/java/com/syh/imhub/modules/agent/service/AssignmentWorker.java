package com.syh.imhub.modules.agent.service;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ZSetOperations;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.util.Set;

// 排队分配 worker：整个「自动分配」的驱动轮子，每 2 秒转一次
// 一轮流程：读 cs:queue:groups 拿到所有技能组 → 对每组 cs:queue:{group} 执行 ZPOPMIN 取最多 5 个
//   → score 是「该会话可被分配的时间戳」：大于当前时间说明还没到期，原样塞回 ZSet 跳过
//   → 到期则调用 CsSessionService.tryAssign 走 CAS 抢单，抢成功由 service 负责从 ZSet 移除
//   → 没人接时 service 会把 score 改为 now+10s 塞回队列，实现 10 秒后重试
//   → tryAssign 抛异常时这里先补回队列（now+5s）再记 warn，避免会话永久卡在「排队中」
// 多实例部署时 ZPOPMIN 是原子操作，同一条会话不会被两个实例同时取到

/**
 * 排队分配 worker：每 2 秒从 ZSet 取到期会话，交给 CsSessionService 做 CAS 抢单。
 */
@Component
public class AssignmentWorker {

    // 日志：记录自动分配异常，会话不会被静默丢弃
    private static final Logger log = LoggerFactory.getLogger(AssignmentWorker.class);

    // Redis 客户端：排队队列是 ZSet，键 cs:queue:{skillGroup}，成员是 sessionId，score 是可分配时间
    private final StringRedisTemplate redis;
    // 会话服务：真正执行「挑坐席 + CAS 抢单 + 通知」的业务逻辑
    private final CsSessionService sessionService;

    // 构造器注入 Redis 与会话服务
    // 参数 redis Redis 模板、sessionService 客服会话服务
    public AssignmentWorker(StringRedisTemplate redis, CsSessionService sessionService) {
        // 保存 Redis 模板引用
        this.redis = redis;
        // 保存会话服务引用
        this.sessionService = sessionService;
    }

    // 定时分配：上一轮结束后固定延迟 2 秒再跑，首次延迟 3 秒（等服务启动完成）
    // 无参数、无返回值；单条会话的失败只记日志，不影响同批其他会话
    @Scheduled(fixedDelay = 2000, initialDelay = 3000)
    public void tick() {
        // 读技能组集合：每个元素对应一个排队 ZSet，create/requeue 时会 SADD 进来
        Set<String> groups = redis.opsForSet().members("cs:queue:groups");
        // 还没有任何会话排过队，直接结束本轮
        if (groups == null || groups.isEmpty()) {
            // 直接返回，下一轮 2 秒后重新读技能组集合
            return;
        }
        // 本轮时间基准，用于判断 score 是否到期（score <= now 才可分配）
        long now = System.currentTimeMillis();
        // 逐组处理，组之间互不影响
        for (String group : groups) {
            // 该技能组的排队 ZSet 键
            String key = "cs:queue:" + group;
            // 原子弹出最多 5 个 score 最小的成员（成员+score 一起返回），并发安全，多实例不会重复取
            Set<ZSetOperations.TypedTuple<String>> tuples = redis.opsForZSet().popMin(key, 5);
            // 该组队列为空，跳过
            if (tuples == null) {
                // continue 跳到下一个技能组，不阻塞其他组
                continue;
            }
            // 逐个处理这次弹出的会话
            for (ZSetOperations.TypedTuple<String> tuple : tuples) {
                // ZSet 成员即 cs_session.id 的字符串形式
                String value = tuple.getValue();
                // score 是该会话「可被分配」的时间戳毫秒
                Double score = tuple.getScore();
                // 成员或分数缺失属于脏数据，跳过（已被 popMin 弹出，不会造成堆积）
                if (value == null || score == null) {
                    // 丢弃这一条：popMin 已把它移出队列，不会堆积
                    continue;
                }
                // score 在未来（如没人接被重置为 now+10s）说明还没到期，原样塞回保持顺序
                if (score > now) {
                    // 用原 score 塞回，保持它相对同批会话的位置
                    redis.opsForZSet().add(key, value, score);
                    // 这条跳过，继续处理同批下一条
                    continue;
                }
                // 到期会话进入分配流程，异常只影响这一条
                try {
                    // 内层 try 专门负责「异常时补回队列」，避免外层 catch 漏掉
                    try {
                        // 挑负载最低的在线坐席并 CAS 抢单；成功会被移出队列，失败会由 service 重置为 now+10s
                        sessionService.tryAssign(Long.valueOf(value));
                    } catch (Exception inner) {
                        // 异常时把会话补回队列，避免永久卡在“排队中”
                        // 先以 now+5s 塞回（短于正常的 10 秒重试），再抛出交给外层记日志
                        redis.opsForZSet().add(key, value, System.currentTimeMillis() + 5000);
                        // 继续抛给外层统一记日志，本轮不再重试这条
                        throw inner;
                    }
                } catch (Exception e) {
                    // 单条会话分配失败只记 warn，含 sessionId 与异常信息，方便定位
                    log.warn("自动分配失败 sessionId={}: {}", value, e.getMessage());
                }
            }
        }
    }
}