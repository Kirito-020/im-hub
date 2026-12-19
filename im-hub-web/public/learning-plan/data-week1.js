window.PLAN = window.PLAN || [];
window.PLAN.push({
  week: 1,
  theme: '打地基：环境、数据库、认证、会话、消息落库',
  desc: '这一周只做一件事：让「注册 → 登录 → 建会话 → 发消息 → 查历史」在自己机器上跑通。先不碰 WebSocket、Kafka、客服，把地基打牢。',
  days: [
    {
      day: 1,
      title: '环境与工程骨架',
      hours: '约 3 小时',
      goal: '把 JDK、Maven、MySQL、Redis、Kafka、Node 全部跑起来，并能启动一个空的 Spring Boot 服务。',
      deliver: ['环境自检通过', '空服务 200', 'Knife4j 能打开'],
      sections: [
        {
          title: '装齐并验证 5 个中间件',
          goal: '确认机器上 JDK 21、Maven 3.9+、MySQL 8+、Redis 7、Kafka 4.x、Node 18+ 都能用。',
          result: '每个组件都能用一条命令证明「活着」，并知道它们分别监听哪个端口。',
          tech: {
            name: 'JDK / Maven / MySQL / Redis / Kafka / Node',
            why: '这个项目是 Spring Boot 单体，不装 Docker 也要能跑；每个中间件承担不同职责，缺一个后面就会卡住。',
            intro: 'JDK 跑 Java；Maven 拉依赖并打包；MySQL 存业务数据；Redis 存序号、未读、队列、在线状态；Kafka 做跨实例消息广播；Node 只用来跑前端和联调脚本。'
          },
          role: '环境不通，后面 27 天全是空谈；这一步的本质是建立「出问题先确认哪个组件挂了」的排查习惯。',
          backend: [
            '执行 `java -version`、`mvn -v`、`node -v`，版本对不上先升级，不要硬着头皮继续。',
            'MySQL：`mysql -uroot -p -e "select version()"`；Redis：`redis-cli ping` 应返回 PONG；Kafka：`kafka-topics.bat --list` 能连上 9092。',
            '端口记牢：3306 MySQL、6379 Redis、9092 Kafka、8081/8082 后端、5173 前端。',
            '本机没有 Docker 时，Redis 用 `tools/redis74` 便携版、Kafka 用 `scripts/kafka-start.bat`（KRaft 单节点）。'
          ],
          frontend: '不需要写代码；只要知道前端启动后访问 5173，接口会被代理到 8081。',
          verify: ['`node -v && mvn -v && java -version` 三条都有输出', '`redis-cli ping` 返回 PONG', 'Kafka `--list` 不报连接错误'],
          pitfall: 'Kafka 在 Windows 上官方 bat 依赖已移除的 wmic，直接用 `scripts/kafka-start.bat` 里的 `java -cp libs/* kafka.Kafka` 方式启动。'
        },
        {
          title: '用 Spring Initializr 建工程，按「单体模块化」分包',
          goal: '建出 `im-hub-server`，依赖选 Web、Validation、WebSocket、Redis、Kafka、MyBatis-Plus、MySQL、JWT，包结构分成 common / infra / modules。',
          result: '项目能编译，目录结构一眼能看出「公共能力、基础设施、业务模块」三层。',
          tech: {
            name: 'Spring Boot 3.5 + 单体模块化分包',
            why: '你基础不牢，先不要上微服务；单体里用包边界隔离模块，既能快速开发，又能讲清楚「以后怎么拆」。',
            intro: 'common 放统一响应/异常/上下文；infra 放 MyBatis、Redis、Kafka、WebSocket 配置；modules 下按 auth/user/chat/agent/ticket 分业务。'
          },
          role: '包结构决定了你后面找代码的速度；面试时也能说明「模块之间只通过 Service 和事件交互」。',
          backend: [
            '`com.yg.imhub` 下依次建 common、infra、modules；启动类加 `@MapperScan({"com.yg.imhub.modules.**.mapper","com.yg.imhub.infra.mq"})`。',
            'pom 里 Spring Boot 用 3.5.x，MyBatis-Plus 用 3.5.18 + `mybatis-plus-jsqlparser`（分页需要它）。',
            '先只写一个 `/api/health` 控制器，证明工程能启动。',
            '不要在 Controller 里写业务；Controller 只做参数校验和调用 Service。'
          ],
          frontend: '前端不用改；它只认 `http://localhost:8081/api/**` 这一组接口。',
          verify: ['`mvn -DskipTests package` 成功', '`java -jar target/im-hub-server.jar` 启动无异常', '浏览器访问 `http://127.0.0.1:8081/api/health` 返回 `code:0`'],
          pitfall: 'JDK 21 运行/编译；实体已启用 Lombok `@Getter/@Setter`，不要再手写访问器。升级 Lombok 时先确认版本支持当前 JDK，否则编译期会报找不到 getter。'
        },
        {
          title: '配置 Knife4j，建立「接口先文档」的习惯',
          goal: '打开 `http://localhost:8081/doc.html`，能看到 health 接口并直接调用。',
          result: '以后每加一个接口，先在 Knife4j 里自测，再告诉前端。',
          tech: {
            name: 'springdoc + Knife4j',
            why: '你需要一个不用写前端就能调接口的工具；Knife4j 比原生 Swagger 更适合中文项目。',
            intro: 'springdoc 扫描注解生成 OpenAPI JSON，Knife4j 提供 doc.html 页面；本项目排除了 Knife4j 的自动配置以兼容 springdoc 2.8。'
          },
          role: '它是你和「前端」之间唯一的合同：路径、参数、返回结构都以文档为准。',
          backend: [
            '`application.yml` 配 `springdoc.api-docs.path=/v3/api-docs`、`knife4j.enable=true`。',
            '控制器加 `@Tag`、方法加 `@Operation(summary="...")`，参数用 `@Parameter` 或直接写清 DTO 校验注解。',
            '排除 `Knife4jAutoConfiguration`，否则 `/v3/api-docs` 会 500（`getGroupConfigs` 方法不存在）。'
          ],
          frontend: '前端不需要看 Knife4j 源码；它按同一份 JSON 契约调用接口。',
          verify: ['`/v3/api-docs` 返回 200 且 JSON 里有 paths', 'doc.html 能展开接口并发送请求'],
          pitfall: 'Knife4j 版本和 springdoc 版本必须匹配；遇到 500 先看后端日志里的 NoSuchMethodError。'
        }
      ]
    },
    {
      day: 2,
      title: '数据库设计：14 张表与关键索引',
      hours: '约 3.5 小时',
      goal: '理解每张表为什么存在，能自己执行 `db/init.sql` 并造出两个用户。',
      deliver: ['14 张表建好', '唯一键理解', '能手写 3 条查询'],
      sections: [
        {
          title: '从业务倒推表结构',
          goal: '说清楚 users / conversations / members / messages / cs_session / ticket 这几张核心表的关系。',
          result: '能在纸上画出 ER 图：一个用户多个会话、一个会话多个成员、一个会话多条消息、一个客服会话对应一个工单。',
          tech: {
            name: 'MySQL 8 + InnoDB + utf8mb4',
            why: '关系型数据用 MySQL 最稳；utf8mb4 才能存 emoji（聊天必须有）。',
            intro: 'InnoDB 支持事务和行锁，是本项目 CAS 抢单、工单状态机的基础。'
          },
          role: '表结构是后面所有接口的地基；字段设计错了，后面 3 周都在补坑。',
          backend: [
            '先建 `im_user`，再建 `im_conversation`、`im_conversation_member`、`im_message`，保证外键关系清晰。',
            '客服相关：`cs_session` 一条记录对应一个客服会话，`agent_id` 为空表示还在排队。',
            '工单相关：`ticket` 存状态与 SLA 时限，`ticket_log` 存每一次流转，审计和详情页都读它。',
            '不要一上来就分库分表；本项目单表几十万行，索引足够。'
          ],
          frontend: '前端只关心接口返回的 JSON 字段，不关心表名；但字段命名要稳定，否则前端要跟着改。',
          verify: ['`SHOW TABLES` 能看到 14 张表', '`DESC im_message` 能看到 seq、client_msg_id、status', '能手写「查某会话最近 10 条消息」SQL'],
          pitfall: '消息表不要用自增 id 当排序依据；跨实例自增不连续，必须用会话内 seq。'
        },
        {
          title: '三个唯一键：幂等与顺序的命门',
          goal: '理解 `uk_client_msg`、`uk_conv_seq`、`uk_biz_key` 分别防什么问题。',
          result: '能解释「为什么重复发消息不会产生两条」「为什么群聊不能用空串做 biz_key」。',
          tech: {
            name: '唯一索引 + 业务键',
            why: '分布式/并发场景下，应用层「先查再插」一定会有竞态，最终要靠数据库唯一键兜底。',
            intro: '唯一索引让数据库帮你做原子判重；插入冲突时捕获 DuplicateKeyException 再回查。'
          },
          role: '这三个键是消息「不重、不乱」的最后一道保险，也是面试高频追问点。',
          backend: [
            '`im_message(sender_id, client_msg_id)` 唯一：同一发送者同一客户端消息 ID 只能落一条。',
            '`im_message(conversation_id, seq)` 唯一：同一会话序号不能重复，Redis 分配冲突时靠它暴露问题。',
            '`im_conversation.biz_key` 唯一：单聊用 `min:max`，群聊用 `group:uuid`，客服用 `cs:userId:uuid`；空串会互相撞。',
            '插入冲突不要直接 500：捕获后按业务键回查，返回已有记录。'
          ],
          frontend: '前端发消息时生成 `clientMsgId`（UUID），重试时复用同一个，后端才能幂等。',
          verify: ['手动插入两条相同 `(sender_id, client_msg_id)`，第二条报 Duplicate entry', '建两个群聊，确认 biz_key 不同'],
          pitfall: 'MySQL 唯一索引允许多个 NULL，但不允许多个空串；群聊早期用空串导致第二个群创建失败。'
        },
        {
          title: '执行建表脚本并造数据',
          goal: '用 `db/init.sql` 建库，插入 2 个用户、1 个单聊会话、3 条消息。',
          result: '数据库里有可查询的真实数据，后面接口能直接跑。',
          tech: {
            name: 'SQL 脚本 + DataSeeder',
            why: '手工造数据容易漏字段；脚本可重复执行，Seeder 让首次启动就有演示数据。',
            intro: '`CREATE TABLE IF NOT EXISTS` 保证重复执行不报错；Seeder 用代码插入 BCrypt 密码，避免明文。'
          },
          role: '没有数据就没法验证接口；这一步也让你熟悉「表字段 → 实体类」的映射。',
          backend: [
            '`mysql -uroot -p < db/init.sql` 执行建表。',
            '启动应用，`DataSeeder` 会插入 demo/agent1/agent2/supervisor/admin 等账号（密码 demo123）。',
            '用 `SELECT id, username, role FROM im_user` 确认角色正确。',
            '手动插消息时 seq 从 1 开始，不要跳号。'
          ],
          frontend: '前端登录用 demo/demo123 即可；不需要自己造前端 mock 数据。',
          verify: ['`SELECT COUNT(*) FROM im_user` ≥ 6', '`SELECT * FROM im_conversation` 有单聊记录', '消息表 seq 连续'],
          pitfall: 'MySQL 8 默认 caching_sha2_password，JDBC 串要加 `allowPublicKeyRetrieval=true`，否则连接失败。'
        }
      ]
    },
    {
      day: 3,
      title: '统一基础设施：响应、异常、拦截器、MyBatis-Plus',
      hours: '约 3 小时',
      goal: '把「每个接口都长一样」这件事做成基础设施，后面写业务只关心业务。',
      deliver: ['统一响应', '全局异常', 'traceId', '分页可用'],
      sections: [
        {
          title: '统一响应 R 与错误码',
          goal: '所有接口返回 `{code,msg,data,traceId}`，成功 code=0。',
          result: '前端只需要判断 code 是否为 0，不用为每个接口写不同的解析。',
          tech: {
            name: '泛型 record R<T> + ErrorCode 枚举',
            why: '统一结构能减少联调成本；错误码枚举避免到处写魔法数字。',
            intro: 'record 是 Java 16+ 的不可变数据载体；ErrorCode 里放业务码和默认文案。'
          },
          role: '它是前后端的共同语言，也是你排查问题时第一眼要看的东西。',
          backend: [
            '`R.ok(data)` / `R.fail(code,msg)`；Controller 直接返回 `R<XxxVO>`。',
            'ErrorCode 至少覆盖：参数错误 40001、未登录 40101、无权限 40301、不存在 40401、冲突 40901、限流 42901、敏感词 46001、系统错误 50000。',
            '业务异常统一抛 `BizException`，不要返回 null 让前端猜。'
          ],
          frontend: 'axios 拦截器里判断 `body.code !== 0` 就弹错误；不需要每个页面单独处理。',
          verify: ['成功接口返回 code=0', '参数校验失败返回 40001 且 HTTP 400'],
          pitfall: 'HTTP 状态码和业务 code 要同时正确：未登录既要 401，也要业务码 40101。'
        },
        {
          title: '全局异常处理与 traceId',
          goal: '任何异常都返回统一结构，并且日志里能按 traceId 串起一次请求。',
          result: '前端看到的是友好文案，后端日志能用 traceId 找到整条链路。',
          tech: {
            name: '@RestControllerAdvice + MDC/ThreadLocal',
            why: '不写全局异常，每个 Controller 都要 try-catch；没有 traceId，跨服务排查只能靠猜。',
            intro: 'traceId 放在响应头和日志里，MQ 事件也带上，出问题能一路追。'
          },
          role: '这是「能维护」和「写完就跑」的分水岭。',
          backend: [
            '`GlobalExceptionHandler` 处理 BizException、参数校验、上传超限、未知异常。',
            '未知异常返回 500，并把 traceId 回给前端；不要暴露堆栈。',
            '`TraceIdInterceptor` 读 `X-Trace-Id`，没有就生成，写入 MDC 和响应头。'
          ],
          frontend: '前端可以把响应头 `X-Trace-Id` 展示在错误提示里，方便报障。',
          verify: ['故意传错参数，返回 40001', '日志里搜同一个 traceId 能看到请求与异常'],
          pitfall: '异步线程/线程池会丢 MDC，跨线程要手动传递 traceId。'
        },
        {
          title: 'MyBatis-Plus：分页、逻辑删除、乐观锁',
          goal: '配好分页插件、逻辑删除、`@Version`，并写一个分页查询验证。',
          result: '工单/敏感词列表能正确分页，删除是逻辑删除，并发更新有版本号保护。',
          tech: {
            name: 'MyBatis-Plus 3.5.18 + jsqlparser',
            why: '比手写 MyBatis XML 快，单表 CRUD 几乎零 SQL；复杂查询仍可写注解 SQL。',
            intro: 'BaseMapper 提供 CRUD；分页需要 `PaginationInnerInterceptor`；逻辑删除靠 `deleted` 字段。'
          },
          role: '后面 80% 的单表操作都靠它，写业务前必须先配好。',
          backend: [
            '`MybatisPlusConfig` 注册分页与乐观锁插件；实体 `Ticket.version` 加 `@Version`。',
            '`application.yml` 配 `logic-delete-field: deleted`，查询自动带 `deleted=0`。',
            '分页接口要把 `size` 夹到 100 以内，防止一次拉全表。'
          ],
          frontend: '前端只传 page/size，返回 `records/total`；不需要自己算总数。',
          verify: ['`GET /api/tickets?page=1&size=10` 返回 total 和 records', '逻辑删除后查询不到该记录'],
          pitfall: '`updateById` 会忽略 null 字段；要清空字段必须用 `LambdaUpdateWrapper.set(col, null)`。'
        }
      ]
    },
    {
      day: 4,
      title: '认证：注册、登录、JWT 双 token、登出',
      hours: '约 4 小时',
      goal: '写出注册/登录/刷新/登出/me 五个接口，并能用 Knife4j 走通。',
      deliver: ['BCrypt 密码', '双 token', '拦截器鉴权'],
      sections: [
        {
          title: '注册：BCrypt 与「角色不能自选」',
          goal: '实现 `POST /api/auth/register`，密码加密存储，注册出来的账号永远是 USER。',
          result: '数据库里看不到明文密码；用 role=ADMIN 注册也只会得到 USER。',
          tech: {
            name: 'BCrypt + 参数校验',
            why: 'MD5 可被彩虹表破解；BCrypt 自带盐且计算慢，适合存密码。',
            intro: '`BCryptPasswordEncoder.matches` 校验，`encode` 生成 `$2a$...` 字符串。'
          },
          role: '账号体系是所有权限的起点；注册接口是最容易被提权的地方。',
          backend: [
            '用户名去空格转小写，校验 3–24 位；密码至少 6 位。',
            '`req.role` 一律忽略，固定写 USER；坐席/管理员只能由种子数据或后台创建。',
            '重复用户名返回 409，不要返回 500。'
          ],
          frontend: '前端注册页只传 username/password/nickname；不要传 role。',
          verify: ['注册后 `SELECT password` 是 `$2a$` 开头', '传 role=ADMIN 注册，返回的 user.role 是 USER'],
          pitfall: 'BCrypt 每次加密结果不同是正常的，比较必须用 matches，不能字符串相等。'
        },
        {
          title: '登录与双 token：access 15 分钟 + refresh 7 天',
          goal: '实现登录返回 accessToken/refreshToken，并支持 `/auth/refresh` 轮换。',
          result: 'access 过期后前端能无感刷新，不需要用户重新登录。',
          tech: {
            name: 'JWT（HS256）+ Redis 存 refresh',
            why: 'JWT 无状态、适合横向扩展；但只发 access 会导致 15 分钟掉登录，所以要双 token。',
            intro: 'access 放用户 id/角色/jti/过期时间；refresh 存 Redis，刷新时轮换并返回新的两个 token。'
          },
          role: '登录态是 WebSocket、工单、客服所有接口的前置条件。',
          backend: [
            '登录失败计数放 Redis，10 次锁 5 分钟；成功清零。',
            '`jti` 用于登出黑名单：登出后把 jti 写 Redis，TTL 到 token 过期。',
            'refresh 必须校验 Redis 里的值，轮换后旧 refresh 立即失效。',
            '不要把密码错误和用户不存在分开提示，统一「用户名或密码不正确」。'
          ],
          frontend: 'axios 拦截器里 401 时单飞调用 refresh，成功后重放原请求；失败才跳登录页。',
          verify: ['登录返回两个 token', '连续刷新两次都成功，旧 refresh 第三次返回 401', '登出后旧 access 调 me 返回 401'],
          pitfall: 'refresh 只返回 access 不返回新 refresh，会导致第二次刷新失败；必须成对轮换。'
        },
        {
          title: '拦截器鉴权与 /auth/me',
          goal: '除登录/注册/健康检查外，所有 `/api/**` 都要求 Bearer token。',
          result: '不带 token 访问任何业务接口都返回 401；带 token 能拿到当前用户。',
          tech: {
            name: 'HandlerInterceptor + ThreadLocal UserContext',
            why: '和苍穹外卖的 JWT 拦截器思路一致，但这里把用户信息放进 ThreadLocal，Service 层随取随用。',
            intro: '拦截器解析 token → 查用户 → 写入 UserContext → 请求结束清理，避免线程复用串数据。'
          },
          role: '它是权限校验的第一道门，后面所有 `UserContext.userId()` 都依赖它。',
          backend: [
            '`AuthInterceptor` 放行 OPTIONS；校验 token 类型必须是 access。',
            '用户被禁用/删除时也要拒绝。',
            '`afterCompletion` 必须 `UserContext.clear()`，否则线程池会串用户。'
          ],
          frontend: '所有请求带 `Authorization: Bearer <accessToken>`；WS 不用这个头，改用一次性 ticket。',
          verify: ['无 token 调 `/api/conversations` 返回 401', '带 token 调 `/api/auth/me` 返回自己的信息'],
          pitfall: '拦截器抛异常不会走全局异常处理器，要自己写响应体，否则前端拿到空 500。'
        }
      ]
    },
    {
      day: 5,
      title: '会话：单聊幂等、群聊、成员权限',
      hours: '约 3.5 小时',
      goal: '实现创建单聊/群聊、会话列表、会话详情，并保证「重复点发消息不会建出两个会话」。',
      deliver: ['单聊幂等', '群聊可重复创建', '成员校验'],
      sections: [
        {
          title: '单聊：用 biz_key 做幂等',
          goal: '同一对用户无论点多少次「发消息」，都返回同一个会话。',
          result: '数据库里一对用户只有一条 type=1 的会话。',
          tech: {
            name: '业务唯一键 min:max + 唯一索引',
            why: '应用层先查再插有并发窗口；唯一索引让数据库做最终判重。',
            intro: '`biz_key = min(userA,userB) + ":" + max(...)`，与顺序无关。'
          },
          role: '它是「会话不重复」的核心，也避免前端列表出现两个同名会话。',
          backend: [
            '先按 biz_key 查，存在直接返回详情。',
            '不存在则插入，捕获 DuplicateKeyException 后回查返回。',
            '插入会话后给双方各插一条成员记录（member_role=0）。'
          ],
          frontend: '前端点「发消息」只传 targetUserId，不需要自己拼 biz_key。',
          verify: ['连续调用两次创建单聊，返回同一个 id', '数据库 type=1 记录只有一条'],
          pitfall: '不要用 `userId + ":" + targetId`，A→B 和 B→A 会建出两条。'
        },
        {
          title: '群聊：为什么空串会炸唯一键',
          goal: "能连续创建多个群聊，理解 `biz_key=''` 的问题。",
          result: '第二个群聊也能创建成功，数据库 biz_key 形如 `group:uuid`。',
          tech: {
            name: 'UUID 业务键',
            why: '群聊没有天然唯一键，但唯一索引不允许重复空串。',
            intro: 'UUID 只用于占位，不参与查询；群聊靠 id 定位。'
          },
          role: '这是典型的「唯一索引 + 默认值」坑，面试常问。',
          backend: [
            '群聊 `biz_key = "group:" + UUID.randomUUID()`。',
            '创建者 member_role=2（群主），被邀请者=1。',
            '邀请成员时校验用户存在、去重、最多 50 人。'
          ],
          frontend: '前端建群只传 title 和 memberIds；不需要生成 biz_key。',
          verify: ['连续创建两个群都返回 200', '`SELECT biz_key FROM im_conversation WHERE type=2` 各不相同'],
          pitfall: '把列改成允许 NULL 也能解决，但会让「空值」语义变多；用随机业务键更直观。'
        },
        {
          title: '成员校验：所有会话操作的第一道门',
          goal: '实现 `requireMember(conversationId,userId)`，非成员一律 403。',
          result: '不在会话里的人既不能看历史，也不能发消息。',
          tech: {
            name: '成员表查询 + 业务异常',
            why: '会话是私密数据，必须每次校验，不能只依赖前端隐藏入口。',
            intro: '查询 `im_conversation_member` 且 `left_at IS NULL`；没有记录就抛 FORBIDDEN。'
          },
          role: '后面消息、已读、撤回、客服接入都复用它，是权限的最小单元。',
          backend: [
            '会话不存在返回 404，存在但不是成员返回 403，两者要区分。',
            '退群用 `left_at` 软删除，重新入群要显式置回 NULL。',
            '不要把成员列表缓存在本地 Map，双实例会不一致。'
          ],
          frontend: '前端收到 403 时提示「你不在该会话中」，并刷新列表。',
          verify: ['用第三者 token 调 `/api/messages?conversationId=...` 返回 403', '退群后查不到该会话'],
          pitfall: '`updateById` 无法把 `left_at` 置回 null，必须用 UpdateWrapper。'
        }
      ]
    },
    {
      day: 6,
      title: '消息落库：seq、幂等、历史分页',
      hours: '约 4 小时',
      goal: '实现发消息、查历史、撤回，保证「不重、不乱、可分页」。',
      deliver: ['seq 单调', 'clientMsgId 幂等', '历史分页'],
      sections: [
        {
          title: '消息模型：type、extra、status',
          goal: '设计一张能同时存文本、图片、文件、系统消息、卡片的消息表。',
          result: '不同类型消息共用一张表，前端按 type 渲染。',
          tech: {
            name: 'type 枚举 + extra JSON',
            why: '为每种消息建表会导致查询复杂；JSON 存附件元数据足够灵活。',
            intro: 'type：1 文本、2 图片、3 文件、4 系统、5 卡片；extra 存 `{url,name,size,mime}`。'
          },
          role: '消息表是 IM 的核心，字段设计决定后面撤回、引用、搜索好不好做。',
          backend: [
            '系统消息只能服务端写：客户端传 type=4 直接 400。',
            '附件 URL 必须是 `/uploads/...` 相对路径，禁止 `javascript:` 等伪协议。',
            '撤回把 status 改 2，并把 content/extra 置空，避免历史里还能看到。'
          ],
          frontend: '前端按 type 选择气泡样式；图片/文件只认 `/uploads/` 开头的地址。',
          verify: ['发文本、图片、文件三种消息，type/extra 正确', '客户端伪造 type=4 被拒绝'],
          pitfall: 'MySQL JSON 列读出来是字符串，需要 Jackson 反序列化；不要让前端拿到转义后的字符串。'
        },
        {
          title: 'seq：Redis INCR + 唯一索引兜底',
          goal: '每个会话内的消息序号从 1 开始单调递增，跨实例也不重复。',
          result: '同一会话消息 seq 连续；并发发送也不会撞号。',
          tech: {
            name: 'Redis INCR + DB 唯一键',
            why: '数据库自增 id 不是会话内连续；用 Redis 原子自增最快，唯一索引兜底。',
            intro: 'key=`im:seq:{convId}`，首次用 `MAX(seq)` 初始化；`INCR` 原子分配。'
          },
          role: 'seq 是分页、已读、断线补偿、排序的统一基准。',
          backend: [
            '`setIfAbsent(key, maxSeq)` 再 `increment`；不要在应用里读-加-写。',
            '插入消息时如果唯一键冲突，说明 seq 分配异常，要告警并回查。',
            '历史接口按 `seq < beforeSeq ORDER BY seq DESC LIMIT n`，返回前再翻正序。'
          ],
          frontend: '前端按 seq 排序、去重；不要按 createdAt 排序（同一毫秒会乱）。',
          verify: ['连发 5 条，seq 为 1..5', '两个实例同时发，seq 不重复'],
          pitfall: 'Redis 重启丢 key 时，必须用数据库 MAX(seq) 重新初始化，否则从 1 开始撞唯一键。'
        },
        {
          title: '发送幂等：clientMsgId + 冲突回查',
          goal: '同一 clientMsgId 重发只落一条消息。',
          result: '网络重试/用户连点都不会产生两条消息。',
          tech: {
            name: '客户端消息 ID + 唯一索引',
            why: '服务端无法区分「重试」和「真的发了两条」，必须由客户端提供幂等键。',
            intro: '前端每次发送生成 UUID，重试复用同一个；后端先查后插，冲突再回查。'
          },
          role: '它是消息「不重」的关键，也是前端乐观上屏能对账的前提。',
          backend: [
            '先按 `(senderId, clientMsgId)` 查，存在直接返回已有 VO。',
            '插入捕获 DuplicateKeyException，再查一次返回。',
            '发送成功后把发送者自己的 read_seq 推到最新，避免自己算未读。'
          ],
          frontend: '前端生成 `crypto.randomUUID()`；收到 ACK/响应后用 clientMsgId 替换本地临时消息。',
          verify: ['同一 clientMsgId 连发两次，返回同一 id', '数据库只有一条记录'],
          pitfall: '只在应用层查重仍有并发窗口，必须捕获唯一键异常。'
        }
      ]
    },
    {
      day: 7,
      title: '第一周收口：接口走查 + 3 条自动化用例',
      hours: '约 3 小时',
      goal: '不写新功能，用 Knife4j/curl 把第一周链路走通，并写出 3 条可重复运行的测试。',
      deliver: ['链路走通', '3 条 e2e', '一页复盘'],
      sections: [
        {
          title: '用 Knife4j 走通主链路',
          goal: '注册 → 登录 → 建单聊 → 发消息 → 查历史 → 撤回，全程不写前端。',
          result: '每一步都有请求/响应截图或记录，能说清每个字段从哪来。',
          tech: {
            name: 'Knife4j / curl',
            why: '后端必须能独立自测，不能等前端页面做好了才发现接口有问题。',
            intro: 'Knife4j 会自动带 Authorization 头；curl 适合写进脚本复用。'
          },
          role: '这是你第一次完整走通业务闭环，也是后面联调的标准动作。',
          backend: [
            '先调登录拿 token，点右上角 Authorize 填入。',
            '建会话后用返回的 id 调消息接口；注意 `clientMsgId` 每次要新的。',
            '撤回后重新查历史，确认 content 为空、status=2。'
          ],
          frontend: '不需要打开 5173；等第二周实时链路通了再联调页面。',
          verify: ['5 个接口全部 200', '历史里能看到自己发的消息', '撤回后内容为空'],
          pitfall: 'Knife4j 的 Authorize 有时不会自动带到 try it out，手动加 `Bearer ` 前缀。'
        },
        {
          title: '写 3 条 node:test 用例',
          goal: '把「登录成功、发消息幂等、非成员 403」固化成测试。',
          result: '`node --test tests/e2e.test.mjs` 能跑，失败时能定位是哪个规则坏了。',
          tech: {
            name: 'node:test + fetch',
            why: '不用引入 JUnit 也能做接口回归；脚本和前端同栈，调试成本低。',
            intro: '每个 test 里用 fetch 调接口，assert 断言状态码和字段。'
          },
          role: '测试是「你敢改代码」的底气，也是面试时能展示的工程习惯。',
          backend: [
            '测试里不要硬编码自增 id，用登录返回的 user.id。',
            '每个用例自己造数据（随机用户名），避免互相污染。',
            '断言要包含 HTTP 状态码和业务 code。'
          ],
          frontend: '前端联调前先跑一遍 e2e，确认后端契约没变。',
          verify: ['3 条用例全绿', '故意改坏一个接口，测试能红'],
          pitfall: '测试共用 demo 账号会互相影响未读数；新用例尽量用新注册用户。'
        },
        {
          title: '复盘：画一张时序图，列出 3 个没懂的点',
          goal: '用自己的话讲清「一条消息从点击发送到落库」经过了哪些类。',
          result: '一张手绘/ProcessOn 时序图 + 3 个待解决问题，作为第二周输入。',
          tech: {
            name: '时序图 + 复盘笔记',
            why: '能画出来才说明真懂；只跟着敲代码很容易「一关电脑就忘」。',
            intro: '横轴是浏览器、Controller、Service、Redis、MySQL，纵轴是调用顺序。'
          },
          role: '复盘决定第二周能不能加速；不懂的点不要留到第 4 周。',
          backend: [
            '标出事务边界：哪些操作在同一个 `@Transactional` 里。',
            '标出可能失败的点：Redis、MySQL、唯一键冲突。',
            '把不懂的 3 个点写成问题，第二天带着问题学。'
          ],
          frontend: '不需要画前端时序，知道「前端只负责发请求和渲染」即可。',
          verify: ['能不看代码复述 send 的 6 个步骤', '3 个问题写进笔记'],
          pitfall: '不要抄网上的通用时序图，必须写本项目真实的类名和方法名。'
        }
      ]
    }
  ]
});