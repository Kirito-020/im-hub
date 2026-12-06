package com.syh.imhub.modules.ticket.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.syh.imhub.modules.ticket.entity.TicketLog;
import org.apache.ibatis.annotations.Mapper;

// 工单流转日志 Mapper：只继承 MyBatis-Plus BaseMapper，没有手写 SQL
// 唯一写入口是 TicketService.writeLog 的 insert；读取用 selectList 按 ticket_id 过滤、按 id 升序还原时间线
// ticket_log 只增不改不删，没有 update/delete 调用；没有逻辑删除列，查询不会自动加 deleted 条件
// 审计列表（SLA_UPGRADE/REOPEN/CLOSE）走 TicketStatsService 的 JdbcTemplate 联表查询，不经过这里
@Mapper
public interface TicketLogMapper extends BaseMapper<TicketLog> {
}