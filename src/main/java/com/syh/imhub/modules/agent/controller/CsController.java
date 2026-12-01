package com.syh.imhub.modules.agent.controller;

import com.syh.imhub.common.context.UserContext;
import com.syh.imhub.common.result.R;
import com.syh.imhub.modules.agent.dto.CsSessionVO;
import com.syh.imhub.modules.agent.service.CsSessionService;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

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
}
