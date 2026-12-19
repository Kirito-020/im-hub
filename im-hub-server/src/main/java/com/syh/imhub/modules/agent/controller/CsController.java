package com.syh.imhub.modules.agent.controller;

import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.syh.imhub.common.context.UserContext;
import com.syh.imhub.common.exception.BizException;
import com.syh.imhub.common.exception.ErrorCode;
import com.syh.imhub.common.result.R;
import com.syh.imhub.modules.agent.dto.CsSessionVO;
import com.syh.imhub.modules.agent.entity.QuickReply;
import com.syh.imhub.modules.agent.mapper.QuickReplyMapper;
import com.syh.imhub.modules.agent.service.CsSessionService;
import org.springframework.web.bind.annotation.*;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/cs")
public class CsController {

    private final CsSessionService sessionService;
    private final QuickReplyMapper quickReplyMapper;

    public CsController(CsSessionService sessionService, QuickReplyMapper quickReplyMapper) {
        this.sessionService = sessionService;
        this.quickReplyMapper = quickReplyMapper;
    }


    private record CreateReq(String skillGroup){}
    @PostMapping("/sessions")
    public R<CsSessionVO> createSession(@RequestBody(required = false) CreateReq req){
        return R.ok(sessionService.createSession(UserContext.userId(),
                req == null ? "default" : sessionService.normalizeGroup(req.skillGroup)));
    }

    @GetMapping("/sessions/{id}/queue")
    public R<Map<String, Object>> queueSession(@PathVariable Long id){
        return R.ok(sessionService.queueSession(id));
    }


    @GetMapping("/sessions/pending")
    public R<List<CsSessionVO>> pending(){
        //先校验角色
        requireAgent();
        return R.ok(sessionService.pending());
    }

    private void requireAgent() {
        if (!UserContext.require().isAgent()) {
            throw BizException.of(ErrorCode.FORBIDDEN, "只有坐席才能访问");
        }
    }

    @PostMapping("/sessions/{id}/accept")
    public R<CsSessionVO> acceptSession(@PathVariable Long id){
        //先校验角色
        requireAgent();
        return R.ok(sessionService.acceptSession(id, UserContext.userId()));
    }

    public record TransferReq(Long targetAgentId){}
    @PostMapping("/sessions/{id}/transfer")
    public R<CsSessionVO> transferSession(@PathVariable Long id, @RequestBody TransferReq req){
        //先校验角色
        requireAgent();
        // 当前登录人作为操作人（用于归属校验），目标坐席来自请求体
        return R.ok(sessionService.transferSession(id, UserContext.userId(), req.targetAgentId));
    }

    public record EndReq(String summary , String tags , String closeReason){}
    @PostMapping("/sessions/{id}/end")
    public R<CsSessionVO> endSession(@PathVariable Long id, @RequestBody(required = false) EndReq req){
        //先校验角色
        requireAgent();
        //避免空指针
        EndReq body = req == null ? new EndReq("", "", "") : req;
        return R.ok(sessionService.endSession(id, UserContext.userId(), body.summary, body.tags, body.closeReason));
    }

    public record RateReq(Integer stars){}
    @PostMapping("/sessions/{id}/rate")
    public R<Void> rateSession(@PathVariable Long id, @RequestBody RateReq req){
        //stars为空时，默认5星
        sessionService.rateSession(id, UserContext.userId(), req.stars == null ? 5 : req.stars);
        return R.ok();
    }

    @GetMapping("/sessions/mine")
    public R<List<CsSessionVO>> mySessions(){
        //先校验角色
        requireAgent();
        return R.ok(sessionService.mySessions(UserContext.userId()));
    }

    @GetMapping("/sessions/my-history")
    public R<List<CsSessionVO>> myHistory(){
        return R.ok(sessionService.mySessionsAsUser(UserContext.userId()));
    }

    public record onlineReq(Boolean online){}
    @PostMapping("/agent/online")
    public R<Map<String, Object>> agentOnline(@RequestBody onlineReq req){
        //先校验角色
        requireAgent();
        // online 为 null 按上线处理（前端不传即默认上线）
        boolean online = req.online() == null || req.online();
        sessionService.agentOnline(UserContext.userId(), online);
        return R.ok(Map.of("online", online));
    }

    @GetMapping("/agent/stats")
    public R<Map<String, Object>> agentStats(){
        //先校验角色
        requireAgent();
        return R.ok(sessionService.agentStats(UserContext.userId()));
    }

    @GetMapping("/quick-replies")
    public R<List<QuickReply>> quickReplies(){
        requireAgent();
        // 当前登录人 id，用于过滤出「公共 + 本人」两类话术
        Long userId = UserContext.userId();
        // 用 MyBatis-Plus 条件构造器拼 (owner_id = 0 OR owner_id = 当前用户)，并按 sort 升序
        return R.ok(quickReplyMapper.selectList(Wrappers.<QuickReply>lambdaQuery()
                .and(w -> w.eq(QuickReply::getOwnerId, 0L)
                        .or().eq(QuickReply::getOwnerId, userId))
                .orderByAsc(QuickReply::getSort)));
    }

    public record QuickReplyReq(String content, String groupName){}
    @PostMapping("/quick-replies")
    public R<QuickReply> createQuickReply(@RequestBody QuickReplyReq req){
        // 先校验角色
        requireAgent();
        //content 不能为空
        if (req.content == null || req.content.isBlank()) {
            throw BizException.of(ErrorCode.PARAM_INVALID, "内容不能为空");
        }
        QuickReply quickReply = new QuickReply();
        quickReply.setContent(req.content.trim());
        quickReply.setGroupName(req.groupName == null ? "默认" : req.groupName());
        quickReply.setOwnerId(UserContext.userId());
        quickReply.setSort(0);
        quickReply.setCreatedAt(LocalDateTime.now());
        quickReplyMapper.insert(quickReply);
        return R.ok(quickReply);
    }

    @DeleteMapping("/quick-replies/{id}")
    public R<Void> deleteQuickReply(@PathVariable Long id){
        // 物理删除，条件为 id + (owner_id = 当前用户 OR owner_id = 0)
        quickReplyMapper.delete(Wrappers.<QuickReply>lambdaQuery()
                .eq(QuickReply::getId, id)
                .and(w -> w.eq(QuickReply::getOwnerId, UserContext.userId())
                        .or().eq(QuickReply::getOwnerId, 0L)));
        // 删除条数为 0（无权限或已删除）也返回成功，不泄露记录是否存在
        return R.ok();
    }
}
