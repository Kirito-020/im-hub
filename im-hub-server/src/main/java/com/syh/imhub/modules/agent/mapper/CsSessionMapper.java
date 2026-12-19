package com.syh.imhub.modules.agent.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.syh.imhub.modules.agent.entity.CsSession;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

import java.util.Collection;
import java.util.List;

public interface CsSessionMapper extends BaseMapper<CsSession> {

    @Select("SELECT COUNT(*) FROM cs_session WHERE agent_id = #{agentId} AND status = 2")
    int countActiveByAgent(@Param("agentId") Long agentId);

    @Update("UPDATE cs_session SET agent_id = #{agentId}, status = 2 , accepted_at = now() " +
            "WHERE id = #{sessionId} AND agent_id IS NULL AND status = 1")
    int acceptCas(@Param("sessionId") Long sessionId, @Param("agentId") Long agentId);

    @Select("SELECT * FROM cs_session WHERE agent_id = #{agentId} AND status = 2")
    List<CsSession> selectActiveByAgent(@Param("agentId") Long agentId);
}
