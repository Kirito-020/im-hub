package com.syh.imhub.modules.ticket.service;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

@Service
public class TicketStatsService {
    private final JdbcTemplate jdbcTemplate;

    public TicketStatsService(JdbcTemplate jdbcTemplate) {
        this.jdbcTemplate = jdbcTemplate;
    }

    public List<Map<String, Object>> auditLogs(int limit) {
        // 联表查询：日志字段 + 工单号 + 标题，LIMIT 用占位符防止拼接
        return jdbcTemplate.queryForList("""
                SELECT l.id, l.ticket_id, l.action, l.remark, l.created_at, t.ticket_no, t.title
                FROM ticket_log l JOIN ticket t ON t.id = l.ticket_id
                WHERE l.action IN ('SLA_UPGRADE', 'REOPEN', 'CLOSE')
                ORDER BY l.id DESC LIMIT ?
                """, limit);
    }

    public Map<String, Object> overview() {
        // 结果容器，LinkedHashMap 保持插入顺序
        Map<String, Object> result = new LinkedHashMap<>();
        // 各状态计数容器，同样保持 SQL 返回顺序
        Map<String, Integer> byStatus = new LinkedHashMap<>();
        // 按状态分组统计未删除工单数量
        for (Map<String, Object> row : jdbcTemplate.queryForList(
                "SELECT status, COUNT(*) AS n FROM ticket WHERE deleted = 0 GROUP BY status")) {
            // 状态名转字符串做 key，COUNT(*) 结果是 Number，统一转 int
            byStatus.put(String.valueOf(row.get("status")), ((Number) row.get("n")).intValue());
        }
        // 写入状态分布
        result.put("byStatus", byStatus);
        // 工单总数（不含逻辑删除）
        Integer total = jdbcTemplate.queryForObject("SELECT COUNT(*) FROM ticket WHERE deleted = 0", Integer.class);
        // 今日新增：按 created_at 的日期等于数据库当前日期
        Integer today = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM ticket WHERE deleted = 0 AND DATE(created_at) = CURDATE()", Integer.class);
        // 已超时工单数：sla_breached = 1
        Integer breached = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM ticket WHERE deleted = 0 AND sla_breached = 1", Integer.class);
        // 平均首次响应秒数：创建时间到首次响应时间的秒差平均值，未响应工单不计入
        Double avgFirstResponse = jdbcTemplate.queryForObject(
                "SELECT AVG(TIMESTAMPDIFF(SECOND, created_at, first_response_at)) FROM ticket "
                        + "WHERE deleted = 0 AND first_response_at IS NOT NULL", Double.class);
        // 写入工单总数
        result.put("total", total);
        // 写入今日新增
        result.put("today", today);
        // 写入超时数量
        result.put("breached", breached);
        // 超时率：总数为 0 或为空时返回 0，避免除零
        result.put("breachRate", total == null || total == 0 ? 0 : (breached == null ? 0 : breached * 1.0 / total));
        // 平均响应秒数四舍五入成整数，无样本时给 0
        result.put("avgFirstResponseSeconds", avgFirstResponse == null ? 0 : Math.round(avgFirstResponse));
        // 优先级分布：按 priority 分组并升序，前端画柱状图
        result.put("priorityDist", jdbcTemplate.queryForList(
                "SELECT priority, COUNT(*) AS n FROM ticket WHERE deleted = 0 GROUP BY priority ORDER BY priority"));
        // 最近 7 天新增趋势：按天格式化后分组，day 为 MM-dd 字符串
        result.put("trend", jdbcTemplate.queryForList("""
                SELECT DATE_FORMAT(created_at, '%m-%d') AS day, COUNT(*) AS n
                FROM ticket WHERE deleted = 0 AND created_at >= DATE_SUB(CURDATE(), INTERVAL 6 DAY)
                GROUP BY day ORDER BY day
                """));
        // 返回全部看板指标
        return result;
    }
}
