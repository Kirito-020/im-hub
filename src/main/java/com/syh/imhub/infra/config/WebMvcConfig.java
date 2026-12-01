package com.syh.imhub.infra.config;

import com.syh.imhub.infra.interceptor.AuthInterceptor;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.ResourceHandlerRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

import java.nio.file.Paths;

@Configuration
public class WebMvcConfig implements WebMvcConfigurer {

    private final AuthInterceptor authInterceptor;
    private final String uploadDir;

    public WebMvcConfig(AuthInterceptor authInterceptor, @Value("${im.upload.dir}") String uploadDir) {
        this.authInterceptor = authInterceptor;
        this.uploadDir = uploadDir;
    }

    @Override
    public void addInterceptors(InterceptorRegistry registry) {
        registry.addInterceptor(authInterceptor)
                .addPathPatterns("/api/**")
                .excludePathPatterns("/api/auth/login",
                        "/api/auth/register",
                        "/api/auth/refresh",
                        "/api/health");
    }


    /** 把上传目录映射到 /uploads/**，前端可直接用 URL 访问用户上传的图片/文件。参数 registry 由 Spring 注入；无返回值。 */
    @Override
    public void addResourceHandlers(ResourceHandlerRegistry registry) {
        // 先转绝对路径再转 URI：ResourceHandler 要求 file: 形式且以 / 结尾，Windows 盘符路径也必须这么转
        String location = Paths.get(uploadDir).toAbsolutePath().normalize().toUri().toString();
        // 注册映射：/uploads/xxx.png → 磁盘上的上传目录
        registry.addResourceHandler("/uploads/**").addResourceLocations(location);
    }
}
