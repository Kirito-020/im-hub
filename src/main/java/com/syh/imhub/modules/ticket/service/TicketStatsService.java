package com.syh.imhub.modules.ticket.service;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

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
}
