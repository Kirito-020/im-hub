package com.syh.imhub.modules.ticket.controller;

import com.syh.imhub.common.context.UserContext;
import com.syh.imhub.common.exception.BizException;
import com.syh.imhub.common.exception.ErrorCode;
import com.syh.imhub.common.result.PageResult;
import com.syh.imhub.common.result.R;
import com.syh.imhub.modules.ticket.dto.TicketVO;
import com.syh.imhub.modules.ticket.service.TicketService;
import com.syh.imhub.modules.ticket.service.TicketStatsService;
import org.springframework.web.bind.annotation.*;

import java.util.Map;

@RestController
@RequestMapping("/api/tickets")
public class TicketController {

    private final TicketStatsService ticketStatsService;
    private final TicketService ticketService;

    public TicketController(TicketStatsService ticketStatsService, TicketService ticketService) {
        this.ticketStatsService = ticketStatsService;
        this.ticketService = ticketService;
    }

    @GetMapping
    public R<PageResult<TicketVO>> list(@RequestParam(required = false) String status,
                                        @RequestParam(defaultValue = "1") long page,
                                        @RequestParam(defaultValue = "10") long size,
                                        @RequestParam(required = false) String keyword) {
        UserContext.Principal principal = UserContext.require();
        return R.ok(ticketService.list(principal.userId(), principal.role(), status, page, Math.min(size, 100), keyword));
    }

    @GetMapping("/statistics")
    public R<Map<String, Object>> statistics() {
        return R.ok(ticketStatsService.overview());
    }

    @GetMapping("/{id}")
    public R<TicketVO> detail(@PathVariable Long id) {
        UserContext.Principal principal = UserContext.require();
        return R.ok(ticketService.detail(principal.userId(), principal.role(), id));
    }

    public record CreateCmd(String title, String description, String category, Integer priority,
                            Long assigneeId, Long conversationId) {
    }
    @PostMapping
    public R<TicketVO> create(@RequestBody CreateCmd cmd) {
        return R.ok(ticketService.create(UserContext.userId(), cmd));
    }

    public record AssignReq(Long assigneeId) {
    }
    @PutMapping("/{id}/assign")
    public R<TicketVO> assign(@PathVariable Long id, @RequestBody AssignReq cmd) {
        requireAgent();
        return R.ok(ticketService.assign(UserContext.userId(), id, cmd.assigneeId()));
    }

    public record ResponseReq(String remark) {
    }
    @PostMapping("/{id}/response")
    public R<TicketVO> response(@PathVariable Long id, @RequestBody(required = false) ResponseReq req) {
        requireAgent();
        return R.ok(ticketService.response(UserContext.userId(), id, req == null ? "首次响应" : req.remark()));
    }

    private void requireAgent() {
        if (!UserContext.require().isAgent()) {
            throw BizException.of(ErrorCode.FORBIDDEN, "只有坐席才能进行此操作");
        }
    }

    @PostMapping("/{id}/resolve")
    public R<TicketVO> resolve(@PathVariable Long id, @RequestBody(required = false) ResponseReq req) {
        requireAgent();
        return R.ok(ticketService.resolve(UserContext.userId(), id , req == null ? "已解决" : req.remark()));
    }

    @PostMapping("/{id}/close")
    public R<TicketVO> close(@PathVariable Long id, @RequestBody(required = false) ResponseReq req) {
        requireAgent();
        return R.ok(ticketService.close(UserContext.userId(), id, req == null ? "关闭" : req.remark()));
    }

    @PostMapping("/{id}/reopen")
    public R<TicketVO> reopen(@PathVariable Long id, @RequestBody(required = false) ResponseReq req) {
        UserContext.Principal principal = UserContext.require();
        return R.ok(ticketService.reopen(principal.userId(), principal.role(),
                id, req == null ? "已重新打开" : req.remark()));
    }

    @PostMapping("/{id}/comment")
    public R<TicketVO> comment(@PathVariable Long id, @RequestBody ResponseReq req) {
        UserContext.Principal principal = UserContext.require();
        return R.ok(ticketService.comment(principal.userId(), principal.role(), id, req.remark()));
    }
}
