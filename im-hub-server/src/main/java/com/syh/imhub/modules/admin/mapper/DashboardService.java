package com.syh.imhub.modules.admin.mapper;

import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.util.LinkedHashMap;
import java.util.Map;

@Service
public class DashboardService {

    private final JdbcTemplate jdbcTemplate;
    private final StringRedisTemplate redis;

    public DashboardService(JdbcTemplate jdbcTemplate, StringRedisTemplate redis) {
        this.jdbcTemplate = jdbcTemplate;
        this.redis = redis;
    }

    public Map<String, Object> overview() {
// 用 LinkedHashMap 保序输出，保证接口字段顺序稳定
        Map<String, Object> result = new LinkedHashMap<>();
        // 今日新建会话数：按排队时间 queued_at 落在今天统计
        result.put("todaySessions", jdbcTemplate.queryForObject(
                // SQL：cs_session 中排队日期等于今天的记录数
                "SELECT COUNT(*) FROM cs_session WHERE DATE(queued_at) = CURDATE()", Integer.class));
        // 进行中会话数：status=2 表示坐席已接入、会话进行中
        result.put("activeSessions", jdbcTemplate.queryForObject(
                // SQL：按状态码 2 统计当前仍在服务的会话
                "SELECT COUNT(*) FROM cs_session WHERE status = 2", Integer.class));
        // 今日消息量：今天产生的消息条数（含所有会话）
        result.put("todayMessages", jdbcTemplate.queryForObject(
                // SQL：im_message 按创建日期统计
                "SELECT COUNT(*) FROM im_message WHERE DATE(created_at) = CURDATE()", Integer.class));
        // 今日新建工单数：排除逻辑删除的工单
        result.put("todayTickets", jdbcTemplate.queryForObject(
                // SQL：ticket 表 deleted=0 且创建日期为今天
                "SELECT COUNT(*) FROM ticket WHERE deleted = 0 AND DATE(created_at) = CURDATE()", Integer.class));
        // 平均满意度：仅统计已评价（satisfaction 非空）的会话，保留两位小数
        result.put("avgSatisfaction", jdbcTemplate.queryForObject(
                // SQL：AVG 聚合后四舍五入；无评价时返回 null
                "SELECT ROUND(AVG(satisfaction), 2) FROM cs_session WHERE satisfaction IS NOT NULL", Double.class));
        // 平均首次响应时长（秒）：从排队到首次响应的时间差均值
        result.put("avgFirstResponseSeconds", jdbcTemplate.queryForObject(
                // SQL：TIMESTAMPDIFF 计算秒差再取平均
                "SELECT ROUND(AVG(TIMESTAMPDIFF(SECOND, queued_at, first_response_at))) FROM cs_session "
                        // 只统计已产生首次响应的会话，未接起的会话不计入
                        + "WHERE first_response_at IS NOT NULL", Double.class));
        // 在线坐席数：cs:agent:online 集合的元素个数（坐席上线时写入），key 不存在时返回 0
        result.put("agentsOnline", redis.opsForSet().size("cs:agent:online"));
        // 排队总人数累加器，下面按技能组逐个累加
        long queue = 0;
        // 取出所有存在排队队列的技能组名集合（cs:queue:groups）
        var groups = redis.opsForSet().members("cs:queue:groups");
        // 没有技能组（或 Redis 返回 null）就跳过，queueSize 保持 0
        if (groups != null) {
            // 逐技能组累加各自等待队列长度
            for (String group : groups) {
                // 读该技能组排队 ZSet 的成员数（score 是入队时间戳），只取个数不取明细
                Long size = redis.opsForZSet().zCard("cs:queue:" + group);
                // 累加；zCard 返回 null 时按 0 处理，避免拆箱空指针
                queue += size == null ? 0 : size;
            }
        }
        // 总排队人数：所有技能组等待队列长度之和
        result.put("queueSize", queue);
        // 用户规模分布：按角色分组统计未删除用户数
        result.put("users", jdbcTemplate.queryForList(
                // SQL：im_user 按 role 分组，返回 role 与人数 n 两列
                "SELECT role, COUNT(*) AS n FROM im_user WHERE deleted = 0 GROUP BY role"));
        // 近 7 日会话趋势：按天统计新建会话数，返回 day（MM-dd）与 sessions 两字段
        result.put("todayTrend", jdbcTemplate.queryForList("""
                SELECT DATE_FORMAT(queued_at, '%m-%d') AS day, COUNT(*) AS sessions
                FROM cs_session WHERE queued_at >= DATE_SUB(CURDATE(), INTERVAL 6 DAY)
                GROUP BY day ORDER BY day
                """));
        // 满意度分布：按星级分组统计会话数，供前端画柱状图
        result.put("satisfactionDist", jdbcTemplate.queryForList("""
                SELECT satisfaction AS stars, COUNT(*) AS n FROM cs_session
                WHERE satisfaction IS NOT NULL GROUP BY satisfaction ORDER BY satisfaction
                """));
        // 返回看板数据（LinkedHashMap 保持字段顺序）
        return result;
    }
}
