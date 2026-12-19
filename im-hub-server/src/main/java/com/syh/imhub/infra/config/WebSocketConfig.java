package com.syh.imhub.infra.config;

import com.syh.imhub.infra.ws.ImWebSocketHandler;
import com.syh.imhub.infra.ws.WsHandshakeInterceptor;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.socket.config.annotation.EnableWebSocket;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketHandlerRegistry;
import org.springframework.web.socket.server.standard.ServletServerContainerFactoryBean;

@Configuration
@EnableWebSocket
public class WebSocketConfig implements WebSocketConfigurer {
    private final ImWebSocketHandler handler;
    private final WsHandshakeInterceptor interceptor;
    private final String allowedOrigins;

    public WebSocketConfig(ImWebSocketHandler handler, WsHandshakeInterceptor interceptor,
                           @Value("${im.ws.allowed-origins:http://localhost:*,http://127.0.0.1:*}") String allowedOrigins) {
        this.handler = handler;
        this.interceptor = interceptor;
        this.allowedOrigins = allowedOrigins;
    }

    @Override
    public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) {
        registry.addHandler(handler, "/ws")
                .addInterceptors(interceptor)
                .setAllowedOriginPatterns(allowedOrigins.split(","));
    }

    /** Servlet 容器的 WebSocket 参数：单条消息缓冲 256KB、空闲 120 秒断开。返回容器配置工厂 Bean。 */
    @Bean
    public ServletServerContainerFactoryBean webSocketContainer() {
        // 创建容器级配置工厂
        ServletServerContainerFactoryBean container = new ServletServerContainerFactoryBean();
        // 文本消息上限 256KB，够发长文本和图片预览，超过会被容器直接断开
        container.setMaxTextMessageBufferSize(256 * 1024);
        // 二进制消息同样 256KB
        container.setMaxBinaryMessageBufferSize(256 * 1024);
        // 容器空闲超时 120 秒：业务层 90 秒没动静会先断开，这里兜底
        container.setMaxSessionIdleTimeout(120_000L);
        // 交给容器
        return container;
    }
}
