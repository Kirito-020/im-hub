# IM Hub

一个可以在本地运行的 IM + 客服工单系统。

## 简介

IM Hub 提供即时通讯、在线客服和工单协作能力：

- 用户可以单聊、建群、收发消息，支持撤回、已读和未读数。
- 客户可以发起客服咨询，进入排队，由在线坐席接入。
- 坐席可以接入、转接、结束会话，并邀请客户评价。
- 客服可以把会话转成工单，后续进行指派、处理、解决和关闭。
- 系统还提供站内通知、快捷回复、敏感词管理和运营看板。

## 功能特性

- 单聊 / 群聊
- 文本、图片、文件消息
- 消息撤回、已读回执、未读数
- 客服排队与自动分配
- 坐席接入、转接、结束会话
- 客户满意度评价
- 工单创建、指派、处理、解决、关闭
- 工单 SLA 超时提醒
- 站内通知
- 快捷回复
- 敏感词管理
- 运营看板

## 环境要求

- JDK 21
- Maven
- MySQL 8
- Redis
- Kafka（不启动也能启动项目，但自动分配和 SLA 等功能不可用）

## 快速开始

### 1. 初始化数据库

在 `im-hub-server` 目录下执行：

```bash
mysql -uroot -p < db/init.sql
```

会创建 `im_hub` 数据库和需要的表。

### 2. 配置数据库连接

复制配置模板：

```powershell
Copy-Item src/main/resources/application-local.yaml.example `
          src/main/resources/application-local.yaml
```

打开 `application-local.yaml`，填写自己的数据库密码和 JWT 密钥：

```yaml
spring:
  datasource:
    username: root
    password: <your-database-password>

im:
  jwt:
    secret: <your-random-secret>
```

`application-local.yaml` 已被 `.gitignore` 排除，不会被提交。

也可以使用环境变量：

```powershell
$env:DB_USER="root"
$env:DB_PASSWORD="<your-database-password>"
$env:JWT_SECRET="<your-random-secret>"
```

### 3. 启动依赖服务

```bash
# Redis
redis-server

# Kafka（按本地安装方式启动，默认端口 9092）
```

### 4. 启动项目

```bash
mvn spring-boot:run
```

默认端口：`8081`。

也可以打包后运行：

```bash
mvn clean package -DskipTests
java -jar target/im-hub-server-0.0.1-SNAPSHOT.jar
```

## 访问

- 接口文档（Knife4j，推荐）：`http://127.0.0.1:8081/doc.html`
- 接口文档（Swagger UI）：`http://127.0.0.1:8081/swagger-ui.html`
- OpenAPI 原始 JSON：`http://127.0.0.1:8081/v3/api-docs`
- 健康检查：`http://127.0.0.1:8081/api/health`

> 两套 UI 共用同一份 OpenAPI 文档。Knife4j 带中文菜单、离线文档导出和调试面板；
> Swagger UI 是 springdoc 原生界面。二者可同时使用，互不影响。

## 配置说明

| 配置 / 环境变量 | 说明 |
| --- | --- |
| `DB_USER` | 数据库用户名 |
| `DB_PASSWORD` | 数据库密码，无默认值 |
| `JWT_SECRET` | JWT 签名密钥，无默认值 |
| `IM_INSTANCE_ID` | 实例 ID，多实例部署时使用 |
| `im.seed.enabled` | 空库是否初始化演示数据 |


## License

本项目仅用于学习和演示，如需开源请根据实际情况补充 License。

