package com.syh.imhub.modules.user.controller;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.syh.imhub.common.context.UserContext;
import com.syh.imhub.common.exception.BizException;
import com.syh.imhub.common.exception.ErrorCode;
import com.syh.imhub.common.result.R;
import com.syh.imhub.infra.ws.PresenceService;
import com.syh.imhub.modules.agent.service.AgentPresenceService;
import com.syh.imhub.modules.auth.service.AuthService;
import com.syh.imhub.modules.user.entity.ImUser;
import com.syh.imhub.modules.user.mapper.ImUserMapper;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;


@RequestMapping("/api/users")
@RestController
public class UserController {
    private final ImUserMapper userMapper;
    private final PresenceService presence;
    private final AgentPresenceService agentPresence;
    private final AuthService authService;

    public UserController(ImUserMapper userMapper, PresenceService presence,
                          AgentPresenceService agentPresence, AuthService authService) {
        this.userMapper = userMapper;
        this.presence = presence;
        this.agentPresence = agentPresence;
        this.authService = authService;
    }


    public record UserBrief(Long id, String username, String nickname, String avatar, String role,
                            // online 由 PresenceService 实时计算；maxSessions 是并发接待上限
                            String skillGroup, boolean online, Integer maxSessions){}

    public record ProfileReq(String nickname ,String avatar){}

    @GetMapping
    public R<List<UserBrief>> getUser(String keyword){
        //只取status=1的用户
        LambdaQueryWrapper<ImUser> wrapper = Wrappers.<ImUser>lambdaQuery().eq(ImUser::getStatus, 1);
        //判断keyword是否为空
        if (keyword != null && !keyword.isBlank()) {
            //模糊查询用户名
            wrapper.and(w->w
                    .like(ImUser::getUsername, keyword)
                    .or()
                    .like(ImUser::getNickname, keyword));
        }
        //只取前50条
        wrapper.last("limit 50");
        return R.ok(userMapper.selectList(wrapper).stream().map(this::toBrief).toList());
    }

    private UserBrief toBrief(ImUser user) {
        // 坐席的 online 必须看 cs:agent:hb 心跳，不能看普通用户的 im:online；
        // 否则坐席把开关切到离线、但 WS 还连着时，转接列表仍会显示在线，点转接却 409。
        boolean agentRole = "AGENT".equals(user.getRole()) || "SUPERVISOR".equals(user.getRole());
        boolean online = agentRole ? agentPresence.isOnline(user.getId()) : presence.isOnline(user.getId());
        return new UserBrief(
                user.getId(),
                user.getUsername(),
                user.getNickname(),
                user.getAvatar(),
                user.getRole(),
                user.getSkillGroup(),
                online,
                user.getMaxSessions()
        );
    }

    @GetMapping("/me")
    public R<UserBrief> getMe() {
        return R.ok(toBrief(userMapper.selectById(UserContext.userId())));
    }

    @GetMapping("/agents")
    public R<List<UserBrief>> agents() {
        return R.ok(userMapper.selectList(Wrappers.<ImUser>lambdaQuery()
                .in(ImUser::getRole, List.of("AGENT", "SUPERVISOR", "ADMIN"))
                .eq(ImUser::getStatus, 1))
                .stream().map(this::toBrief).toList());
    }



    @PatchMapping("/me")//局部更新用patch
    public R<Map<String, Object>> update(@RequestBody ProfileReq req) {
        Long userId = UserContext.userId();
        ImUser update = new ImUser();
        update.setId(userId);
        //校验昵称和头像
        if(req.nickname != null){
            //空白或超长则不更新
            if (req.nickname.isBlank() || req.nickname.length() > 24) {
                throw BizException.of(ErrorCode.PARAM_INVALID, "昵称长度需为 1-24 位");
            }
            update.setNickname(req.nickname);
        }
        if(req.avatar != null){
            update.setAvatar(req.avatar);
        }
        //更新用户信息
        userMapper.updateById(update);
        return R.ok(Map.of("user",authService.me(userId)));
    }

}
