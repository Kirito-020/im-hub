package com.syh.imhub.modules.agent.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.syh.imhub.modules.agent.entity.CsSession;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

public interface CsSessionMapper extends BaseMapper<CsSession> {

    @Select("SELECT COUNT(*) FROM cs_session WHERE agent_id = #{agentId} AND status = 2")
    int countActiveByAgent(Long agentId);

    @Update("UPDATE cs_session SET agent_id = #{agentId}, status = 2 , accepted_at = now() " +
            "WHERE id = #{sessionId} AND agent_id IS NULL AND status = 1")
    int acceptCas(Long sessionId, Long agentId);
}
