package com.syh.imhub.infra.ws;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.syh.imhub.common.exception.BizException;
import com.syh.imhub.modules.agent.service.CsSessionService;
import com.syh.imhub.modules.chat.dto.MessageVO;
import com.syh.imhub.modules.chat.dto.SendMessageReq;
import com.syh.imhub.modules.chat.service.MessageService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.handler.TextWebSocketHandler;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

@Component
public class ImWebSocketHandler extends TextWebSocketHandler {

    // 处理失败与异常日志
    private static final Logger log = LoggerFactory.getLogger(ImWebSocketHandler.class);
    private final WsSessionRegistry registry;
    private final PresenceService presenceService;
    private final CsSessionService csSessionService;
    // 每个连接的最后活跃时间（sessionId → 毫秒），sweepIdle 靠它判空闲
    private final Map<String, Long> lastActive = new ConcurrentHashMap<>();
    // 本实例 ID：CONNECTED 帧回给前端，便于排查连到了哪台机器
    private final String instanceId;
    private final ObjectMapper objectMapper;
    private final MessageService messageService;


    public ImWebSocketHandler(WsSessionRegistry registry, PresenceService presenceService,
                              CsSessionService csSessionService,
                              @Value("${im.instance-id}") String instanceId, ObjectMapper objectMapper, MessageService messageService) {
        this.registry = registry;
        this.presenceService = presenceService;
        this.csSessionService = csSessionService;
        this.instanceId = instanceId;
        this.objectMapper = objectMapper;
        this.messageService = messageService;
    }


    @Override
    public void afterConnectionEstablished(WebSocketSession session){
        //获取用户ID
        Long userId = (Long) session.getAttributes().get("userId");
        //没有用户ID说明握手没走拦截器或票据无效
        if(userId == null){
            //直接关闭
            closeQuietly(session);
            return;
        }
        //登记会话，后续所有推送都考这个会话连接
        registry.register(userId, session);
        // Redis 标记在线（TTL 120 秒，靠后续帧续期）
        presenceService.online(userId);
        //判断用户role:只有agent需要维护心跳
        boolean agent = session.getAttributes().get("role") != null && isAgentRole(String.valueOf(session.getAttributes().get("role")));
        if(agent){
            // 维护心跳 (只有主动点在线的agent才会真正续期)
            csSessionService.heartBeat(userId);
        }
        // 更新最后活跃时间
        lastActive.put(session.getId(), System.currentTimeMillis());
        // 回发 CONNECTED：带 userId、服务端时间和实例 ID，前端据此确认连接可用
        send(session, Map.of("type", "CONNECTED", "data", Map.of(
                "userId", userId,
                "serverTime", Instant.now().toString(),
                "instance", instanceId)));

    }

    /** 收到文本帧：先刷新在线/心跳，再按 type 分发到 PING / MSG_SEND / READ / TYPING。参数 session 连接、message 文本帧；无返回值。 */
    @Override
    protected void handleTextMessage(WebSocketSession session, TextMessage message) {
        // 任何帧都算活跃，先更新时间戳，避免被 sweepIdle 误杀
        lastActive.put(session.getId(), System.currentTimeMillis());
        // 取身份：没身份说明连接异常
        Long userId = (Long) session.getAttributes().get("userId");
        // 已登录连接才刷新在线状态
        if (userId != null) {
            // 续期 Redis 在线 TTL
            presenceService.refresh(userId);
            // 坐席每帧都刷心跳，能覆盖后台标签页或短暂断网的情况
            if (isAgentRole(String.valueOf(session.getAttributes().get("role")))) {
                // 刷新坐席心跳
                csSessionService.heartbeat(userId);
            }
        }
        // 没有身份直接丢弃，不回错误帧（不给未鉴权连接任何反馈）
        if (userId == null) {
            // 结束处理
            return;
        }
        // 解析后的客户端帧
        JsonNode node;
        // 解析放在 try 里：坏 JSON 不该把连接打挂
        try {
            // 把文本帧解析成 JSON
            node = objectMapper.readTree(message.getPayload());
            // 解析失败
        } catch (Exception e) {
            // 回 400 错误帧，提示客户端修正协议
            sendError(session, 400, "消息格式不正确", null);
            // 结束本次处理
            return;
        }
        // 取消息类型，缺失时为空串，会落到 default 分支
        String type = node.path("type").asText("");
        // 业务处理整体包一层，按异常类型回不同错误帧
        try {
            // 按 type 分发：PING 保活、MSG_SEND 发消息、READ 标已读、TYPING 正在输入
            switch (type) {
                // 心跳：原样回 ts（客户端没传就用服务端当前时间）
                case "PING" -> send(session, Map.of("type", "PONG",
                        "data", Map.of("ts", node.path("ts").asLong(System.currentTimeMillis()))));
                // 发消息：走 MessageService 完整链路，成功后回 ACK
                case "MSG_SEND" -> onSend(session, userId, node);
                // 标记已读
                case "READ" -> {
                    // 会话 ID
                    Long conversationId = node.path("conversationId").asLong();
                    // 可选的消息序号，没传就交给服务层按已读口径处理
                    Long seq = node.hasNonNull("seq") ? node.path("seq").asLong() : null;
                    // 落库已读并同步给该会话的其他端
                    messageService.markRead(conversationId, userId, seq);
                }
                // 正在输入
                case "TYPING" -> {
                    // 会话 ID
                    Long conversationId = node.path("conversationId").asLong();
                    // 广播给会话其他成员（不落库）
                    messageService.pushTyping(conversationId, userId);
                }
                // 未知类型：回 400 提示协议错误
                default -> sendError(session, 400, "未知的消息类型: " + type, null);
            }
            // 业务异常（限流、敏感词、无权发消息等）把错误码和提示回给客户端
        } catch (BizException e) {
            // 带 clientMsgId 回错误帧，前端才能把对应消息标记为发送失败
            sendError(session, e.getErrorCode().code(), e.getMessage(),
                    node.hasNonNull("clientMsgId") ? node.path("clientMsgId").asText() : null);
            // 非预期异常：只记日志，不把内部细节暴露给客户端
        } catch (Exception e) {
            // 记录类型、用户与堆栈，便于排查
            log.warn("WS 处理失败 type={} userId={}", type, userId, e);
            // 回通用错误码 50000
            sendError(session, 50000, "服务器处理失败", null);
        }
    }

    private void onSend(WebSocketSession session, Long userId, JsonNode node) {
        // 客户端消息 ID：发送幂等键，也是 ACK 的关联字段
        String clientMsgId = node.path("clientMsgId").asText();
        // 会话 ID
        Long conversationId = node.path("conversationId").asLong();
        // 组装发送请求：类型默认 1=文本、内容默认空串，extra 只在确实是对象时才转换
        SendMessageReq req = new SendMessageReq(clientMsgId,
                node.path("msgType").asInt(1),
                node.path("content").asText(""),
                node.has("extra") && node.get("extra").isObject()
                        ? objectMapper.convertValue(node.get("extra"), Map.class) : null);
        // 走完整发送链路：成员校验、限流、敏感词、落库与分发，返回带 id/seq 的消息 VO
        MessageVO vo = messageService.sendMessage(conversationId, userId, req);
        // ACK 用 LinkedHashMap 保证字段顺序稳定，前端调试更直观
        Map<String, Object> ack = new LinkedHashMap<>();
        // 回带 clientMsgId，前端据此把乐观消息替换成服务端消息
        ack.put("clientMsgId", clientMsgId);
        // 服务端消息 ID
        ack.put("serverMsgId", vo.id());
        // 会话内序号，前端据此排序
        ack.put("seq", vo.seq());
        // 服务端创建时间
        ack.put("createdAt", vo.createdAt());
        // 下发 ACK 帧
        send(session, Map.of("type", "ACK", "data", ack));
    }
    private void sendError(WebSocketSession session, int code, String msg, String clientMsgId) {
        // 用 LinkedHashMap 保证 code/msg/clientMsgId 的输出顺序
        Map<String, Object> data = new LinkedHashMap<>();
        // 错误码：业务码，或 400/50000 这类协议码
        data.put("code", code);
        // 提示文案
        data.put("msg", msg);
        // 只有发送类错误才带 clientMsgId
        if (clientMsgId != null) {
            // 附带客户端消息 ID，前端据此定位失败的那条消息
            data.put("clientMsgId", clientMsgId);
        }
        // 下发 ERROR 帧
        send(session, Map.of("type", "ERROR", "data", data));
    }

    @Override
    public void afterConnectionClosed(WebSocketSession session, CloseStatus status) {
        // 取身份，可能为 null（握手失败被关闭的连接）
        Long userId = (Long) session.getAttributes().get("userId");
        // 有身份才需要做清理
        if (userId != null) {
            // 从会话表移除该连接
            registry.unregister(userId, session);
            // 该用户可能还有别的端在线，只有全断了才算离线
            if (!registry.isOnline(userId)) {
                // 清 Redis 在线标记
                presenceService.offline(userId);
            }
            // 坐席断开：通知客服会话侧（当前实现只保留心跳宽限期，不立即释放会话）
            if (isAgentRole(String.valueOf(session.getAttributes().get("role")))) {
                // 委托客服会话服务处理断连
                csSessionService.agentDisconnected(userId);
            }
        }
        // 移除活跃时间记录，避免 Map 无限增长
        lastActive.remove(session.getId());
    }


    /** 序列化并发送：把任意对象转成 JSON 后经会话表发出。
     * 参数 session 目标连接、payload 待发对象；无返回值；序列化失败会被吞掉，只丢弃这一帧。 */
    private void send(WebSocketSession session, Object payload) {
        // 序列化可能失败，不允许异常冒到 WS 回调里
        try {
            // 经会话表发送，复用它的锁与「连接是否打开」判断
            registry.sendRaw(session, objectMapper.writeValueAsString(payload));
            // 序列化失败（一般是对象不可序列化）直接忽略这一帧
        } catch (Exception e) {

        }
    }

    private boolean isAgentRole(String role) {
        return "AGENT".equals(role) || "SUPERVISOR".equals(role) || "ADMIN".equals(role);
    }

    private void closeQuietly(WebSocketSession session) {
        try {
            //SESSION_NOT_RELIABLE：表示会话不可靠，即可能已经关闭
            session.close(CloseStatus.SESSION_NOT_RELIABLE);
        } catch (Exception e) {
            // ignore
        }
    }

}
