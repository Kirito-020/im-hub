package com.syh.imhub.modules.admin.controller;

import com.baomidou.mybatisplus.core.metadata.IPage;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.baomidou.mybatisplus.extension.plugins.pagination.Page;
import com.syh.imhub.common.context.UserContext;
import com.syh.imhub.common.exception.BizException;
import com.syh.imhub.common.exception.ErrorCode;
import com.syh.imhub.common.result.PageResult;
import com.syh.imhub.common.result.R;
import com.syh.imhub.modules.admin.entity.SensitiveWord;
import com.syh.imhub.modules.admin.mapper.DashboardService;
import com.syh.imhub.modules.admin.mapper.SensitiveWordMapper;
import com.syh.imhub.modules.admin.service.SensitiveWordService;
import com.syh.imhub.modules.ticket.service.TicketStatsService;
import org.springframework.web.bind.annotation.*;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/admin")
public class AdminController {

    private final SensitiveWordMapper sensitiveWordMapper;
    private final SensitiveWordService sensitiveWordService;
    private final DashboardService dashboardService;
    private final TicketStatsService ticketStatsService;



    public AdminController(SensitiveWordMapper sensitiveWordMapper, SensitiveWordService sensitiveWordService, DashboardService dashboardService, TicketStatsService ticketStatsService) {
        this.sensitiveWordMapper = sensitiveWordMapper;
        this.sensitiveWordService = sensitiveWordService;
        this.dashboardService = dashboardService;
        this.ticketStatsService = ticketStatsService;
    }

    @GetMapping("/sensitive-words")
    public R<PageResult<SensitiveWord>> words(@RequestParam(defaultValue = "1") long page,
                                              @RequestParam(defaultValue = "20") long size,
                                              @RequestParam (required = false) String keyword){
        // 鉴权：非 ADMIN 角色在这里直接抛 FORBIDDEN，后面的查询不会执行
        requireAdmin();
        // 构造查询条件：默认按主键倒序，最新入库的词排在最前
        var wrapper = Wrappers.<SensitiveWord>lambdaQuery().orderByDesc(SensitiveWord::getId);
        // 关键词非空时追加词面模糊匹配，空串/纯空白视为不过滤
        if (keyword != null && !keyword.isBlank()) {
            // 在 word 字段上做 like 模糊匹配（参数由 MyBatis 预编译，无注入风险）
            wrapper.like(SensitiveWord::getWord, keyword);
        }
        // 执行分页查询：size 取请求值与 100 的较小值，防止一次拉全表
        IPage<SensitiveWord> result = sensitiveWordMapper.selectPage(new Page<>(page, Math.min(size, 100)), wrapper);
        // 回传统一分页结构；注意回显的 page/size 是请求原值，不是实际截断后的 size
        return R.ok(new PageResult<>(result.getTotal(), page, size, result.getRecords()));
    }

    public record WordReq(String word, String category , Integer action) {}
    @PostMapping("/sensitive-words")
    public R<SensitiveWord> addWord(@RequestBody WordReq req) {
        requireAdmin();
        //word 不能为空
        if (req.word == null || req.word.isBlank()) {
            throw BizException.of(ErrorCode.PARAM_INVALID, "词面不能为空");
        }
        SensitiveWord word = new SensitiveWord();
        word.setWord(req.word.trim());
        word.setCategory(req.category == null ? "default" : req.category);
        // 未指定动作时默认 1（拦截），处置最保守
        word.setAction(req.action == null ? 1 : req.action);
        word.setCreatedAt(LocalDateTime.now());
        word.setEnabled(1);
        sensitiveWordMapper.insert(word);
        // 重建 DFA：过滤线程立即用上新词库，无需重启
        sensitiveWordService.reload();
        return R.ok(word);
    }

    @PutMapping("/sensitive-words/{id}")
    public R<SensitiveWord> updateWord(@PathVariable Long id, @RequestBody WordReq req) {
        requireAdmin();
        SensitiveWord update = new SensitiveWord();
        update.setId(id);
        if(req.word != null && !req.word.isBlank()){
            update.setWord(req.word.trim());
        }
        if(req.category != null){
            update.setCategory(req.category);
        }
        if(req.action != null){
            update.setAction(req.action);
        }
        sensitiveWordMapper.updateById(update);
        sensitiveWordService.reload();
        return R.ok(update);
    }

    @DeleteMapping("/sensitive-words/{id}")
    public R<Void> deleteWord(@PathVariable Long id) {
        requireAdmin();
        sensitiveWordMapper.deleteById(id);
        sensitiveWordService.reload();
        return R.ok();
    }

    @GetMapping("/dashboard")
    public R<Map<String, Object>> dashboard() {
        requireAdmin();
        return R.ok(dashboardService.overview());
    }


    @GetMapping("/audit-logs")
    public R<List<Map<String, Object>>> auditLogs(@RequestParam(defaultValue = "20") int limit) {
        requireAdmin();
        return R.ok(ticketStatsService.auditLogs(limit));
    }

    private void requireAdmin() {
        if(!UserContext.require().isAdmin()){
            throw BizException.of(ErrorCode.FORBIDDEN, "无权访问");
        }
    }


}
