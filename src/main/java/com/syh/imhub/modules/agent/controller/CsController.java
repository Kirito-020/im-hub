package com.syh.imhub.modules.agent.controller;

import com.syh.imhub.common.context.UserContext;
import com.syh.imhub.common.exception.BizException;
import com.syh.imhub.common.exception.ErrorCode;
import com.syh.imhub.common.result.R;
import com.syh.imhub.modules.agent.dto.CsSessionVO;
import com.syh.imhub.modules.agent.service.CsSessionService;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/cs")
public class CsController {

    private final CsSessionService sessionService;

    public CsController(CsSessionService sessionService) {
        this.sessionService = sessionService;
    }


    private record CreateReq(String skillGroup){}
    @PostMapping("/session")
    public R<CsSessionVO> createSession(@RequestBody(required = false) CreateReq req){
        return R.ok(sessionService.createSession(UserContext.userId(),
                req == null ? "default" : sessionService.normalizeGroup(req.skillGroup)));
    }

    @GetMapping("/session/{id}/queue")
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

    @PostMapping("/session/{id}/accept")
    public R<CsSessionVO> acceptSession(@PathVariable Long id){
        //先校验角色
        requireAgent();
        return R.ok(sessionService.acceptSession(id, UserContext.userId()));
    }
}
