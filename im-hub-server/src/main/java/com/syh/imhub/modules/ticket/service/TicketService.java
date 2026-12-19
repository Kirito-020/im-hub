package com.syh.imhub.modules.ticket.service;

import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.baomidou.mybatisplus.extension.plugins.pagination.Page;
import com.syh.imhub.common.exception.BizException;
import com.syh.imhub.common.exception.ErrorCode;
import com.syh.imhub.common.result.PageResult;
import com.syh.imhub.infra.config.KafkaConfig;
import com.syh.imhub.infra.mq.EventPublisher;
import com.syh.imhub.modules.notify.service.NotificationService;
import com.syh.imhub.modules.ticket.controller.TicketController;
import com.syh.imhub.modules.ticket.dto.TicketVO;
import com.syh.imhub.modules.ticket.entity.Ticket;
import com.syh.imhub.modules.ticket.entity.TicketLog;
import com.syh.imhub.modules.ticket.mapper.TicketLogMapper;
import com.syh.imhub.modules.ticket.mapper.TicketMapper;
import com.syh.imhub.modules.user.entity.ImUser;
import com.syh.imhub.modules.user.mapper.ImUserMapper;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Duration;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Map;
import java.util.Objects;

@Service
public class TicketService {

    // 状态：新建待处理（没有指定处理人时使用）
    public static final String OPEN = "OPEN";
    // 状态：处理中（分配了处理人，或坐席执行了首次响应）
    public static final String PROCESSING = "PROCESSING";
    // 状态：待用户回复（当前只在 close 的前置校验里被允许作为来源态）
    public static final String PENDING_USER = "PENDING_USER";
    // 状态：已解决（写 resolved_at，并按是否超时回填 sla_breached）
    public static final String RESOLVED = "RESOLVED";
    // 状态：已关闭（终态，close 幂等，重复关闭直接返回）
    public static final String CLOSED = "CLOSED";
    // 状态：重新打开（reopen 从 RESOLVED/CLOSED 进入，重算两个 SLA 时限并重新入 ZSet）
    public static final String REOPENED = "REOPENED";

    private final Duration p1;
    // P2 的 SLA 基础时长，来自配置 im.sla.p2
    private final Duration p2;
    // P3 的 SLA 基础时长，来自配置 im.sla.p3
    private final Duration p3;
    // P4 的 SLA 基础时长，来自配置 im.sla.p4（优先级最低）
    private final Duration p4;
    private final TicketMapper ticketMapper;
    private final ImUserMapper userMapper;
    private final TicketLogMapper logMapper;
    private final StringRedisTemplate redis;
    private final EventPublisher eventPublisher;
    private final NotificationService notificationService;


    public TicketService(@Value("${im.sla.p1}") Duration p1, @Value("${im.sla.p2}") Duration p2,
                         @Value("${im.sla.p3}") Duration p3, @Value("${im.sla.p4}") Duration p4,
                         TicketMapper ticketMapper, ImUserMapper userMapper, TicketLogMapper logMapper, StringRedisTemplate redis, EventPublisher eventPublisher, NotificationService notificationService) {
        this.p1 = p1;
        this.p2 = p2;
        this.p3 = p3;
        this.p4 = p4;
        this.ticketMapper = ticketMapper;
        this.userMapper = userMapper;
        this.logMapper = logMapper;
        this.redis = redis;
        this.eventPublisher = eventPublisher;
        this.notificationService = notificationService;
    }

    public PageResult<TicketVO> list(Long userId, String role, String status, long page, long size, String keyword) {
        // 条件构造器，按需叠加条件
        var wrapper = Wrappers.<Ticket>lambdaQuery();
        // 普通用户只能看自己提交的工单
        if ("USER".equals(role)) {
            // 按创建人过滤
            wrapper.eq(Ticket::getCreatorId, userId);
        } else if ("AGENT".equals(role)) {
            // 坐席看「分给我的」+「还没分配的公共池」两类工单
            wrapper.and(w -> w.eq(Ticket::getAssigneeId, userId)
                    .or().isNull(Ticket::getAssigneeId));
        }
        // 状态过滤（主管/管理员不传状态时看全部）
        if (status != null && !status.isBlank()) {
            // 精确匹配状态字符串
            wrapper.eq(Ticket::getStatus, status);
        }
        // 关键字过滤：标题或工单号包含关键字
        if (keyword != null && !keyword.isBlank()) {
            // 用括号把 or 条件包起来，避免和前面的角色条件串成错误的 OR
            wrapper.and(w -> w.like(Ticket::getTitle, keyword).or().like(Ticket::getTicketNo, keyword));
        }
        // 新工单排前面（id 自增即时间序）
        wrapper.orderByDesc(Ticket::getId);
        // 分页查询，MyBatis-Plus 分页插件会自动 count
        Page<Ticket> result = ticketMapper.selectPage(new Page<>(page, size), wrapper);
        // 列表页不带日志，withLogs = false，避免 N+1 查询
        List<TicketVO> records = result.getRecords().stream()
                .map(t -> toVO(t, false)).toList();
        // 组装统一分页结构：总数、页码、每页条数、当前页数据
        return new PageResult<>(result.getTotal(), page, size, records);
    }

    private TicketVO toVO(Ticket ticket, boolean withLogs) {
        // 查创建人，id 为空则不查库
        ImUser creator = ticket.getCreatorId() == null ? null : userMapper.selectById(ticket.getCreatorId());
        // 查处理人，未分配时为 null
        ImUser assignee = ticket.getAssigneeId() == null ? null : userMapper.selectById(ticket.getAssigneeId());
        // 日志列表默认 null（列表页不查日志）
        List<TicketVO.LogVO> logs = null;
        // 详情页才查日志，并按 id 升序还原时间线
        if (withLogs) {
            // 查该工单全部日志，逐条转成 LogVO 并补操作人昵称
            logs = logMapper.selectList(Wrappers.<TicketLog>lambdaQuery()
                            .eq(TicketLog::getTicketId, ticket.getId())
                            .orderByAsc(TicketLog::getId))
                    .stream().map(l -> new TicketVO.LogVO(l.getId(), l.getAction(), l.getFromStatus(),
                            l.getToStatus(), l.getOperatorId(), operatorName(l.getOperatorId()),
                            l.getRemark(), l.getCreatedAt())).toList();
        }
        // 组装 VO：昵称查不到填空串，slaBreached 由 0/1 转布尔
        return new TicketVO(ticket.getId(), ticket.getTicketNo(), ticket.getTitle(), ticket.getDescription(),
                ticket.getCategory(), ticket.getPriority(), ticket.getStatus(), ticket.getCreatorId(),
                creator == null ? "" : creator.getNickname(), ticket.getAssigneeId(),
                assignee == null ? "" : assignee.getNickname(), ticket.getConversationId(),
                ticket.getFirstResponseAt(), ticket.getRespondDueAt(), ticket.getResolveDueAt(),
                ticket.getResolvedAt(), ticket.getClosedAt(),
                ticket.getSlaBreached() != null && ticket.getSlaBreached() == 1,
                ticket.getCreatedAt(), logs);
    }

    private String operatorName(Long operatorId) {
        // 0/null 都是系统动作（如 SLA 自动升级）
        if (operatorId == null || operatorId == 0L) {
            // 直接返回「系统」，不查用户表
            return "系统";
        }
        // 查用户拿昵称
        ImUser user = userMapper.selectById(operatorId);
        // 用户已被删除时同样显示「系统」
        return user == null ? "系统" : user.getNickname();
    }

    public TicketVO detail(Long userId, String role, Long id) {
        // 根据 id 查工单
        Ticket ticket = ticketMapper.selectById(id);
        // 可见规则：创建人、处理人，或客服/主管/管理员角色
        boolean allowed = Objects.equals(ticket.getCreatorId(), userId)
                || Objects.equals(ticket.getAssigneeId(), userId)
                || "ADMIN".equals(role) || "SUPERVISOR".equals(role) || "AGENT".equals(role);
        if (!allowed) {
            throw BizException.of(ErrorCode.FORBIDDEN, "无权查看该工单");
        }
        return toVO(ticket, true);
    }

    @Transactional
    public TicketVO create(Long creatorId, TicketController.CreateCmd cmd) {
        //标题必须唯一
        if(cmd.title() == null || cmd.title().isBlank()){
            throw BizException.of(ErrorCode.PARAM_INVALID, "标题不能为空");
        }
        // 优先级兜底 2，并夹紧到 1-4 区间（1 最高、4 最低）
        int priority = cmd.priority() == null ? 2 : Math.min(4, Math.max(1, cmd.priority()));
        // 统一时间基准，两个 SLA 时限都从这里往后推
        LocalDateTime now = LocalDateTime.now();
        Ticket ticket = new Ticket();

        // 生成工单号：TK + 日期 + 4 位当日序号
        ticket.setTicketNo(nextTicketNo());
        // 标题去掉首尾空白后入库
        ticket.setTitle(cmd.title().trim());
        // 描述为空时写空串，避免 null
        ticket.setDescription(cmd.description() == null ? "" : cmd.description());
        // 分类为空/空白时落到 other
        ticket.setCategory(cmd.category() == null || cmd.category().isBlank() ? "other" : cmd.category());
        // 写入夹紧后的优先级
        ticket.setPriority(priority);
        // 指定了处理人就是 PROCESSING，否则是待处理的 OPEN
        ticket.setStatus(cmd.assigneeId() == null ? OPEN : PROCESSING);
        // 记录创建人
        ticket.setCreatorId(creatorId);
        // 记录处理人（可空）
        ticket.setAssigneeId(cmd.assigneeId());
        // 记录关联的 IM 会话（可空，客服会话转工单时会带上）
        ticket.setConversationId(cmd.conversationId());
        // 乐观锁版本号从 0 开始，MyBatis-Plus @Version 后续更新会自增
        ticket.setVersion(0);
        // 响应时限：当前时间 + 该优先级的 SLA 时长
        ticket.setRespondDueAt(now.plus(dueOf(priority)));
        // 解决时限：响应时长的 3 倍（同一优先级）
        ticket.setResolveDueAt(now.plus(dueOf(priority).multipliedBy(3)));
        // 超时标记初始 0，SLA 升级或 resolve 时可能置 1
        ticket.setSlaBreached(0);
        // 插入工单，回填自增 id 供后续入队和日志使用
        ticketMapper.insert(ticket);

        // 写创建日志：空状态 → 初始状态
        writeLog(ticket.getId(), "CREATE", "", ticket.getStatus(), creatorId, "创建工单");
        // 把响应时限写进 SLA ZSet，成员是工单 id，score 是到期毫秒，供调度器扫描
        redis.opsForZSet().add("tk:sla:pending", String.valueOf(ticket.getId()),
                ticket.getRespondDueAt().atZone(java.time.ZoneId.systemDefault()).toInstant().toEpochMilli());
        // 发布 TICKET_CREATED 事件，payload 带 ticketId 和优先级
        eventPublisher.publish(KafkaConfig.TOPIC_TICKET_EVENT, String.valueOf(ticket.getId()), "TICKET_CREATED",
                Map.of("ticketId", ticket.getId(), "priority", priority));
        // 创建时就指定了处理人，立即给他发一条「新工单」站内信
        if (cmd.assigneeId() != null) {
            // 通知内容带工单号与标题，方便处理人一眼识别
            notificationService.push(cmd.assigneeId(), "TICKET_ASSIGNED", "新的工单",
                    ticket.getTicketNo() + " " + ticket.getTitle(), ticket.getId());
        }
        // 返回详情（创建人视角，附带日志）
        return detail(creatorId, "USER",ticket.getId());
    }

    private void writeLog(Long ticketId, String action, String from, String to, Long operatorId, String remark) {
        TicketLog log = new TicketLog();
        log.setTicketId(ticketId);
        log.setAction(action);
        log.setFromStatus(from == null ? "" : from);
        log.setToStatus(to == null ? "" : to);
        log.setOperatorId(operatorId == null ? 0L : operatorId);
        log.setRemark(remark == null ? "" : remark);
        log.setCreatedAt(LocalDateTime.now());
        logMapper.insert(log);
    }

    // 生成当日工单号：TK + yyyyMMdd + 4 位序号，撞号自动重试
    // 无参数；返回唯一工单号，20 次都撞号时抛 CONFLICT
    private String nextTicketNo() {
        // 当日日期串，序列键与工单号都用它，天然按天分桶
        String day = LocalDate.now().format(DateTimeFormatter.ofPattern("yyyyMMdd"));
        // 最多尝试 20 次，处理 Redis 序列被重置/并发撞号的情况
        for (int i = 0; i < 20; i++) {
            // Redis 原子自增当日序列，首次调用返回 1
            Long seq = redis.opsForValue().increment("tk:no:" + day);
            // 拼工单号：序号不足 4 位左补 0；seq 为 null 时按 1 处理
            String no = "TK" + day + String.format("%04d", seq == null ? 1 : seq);
            // 只在当天第一个号时设置 2 天过期，避免序列键无限堆积
            if (i == 0 && seq != null && seq == 1L) {
                // 2 天 TTL：足够覆盖跨天补单，又不长期占用 Redis
                redis.expire("tk:no:" + day, Duration.ofDays(2));
            }
            // 查库里是否已有同号（Redis 重启丢序列时可能撞上历史工单）
            Long exists = ticketMapper.selectCount(Wrappers.<Ticket>lambdaQuery().eq(Ticket::getTicketNo, no));
            // 没有同号就直接用这个号
            if (exists == null || exists == 0) {
                // 立即返回该号，不再重试
                return no;
            }
        }
        // 20 次都撞号说明序列异常，交给上层报错重试
        throw BizException.of(ErrorCode.CONFLICT, "工单号生成冲突，请重试");
    }

    private Duration dueOf(int priority) {
        // P1 最高优先级，时长最短
        return switch (priority) {
            case 1 -> p1;
            case 2 -> p2;
            case 3 -> p3;
            default -> p4;
        };
    }

    @Transactional
    public TicketVO assign(Long operatorId, Long id, Long assigneeId) {
        //先确认工单存在
        Ticket ticket = requireTicket(id);
        if(CLOSED.equals(ticket.getStatus()) || RESOLVED.equals(ticket.getStatus())){
            throw BizException.of(ErrorCode.CONFLICT, "工单已关闭/已解决，不能重新指派");
        }
        //校验处理人是否存在
        ImUser user = userMapper.selectById(assigneeId);
        if (user == null) {
            throw BizException.of(ErrorCode.NOT_FOUND, "处理人不存在");
        }
        // 处理人必须是客服/主管/管理员，普通用户没有工单处理入口
        if (!"AGENT".equals(user.getRole()) && !"SUPERVISOR".equals(user.getRole())
                && !"ADMIN".equals(user.getRole())) {
            throw BizException.of(ErrorCode.PARAM_INVALID, "只能指派给客服、主管或管理员");
        }
        // 记录分配前的状态，写流转日志用
        String from = ticket.getStatus();
        Ticket update = new Ticket();
        update.setId(id);
        update.setAssigneeId(assigneeId);
        update.setStatus(PROCESSING);
        ticketMapper.updateById(update);
        writeLog(id, "ASSIGN", from, PROCESSING, operatorId, "分配给" + user.getNickname());
        // 站内信通知处理人：有新工单分配给你
        notificationService.push(assigneeId, "TICKET_ASSIGNED", "新的工单",
                ticket.getTicketNo() + " " + ticket.getTitle(), id);
        // 发布 TICKET_ASSIGNED 事件
        eventPublisher.publish(KafkaConfig.TOPIC_TICKET_EVENT, String.valueOf(id), "TICKET_ASSIGNED",
                Map.of("ticketId", id, "assigneeId", assigneeId));
        return detail(operatorId, "AGENT", id);
    }

    private Ticket requireTicket(Long id) {
        Ticket ticket = ticketMapper.selectById(id);
        if (ticket == null) {
            throw BizException.of(ErrorCode.NOT_FOUND, "工单不存在");
        }
        return ticket;
    }

    @Transactional
    public TicketVO response(Long operatorId, Long id, String remark) {
        Ticket ticket = requireTicket(id);
        // 已关闭工单必须先重开才能响应
        if (CLOSED.equals(ticket.getStatus())) {
            // 抛 409，提示先重开
            throw BizException.of(ErrorCode.CONFLICT, "已关闭的工单不能响应，请先重开");
        }
        // 已解决工单同样要先重开，避免状态跳来跳去
        if (RESOLVED.equals(ticket.getStatus())) {
            // 抛 409，避免已解决工单被再次响应
            throw BizException.of(ErrorCode.CONFLICT, "工单已解决，如需继续处理请先重开");
        }
        // 记录响应前状态，写日志用
        String from = ticket.getStatus();
        // 本次响应时间，首次响应时写库
        LocalDateTime now = LocalDateTime.now();
        // 增量更新对象：状态置为处理中
        Ticket update = new Ticket();
        // 指定工单
        update.setId(id);
        // 响应后进入处理中
        update.setStatus(PROCESSING);
        // 只有第一次响应才写 first_response_at，后续响应不覆盖
        if (ticket.getFirstResponseAt() == null) {
            // 记录首次响应时间，SLA 响应时长统计依赖它
            update.setFirstResponseAt(now);
        }
        // 更新工单（firstResponseAt 为空时 updateById 会跳过该字段）
        ticketMapper.updateById(update);
        // 写 RESPONSE 日志，备注为空时用「首次响应」
        writeLog(id, "RESPONSE", from, PROCESSING, operatorId, remark == null ? "首次响应" : remark);
        // 发布 TICKET_RESPONSE 事件
        eventPublisher.publish(KafkaConfig.TOPIC_TICKET_EVENT, String.valueOf(id), "TICKET_RESPONSE",
                Map.of("ticketId", id, "operatorId", operatorId));
        return detail(operatorId, "AGENT", id);
    }

    public TicketVO resolve(Long operatorId, Long id, String remark) {
        // 取工单，不存在抛 NOT_FOUND
        Ticket ticket = requireTicket(id);
        // 已解决/已关闭都无需再次解决
        if (RESOLVED.equals(ticket.getStatus()) || CLOSED.equals(ticket.getStatus())) {
            // 抛 409，保证 resolve 的幂等语义
            throw BizException.of(ErrorCode.CONFLICT, "工单已解决或已关闭");
        }
        // 记录解决前状态，写日志用
        String from = ticket.getStatus();
        // 增量更新对象：状态 + 解决时间 + 是否超时
        Ticket update = new Ticket();
        // 指定工单
        update.setId(id);
        // 置为已解决
        update.setStatus(RESOLVED);
        // 解决时间
        update.setResolvedAt(LocalDateTime.now());
        // 按响应/解决时限判断是否超时，超时置 1，否则置 0
        update.setSlaBreached(isBreached(ticket) ? 1 : 0);
        // 更新工单
        ticketMapper.updateById(update);
        // 写 RESOLVE 日志，备注为空时用「标记已解决」
        writeLog(id, "RESOLVE", from, RESOLVED, operatorId, remark == null ? "标记已解决" : remark);
        // 已解决就不再需要 SLA 调度，从 ZSet 移除，防止后续被扫描触发升级
        redis.opsForZSet().remove("tk:sla:pending", String.valueOf(id));
        // 站内信通知创建人：工单已处理完成
        notificationService.push(ticket.getCreatorId(), "TICKET_RESOLVED", "工单已解决",
                ticket.getTicketNo() + " 已由客服处理完成", id);
        // 发布 TICKET_RESOLVED 事件
        eventPublisher.publish(KafkaConfig.TOPIC_TICKET_EVENT, String.valueOf(id), "TICKET_RESOLVED",
                Map.of("ticketId", id));
        return detail(operatorId, "AGENT", id);
    }

    private boolean isBreached(Ticket ticket) {
        // 判定基准时间
        LocalDateTime now = LocalDateTime.now();
        // 两个条件任一成立即超时：响应超时（还没响应且过了响应时限）、解决超时（过了解决时限）
        return ticket.getRespondDueAt() != null && ticket.getFirstResponseAt() == null && now.isAfter(ticket.getRespondDueAt())
                || ticket.getResolveDueAt() != null && now.isAfter(ticket.getResolveDueAt());
    }

    @Transactional
    public TicketVO close(Long operatorId, Long id, String remark) {
        // 取工单，不存在抛 NOT_FOUND
        Ticket ticket = requireTicket(id);
        // 已经关闭过就直接返回详情，重复点关闭不报错
        if (CLOSED.equals(ticket.getStatus())) {
            // 以管理员视角返回，避免角色校验把操作人挡在外面
            return detail(operatorId, "ADMIN", id);
        }
        // 只允许从「已解决」或「待用户回复」关闭，处理中/待处理不能直接关
        if (!RESOLVED.equals(ticket.getStatus()) && !PENDING_USER.equals(ticket.getStatus())) {
            // 抛 409，处理中/待处理的工单必须先解决
            throw BizException.of(ErrorCode.CONFLICT, "只有已解决/待用户回复的工单可以关闭");
        }
        // 记录关闭前状态，写日志用
        String from = ticket.getStatus();
        // 增量更新对象：状态 + 关闭时间
        Ticket update = new Ticket();
        // 指定工单
        update.setId(id);
        // 置为已关闭（终态）
        update.setStatus(CLOSED);
        // 关闭时间
        update.setClosedAt(LocalDateTime.now());
        // 更新工单
        ticketMapper.updateById(update);
        // 写 CLOSE 日志，备注为空时用「关闭工单」
        writeLog(id, "CLOSE", from, CLOSED, operatorId, remark == null ? "关闭工单" : remark);
        // 关闭后从 SLA ZSet 移除，避免已关闭工单被反复扫描
        redis.opsForZSet().remove("tk:sla:pending", String.valueOf(id));
        // 发布 TICKET_CLOSED 事件
        eventPublisher.publish(KafkaConfig.TOPIC_TICKET_EVENT, String.valueOf(id), "TICKET_CLOSED",
                Map.of("ticketId", id));
        return detail(operatorId, "AGENT", id);
    }

    @Transactional
    public TicketVO reopen(Long operatorId , String role, Long id, String remark) {
        // 取工单，不存在抛 NOT_FOUND
        Ticket ticket = requireTicket(id);
        // 只有参与者（创建人、处理人、客服/主管/管理员）能重开
        requireParticipant(ticket, operatorId, role);
        // 只有已解决/已关闭的工单可以重开，处理中的不能重复重开
        if (!RESOLVED.equals(ticket.getStatus()) && !CLOSED.equals(ticket.getStatus())) {
            // 抛 409，处理中的工单不能重开
            throw BizException.of(ErrorCode.CONFLICT, "只有已解决/已关闭的工单可以重开");
        }
        // 记录重开前状态，写日志用
        String from = ticket.getStatus();
        // 新的响应时限：从现在起按优先级重算
        LocalDateTime respondDue = LocalDateTime.now().plus(dueOf(ticket.getPriority()));
        // 新的解决时限：响应时限的 3 倍（两次 now() 调用，毫秒级差异可忽略）
        LocalDateTime resolveDue = LocalDateTime.now().plus(dueOf(ticket.getPriority()).multipliedBy(3));
        // 用 lambdaUpdate 才能在一条 SQL 里把 resolved_at/closed_at 显式置回 null
        ticketMapper.update(null, Wrappers.<Ticket>lambdaUpdate()
                .eq(Ticket::getId, id)
                .set(Ticket::getStatus, REOPENED)
                .set(Ticket::getResolvedAt, null)
                .set(Ticket::getClosedAt, null)
                // 重开后必须清掉超时标记，否则 applySlaUpgrade 会把它当成已升级过直接跳过
                .set(Ticket::getSlaBreached, 0)
                .set(Ticket::getRespondDueAt, respondDue)
                .set(Ticket::getResolveDueAt, resolveDue));
        // 写 REOPEN 日志，备注为空时用「重新打开」
        writeLog(id, "REOPEN", from, REOPENED, operatorId, remark == null ? "重新打开" : remark);
        // 重新加入 SLA ZSet，用新的响应时限当 score，超时会再次触发升级
        redis.opsForZSet().add("tk:sla:pending", String.valueOf(id),
                respondDue.atZone(java.time.ZoneId.systemDefault()).toInstant().toEpochMilli());
        // 发布 TICKET_REOPENED 事件
        eventPublisher.publish(KafkaConfig.TOPIC_TICKET_EVENT, String.valueOf(id), "TICKET_REOPENED",
                Map.of("ticketId", id));
        return detail(operatorId, role, id);
    }

    private void requireParticipant(Ticket ticket, Long userId, String role) {
        // 判断当前角色是否属于客服侧
        boolean agent = "AGENT".equals(role) || "SUPERVISOR".equals(role) || "ADMIN".equals(role);
        // 客服侧放行；否则要求是创建人或处理人
        if (!agent && !Objects.equals(ticket.getCreatorId(), userId)
                && !Objects.equals(ticket.getAssigneeId(), userId)) {
            // 与工单无关的人不能操作
            throw BizException.of(ErrorCode.FORBIDDEN, "无权操作该工单");
        }
    }

    public TicketVO comment(Long operatorId , String role, Long id, String remark) {
        // 取工单，不存在抛 NOT_FOUND
        Ticket ticket = requireTicket(id);
        // 只有参与者能追加备注
        requireParticipant(ticket, operatorId, role);
        // 写 COMMENT 日志：状态前后相同，只留痕不改状态
        writeLog(id, "COMMENT", ticket.getStatus(), ticket.getStatus(), operatorId,
                remark == null ? "备注" : remark);
        return detail(operatorId, role, id);
    }

    // SLA 超时升级：把优先级向 P1 提一级、置 sla_breached = 1、通知处理人与主管，并移出 ZSet
    // 参数 ticketId 工单 id、reason 升级原因；无返回值，重复投递/终态工单只做 ZSet 清理由
    @Transactional
    public void applySlaUpgrade(Long ticketId, String reason) {
        // 重新读库，避免用消费时刻的过期快照
        Ticket ticket = ticketMapper.selectById(ticketId);
        // 工单不存在或已解决/已关闭：清掉 ZSet 残留后返回，不再升级
        if (ticket == null || RESOLVED.equals(ticket.getStatus()) || CLOSED.equals(ticket.getStatus())) {
            // 移除 ZSet 成员，防止调度器每 30 秒反复捞到同一条已终态工单
            redis.opsForZSet().remove("tk:sla:pending", String.valueOf(ticketId));
            // 终态工单只做 ZSet 清理，不再升级优先级
            return;
        }
        // 已经标记过超时（多实例或 Kafka 重复投递）：只清理 ZSet，保持幂等
        if (ticket.getSlaBreached() != null && ticket.getSlaBreached() == 1) {
            // 已经升级过：多实例/重复投递时保持幂等
            // 同样只做 ZSet 清理，不重复提级、不重复通知
            redis.opsForZSet().remove("tk:sla:pending", String.valueOf(ticketId));
            // 直接 return，不重复提级、不重复通知
            return;
        }
        // 当前优先级，空值按默认 P2 处理
        int current = ticket.getPriority() == null ? 2 : ticket.getPriority();
        // 超时升级只提一级：优先级数字减 1，最低封顶在 P1（1），不越界
        int priority = Math.max(1, current - 1); // P1 最高、P4 最低，超时应该向 P1 靠拢
        // 增量更新对象：只改优先级与超时标记
        Ticket update = new Ticket();
        // 指定工单
        update.setId(ticketId);
        // 写入提级后的优先级
        update.setPriority(priority);
        // 标记已超时升级，防止重复处理
        update.setSlaBreached(1);
        // 更新工单
        ticketMapper.updateById(update);
        // 写 SLA_UPGRADE 日志，operatorId 固定 0 表示系统操作
        writeLog(ticketId, "SLA_UPGRADE", ticket.getStatus(), ticket.getStatus(), 0L,
                reason == null ? "SLA 超时自动升级" : reason);
        // 有处理人时先通知处理人本人
        if (ticket.getAssigneeId() != null) {
            // 站内信告知处理人工单已升级及其新优先级
            notificationService.push(ticket.getAssigneeId(), "SLA_WARN", "工单 SLA 超时",
                    ticket.getTicketNo() + " 已升级为 P" + priority, ticketId);
        }
        // 再把升级情况同步给所有主管/管理员，便于人工兜底
        List<ImUser> supervisors = userMapper.selectList(Wrappers.<ImUser>lambdaQuery()
                .in(ImUser::getRole, List.of("SUPERVISOR", "ADMIN")));
        // 逐个主管发通知（不区分在线状态，走站内信）
        for (ImUser supervisor : supervisors) {
            // 通知内容与处理人一致
            notificationService.push(supervisor.getId(), "SLA_WARN", "工单 SLA 超时",
                    ticket.getTicketNo() + " 已升级为 P" + priority, ticketId);
        }
        // 发布 TICKET_SLA_UPGRADE 事件，payload 带上新优先级
        eventPublisher.publish(KafkaConfig.TOPIC_TICKET_EVENT, String.valueOf(ticketId), "TICKET_SLA_UPGRADE",
                Map.of("ticketId", ticketId, "priority", priority));
        // 升级完成，移出 SLA ZSet，避免下一轮继续触发
        redis.opsForZSet().remove("tk:sla:pending", String.valueOf(ticketId));
    }
}
