package com.syh.imhub.infra.config;

import com.fasterxml.jackson.datatype.jsr310.deser.LocalDateTimeDeserializer;
import com.fasterxml.jackson.datatype.jsr310.ser.LocalDateTimeSerializer;
import org.springframework.boot.autoconfigure.jackson.Jackson2ObjectMapperBuilderCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import java.time.format.DateTimeFormatter;

/**
 * Jackson 全局配置：统一 LocalDateTime 的序列化/反序列化格式为 yyyy-MM-dd HH:mm:ss。
 * 链路位置：作用于所有 HTTP 响应体（R.data 里的 createdAt 等字段）、请求体反序列化，以及 WebSocket 帧和事件信封里的时间字段。
 * 关键注意点：只定制了 LocalDateTime；格式不带时区，前端按本地时间展示，跨时区部署要另做处理。
 *   自行 new ObjectMapper() 的地方会绕过这里的定制；新增 LocalDate/LocalTime 字段需要在这里补注册。
 */
@Configuration
public class JacksonConfig {

    // 统一时间格式：年-月-日 时:分:秒，不带时区和毫秒
    private static final DateTimeFormatter FORMATTER = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss");

    /** 注册 Jackson 定制器：给 Spring Boot 自动构建的 ObjectMapper 挂上 LocalDateTime 的序列化器与反序列化器。返回定制器 Bean，由自动配置在构建 ObjectMapper 时回调。 */
    @Bean
    public Jackson2ObjectMapperBuilderCustomizer localDateTimeCustomizer() {
        // 拿到正在构建的 ObjectMapper 建造者，往上注册自定义格式
        return builder -> {
            // 序列化：LocalDateTime 输出成 yyyy-MM-dd HH:mm:ss 字符串
            builder.serializers(new LocalDateTimeSerializer(FORMATTER));
            // 反序列化：入参也按同一格式解析，保证前后端格式对称
            builder.deserializers(new LocalDateTimeDeserializer(FORMATTER));
        };
    }
}