package com.syh.imhub.modules.system.controller;

import com.syh.imhub.common.context.UserContext;
import com.syh.imhub.common.exception.BizException;
import com.syh.imhub.common.exception.ErrorCode;
import com.syh.imhub.common.result.R;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

@RestController
@RequestMapping("/api")
public class UploadController {

    // 允许的扩展名白名单（全小写）：图片、PDF、纯文本、压缩包与 Office 文档
    private static final Set<String> ALLOWED = Set.of("png", "jpg", "jpeg", "gif", "webp", "pdf", "txt",
            // 第二行是压缩包与 Office 文档扩展名
            "zip", "doc", "docx", "xls", "xlsx");

    // 上传根目录：来自 im.upload.dir，实际写入时再拼 yyyyMM 子目录
    private final String uploadDir;
    // 单文件大小上限（字节）：来自 im.upload.max-size，默认 10485760（10MB）
    private final long maxSize;
    // JDBC 模板：上传成功后直接写 upload_file 登记表（无实体/Mapper，走原生 SQL）
    private final org.springframework.jdbc.core.JdbcTemplate jdbcTemplate;

    // 构造器注入三项：上传目录、大小上限（字节）、JDBC 模板
    public UploadController(@Value("${im.upload.dir}") String uploadDir,
                            @Value("${im.upload.max-size}") long maxSize,
                            org.springframework.jdbc.core.JdbcTemplate jdbcTemplate) {
        // 保存上传根目录
        this.uploadDir = uploadDir;
        // 保存大小上限（字节）
        this.maxSize = maxSize;
        // 保存 JDBC 模板引用
        this.jdbcTemplate = jdbcTemplate;
    }


    @RequestMapping("/upload")
    public R<Map<String, Object>> upload(@RequestParam("file") MultipartFile file) {
        //文件为空直接拒绝
        if (file == null || file.isEmpty()) {
            throw BizException.of(ErrorCode.PARAM_INVALID, "文件不能为空");
        }
        //文件大小有限制
        if(file.getSize() > maxSize){
            throw BizException.of(ErrorCode.PARAM_INVALID, "文件不能超过 " + (maxSize / 1024 / 1024) + "MB");
        }
        //获取原始文件名
        String originalFilename = file.getOriginalFilename() == null ? "file" : file.getOriginalFilename();
        //获取文件扩展名:统一小写
        String extension = originalFilename.contains(".")
                ? originalFilename.substring(originalFilename.lastIndexOf(".") + 1).toLowerCase() : "";
        //检查文件扩展名是否在白名单中
        if (!ALLOWED.contains(extension)) {
            throw BizException.of(ErrorCode.PARAM_INVALID, "不支持的文件类型：" + extension);
        }
        // 按当前月份生成子目录名，避免单目录文件过多
        String month = LocalDate.now().format(DateTimeFormatter.ofPattern("yyyyMM"));
        // 存储文件名用 UUID（去掉横线）重写，规避原名带来的路径穿越与重名覆盖
        String stored = UUID.randomUUID().toString().replace("-", "") + "." + extension;
        // 计算最终写入目录：上传根目录 + 月份，转绝对路径并 normalize，防止 .. 越权
        Path dir = Paths.get(uploadDir, month).toAbsolutePath().normalize();
        //创建目录并落盘
        try {
            Files.createDirectories(dir);
            file.transferTo(dir.resolve(stored).toFile());
        } catch (IOException e) {
            throw BizException.of(ErrorCode.SYS_ERROR, "文件上传失败");
        }
        //对外访问的URL
        String url = "/uploads/" + month + "/" + stored;
        //登记到upload_file表
        jdbcTemplate.update("INSERT INTO upload_file(user_id, name, path, url, size, mime) VALUES (?, ?, ?, ?, ?, ?)",
                // 参数依次为：上传人、原始文件名、相对路径、URL、字节大小
                UserContext.userId(), originalFilename, month + "/" + stored, url, file.getSize(),
                // MIME 为空时写空串，避免非空约束报错
                file.getContentType() == null ? "" : file.getContentType());
        return R.ok(Map.of("url", url, "name", originalFilename, "size", file.getSize(),
                "mime", file.getContentType() == null ? "" : file.getContentType()));
    }
}
