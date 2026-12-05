package com.syh.imhub.modules.notify.controller;

import com.syh.imhub.common.context.UserContext;
import com.syh.imhub.common.result.R;
import com.syh.imhub.modules.notify.entity.Notification;
import com.syh.imhub.modules.notify.service.NotificationService;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/notifications")
public class NitificationController {

    private final NotificationService notificationService;

    public NitificationController(NotificationService notificationService) {
        this.notificationService = notificationService;
    }

    @GetMapping
    public R<List<Notification>> list(@RequestParam(defaultValue = "false") boolean unreadOnly) {
        return R.ok(notificationService.list(UserContext.userId(), unreadOnly));
    }

    @GetMapping("/unread-count")
    public R<Map<String, Object>> unreadCount() {
        return R.ok(Map.of("count",notificationService.unreadCount(UserContext.userId())));
    }

    @PostMapping("/{id}/read")
    public R<Void> read(@PathVariable Long id) {
        notificationService.markRead(id, UserContext.userId());
        return R.ok();
    }

    @PostMapping("/read-all")
    public R<Void> readAll() {
        notificationService.markAllRead(UserContext.userId());
        return R.ok();
    }
}
