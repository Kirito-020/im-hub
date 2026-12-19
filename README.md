# IM Hub

一个可以在本地完整运行的 IM + 在线客服 + 工单中台，前后端一体仓库。

- **im-hub-server** — Spring Boot 3 + Java 21 后端，负责即时通讯、客服排队与分配、工单流转
- **im-hub-web** — Vue 3 + Vite + Element Plus 前端，包含登录、聊天、客服工作台、工单与后台

## 功能

- 单聊 / 群聊，文本、图片、文件消息
- 消息撤回、已读回执、未读数、置顶、免打扰
- 客服排队与自动分配，坐席接入、转接、结束会话
- 客户满意度评价、快捷回复、敏感词管理
- 工单创建、指派、处理、解决、关闭，带 SLA 超时提醒
- 站内通知、运营看板

## 目录结构

```
im-hub/
├── im-hub-server/          后端（Spring Boot）
│   ├── src/
│   ├── db/init.sql         MySQL 建表脚本
│   └── pom.xml
├── im-hub-web/             前端（Vue 3 + Vite）
│   ├── src/
│   └── package.json
├── scripts/
│   ├── start-dev.ps1       一键启动 MySQL / Redis / Kafka / 前端
│   └── stop-dev.ps1        一键停止
└── start-dev.bat           双击入口
```

## 环境要求

| 组件 | 版本 | 说明 |
| --- | --- | --- |
| JDK | 21 | 后端编译运行 |
| Maven | 3.9+ | 后端构建 |
| Node.js | 18+ | 前端构建（已验证 24.x） |
| MySQL | 8+ | 业务库 |
| Redis | 7.4+ | 会话、心跳、限流 |
| Kafka | 4.x | 事件流转（不启动也能运行，但自动分配和 SLA 不可用） |

Redis 与 Kafka 用便携版放在 `tools/` 下即可，脚本会自动探测：

```
tools/
├── redis74/Redis-7.4.0-Windows-x64-msys2/
└── kafka_2.13-4.4.0/
```

不放在 `tools/` 也可以，`scripts\start-dev.ps1` 支持 `-ToolsRoot` 指定，或者退回 `D:\im+hub\tools`。

## 快速开始

### 1. 初始化数据库

```bash
cd im-hub-server
mysql -uroot -p < db/init.sql
```

### 2. 配置本地环境

```powershell
Copy-Item im-hub-server/src/main/resources/application-local.yaml.example `
          im-hub-server/src/main/resources/application-local.yaml
```

填写数据库密码与 JWT 密钥（该文件已被 `.gitignore` 排除，不会被提交）：

```yaml
spring:
  datasource:
    username: root
    password: <your-database-password>

im:
  jwt:
    secret: <your-random-secret>
```

也可以用环境变量：`DB_USER`、`DB_PASSWORD`、`JWT_SECRET`。

### 3. 启动依赖服务

双击仓库根目录的 `start-dev.bat`，或：

```powershell
.\scripts\start-dev.ps1            # MySQL + Redis + Kafka + 前端
.\scripts\start-dev.ps1 -WithServer # 顺便启动后端
```

脚本是幂等的，已在运行的组件会跳过；日志写到 `logs/`。

### 4. 启动后端

在 IDEA 里运行 `ImHubServerApplication`，或：

```bash
cd im-hub-server
mvn spring-boot:run
```

### 5. 启动前端

```bash
cd im-hub-web
npm install
npm run dev
```

## 访问

| 地址 | 说明 |
| --- | --- |
| http://localhost:5173 | 前端页面 |
| http://localhost:8081/doc.html | Knife4j 接口文档（推荐） |
| http://localhost:8081/swagger-ui.html | Swagger UI |
| http://localhost:8081/v3/api-docs | OpenAPI 原始 JSON |
| http://localhost:8081/api/health | 健康检查 |

演示账号：`demo` / `agent1` / `supervisor` / `admin`，密码统一 `demo123`。

## 配置说明

| 配置 / 环境变量 | 说明 |
| --- | --- |
| `DB_USER` | 数据库用户名 |
| `DB_PASSWORD` | 数据库密码，无默认值 |
| `JWT_SECRET` | JWT 签名密钥，无默认值 |
| `IM_INSTANCE_ID` | 实例 ID，多实例部署时使用 |
| `im.seed.enabled` | 空库是否初始化演示数据 |

后端详细说明见 [im-hub-server/README.md](im-hub-server/README.md)。

## License

本项目仅用于学习和演示，如需开源请根据实际情况补充 License。