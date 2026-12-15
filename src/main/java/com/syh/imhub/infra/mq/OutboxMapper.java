package com.syh.imhub.infra.mq;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Select;

import java.util.List;

@Mapper
public interface OutboxMapper extends BaseMapper<OutboxMessage> {
    @Select("""
            SELECT * FROM outbox_message
            WHERE status = 0 AND (next_retry_at IS NULL OR next_retry_at <= NOW())
            ORDER BY id ASC LIMIT #{limit}
            """)
    List<OutboxMessage> selectPending(int i);
}
