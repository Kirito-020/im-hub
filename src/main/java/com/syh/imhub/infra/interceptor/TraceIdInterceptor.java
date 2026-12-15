package com.syh.imhub.infra.interceptor;

import com.syh.imhub.common.util.TraceId;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.MDC;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.HandlerInterceptor;

import java.util.UUID;

/**
 * 每个请求一个 traceId：优先复用上游 X-Trace-Id，否则生成，并回写响应头。
 * 链路位置：WebMvcConfig 里以 order=0 注册在 /api/** 上，比 AuthInterceptor 更早执行，保证鉴权失败时响应里也有 traceId。
 * 关键注意点：只覆盖 /api/**；/ws 长连接和 Kafka 消费线程不经过这里，那边由各自入口生成 traceId，ThreadLocal 与 MDC 都必须成对清理。
 */
@Component
public class TraceIdInterceptor implements HandlerInterceptor {

    /** 请求进入时生成/透传 traceId：优先用上游传来的 X-Trace-Id，没有就现生成，并回写响应头。返回 true 恒放行；参数 request/response/handler 为标准 MVC 入参。 */
    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) {
        // 先看上游有没有传 X-Trace-Id，跨系统链路串联要靠它
        String traceId = request.getHeader("X-Trace-Id");
        // 没传或者是空白值就自己生成
        if (traceId == null || traceId.isBlank()) {
            // 16 位十六进制串，长度可控又不容易撞
            traceId = UUID.randomUUID().toString().replace("-", "").substring(0, 16);
        }
        // 放进 ThreadLocal，后续日志和响应体 R.traceId 都取这个值
        TraceId.set(traceId);
        // 同时放进 MDC，日志模板（%X{traceId}）才能打出来
        MDC.put("traceId", traceId);
        // 回写响应头，前端报错时可以直接把 traceId 发给后端
        response.setHeader("X-Trace-Id", traceId);
        // 恒返回 true，本拦截器只做透传不拦截
        return true;
    }

    /** 请求结束后清理 traceId：MDC 与 ThreadLocal 都要清，否则线程复用会把上一个请求的 traceId 带到下一个。参数未使用；无返回值。 */
    @Override
    public void afterCompletion(HttpServletRequest request, HttpServletResponse response, Object handler,
                                Exception ex) {
        // 先清 MDC，避免后续日志继续打旧 traceId
        MDC.remove("traceId");
        // 再清 ThreadLocal
        TraceId.clear();
    }
}