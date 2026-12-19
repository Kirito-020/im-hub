window.PLAN = window.PLAN || [];
window.PLAN.push({
  week: 4,
  theme: '稳定性、联调、交付：把项目变成能讲、能演示、能改的成品',
  desc: '最后一周不堆新功能，做四件事：补权限与安全、验证可靠性、学会和前端联调、把项目讲清楚。完成标准是「别人给你一个 bug，你能定位到层并改掉」。',
  days: [
    {
      day: 22,
      title: '权限与安全：越权、XSS、上传',
      hours: '约 4 小时',
      goal: '把所有「前端藏起来」的入口，在后端真正挡住。',
      deliver: ['越权用例', '附件校验', '上传限制'],
      sections: [
        {
          title: '权限矩阵：谁能做什么',
          goal: '列出 USER/AGENT/SUPERVISOR/ADMIN 对每个接口的权限。',
          result: '一张矩阵表，能指出每个接口的校验点。',
          tech: {
            name: '角色 + 资源归属双重校验',
            why: '只判角色不够：坐席 A 不能结束坐席 B 的会话。',
            intro: '角色决定「能不能做这类事」，归属决定「能不能对这条数据做」。'
          },
          role: '它是所有越权漏洞的总开关。',
          backend: [
            '工单：创建人/处理人/客服角色；客服会话：归属坐席或主管。',
            '管理接口统一 `requireAdmin`；审计只读。',
            '越权返回 403，不要返回 404 掩盖（除非要隐藏资源存在性）。'
          ],
          frontend: '前端按角色隐藏菜单只是体验；后端必须再校验一次。',
          verify: ['路人读别人工单 403', '坐席结束他人会话 403', '普通用户调管理接口 403'],
          pitfall: '只在 Controller 判断角色，Service 被其他入口调用时会绕过。'
        },
        {
          title: '附件安全：只允许 /uploads 相对路径',
          goal: '阻止 `javascript:`、`data:`、外链 URL 进入消息 extra。',
          result: '恶意附件地址被 400 拒绝；历史里的非法地址前端显示「不可用」。',
          tech: {
            name: '服务端白名单 + 前端二次校验',
            why: '前端 `:href` 绑定用户输入就是存储型 XSS；JWT 在 localStorage 会被直接偷走。',
            intro: '正则 `^/uploads/[A-Za-z0-9/_.-]+$`；前端渲染前再判断一次。'
          },
          role: '它是「存储型 XSS」的必修课。',
          backend: [
            '发送消息时校验 extra.url；不合法直接 400。',
            '上传只允许白名单扩展名，大小 ≤10MB，文件名用 UUID。',
            '返回的 URL 必须是相对路径，不能回显用户输入。'
          ],
          frontend: 'MessageBubble 里只对 `/uploads/` 开头的地址渲染链接。',
          verify: ['发 `javascript:alert(1)` 返回 400', '正常图片能预览'],
          pitfall: '只校验 `startsWith("http")` 挡不住 `javascript:`；必须白名单。'
        },
        {
          title: '上传：大小、类型、落库',
          goal: '上传接口限制 10MB，记录 upload_file，异常返回 413。',
          result: '2MB 文件能传，11MB 返回 413，数据库有记录。',
          tech: {
            name: 'multipart 配置 + 异常映射',
            why: 'Spring 默认 1MB，超过会在进 Controller 前抛异常；不映射就是 500。',
            intro: '`spring.servlet.multipart.max-file-size=10MB`；捕获 `MaxUploadSizeExceededException` 返回 413。'
          },
          role: '附件是聊天和工单的必备能力，也是安全事故高发点。',
          backend: [
            'Controller 再校验一次 size，防止配置被改大。',
            '按月份分目录，避免单目录文件过多。',
            '写入 `upload_file` 便于审计和迁移对象存储。'
          ],
          frontend: '上传前先判断大小，给友好提示；最终以服务端为准。',
          verify: ['2MB 上传成功且 upload_file 有记录', '11MB 返回 413'],
          pitfall: '/uploads/** 目前匿名可访问；生产应加签名 URL 或鉴权。'
        }
      ]
    },
    {
      day: 23,
      title: '可靠性与可观测：幂等、重试、日志',
      hours: '约 3 小时',
      goal: '能说清楚每个「可能重复/丢失」的点靠什么兜底。',
      deliver: ['幂等清单', '重试策略', 'traceId 链路'],
      sections: [
        {
          title: '幂等清单：从接口到消费者',
          goal: '列出所有需要幂等的地方：发消息、建会话、抢单、SLA、消费。',
          result: '每处都有唯一键或状态位兜底，重复执行结果一致。',
          tech: {
            name: '唯一键 / CAS / 状态位',
            why: '网络重试、MQ 重复投递是常态；没有幂等就会重复扣款/重复发消息。',
            intro: '消息用 clientMsgId，会话用 biz_key，抢单用 CAS，SLA 用 sla_breached，消费用 consume_record。'
          },
          role: '它是「可靠系统」的核心清单，面试必问。',
          backend: [
            '每个幂等点写清：键是什么、冲突怎么处理、返回什么。',
            '冲突不要直接 500；回查已有结果返回。',
            '消费幂等表要定期清理，避免无限增长。'
          ],
          frontend: '重试时复用同一个 clientMsgId，不要每次生成新的。',
          verify: ['重复调用每个接口结果一致', '消费同一事件两次不重复计数'],
          pitfall: '只在应用层判重仍有并发窗口，必须有数据库唯一约束。'
        },
        {
          title: '重试与补偿：什么时候重试，什么时候放弃',
          goal: '给 Redis、MySQL、Kafka、HTTP 调用分别定重试策略。',
          result: '短暂故障能自愈，持续故障快速失败并告警。',
          tech: {
            name: '有限重试 + 退避 + 死信/告警',
            why: '无限重试会雪崩；不重试会丢消息。',
            intro: 'Kafka 消费失败重试 3 次后记录；outbox 定时补发；WS 推送失败靠 sync 兜底。'
          },
          role: '它决定系统在故障时是「降级」还是「崩溃」。',
          backend: [
            'HTTP 幂等接口才自动重试；非幂等要谨慎。',
            'outbox 发送失败保留 status=0，下一轮再试。',
            '重试要打日志，带 traceId 和重试次数。'
          ],
          frontend: '前端只对幂等请求重试；发送消息靠 clientMsgId 保证安全。',
          verify: ['停 Kafka 后 outbox 堆积，恢复后清空', '重复消费不产生重复数据'],
          pitfall: '在 catch 里无脑重试同一非幂等操作，会造成重复数据。'
        },
        {
          title: '日志与 traceId：出问题怎么查',
          goal: '用一条 traceId 串起 HTTP、Service、MQ、WS。',
          result: '用户报「消息没收到」，5 分钟内能定位到哪一层。',
          tech: {
            name: 'MDC + 结构化日志',
            why: '日志没有关联 id，只能按时间猜。',
            intro: '入口生成 traceId，响应头返回；MQ 事件带上，消费时放回 MDC。'
          },
          role: '它是「可运维」的底线。',
          backend: [
            '关键节点打日志：收到请求、落库、发 MQ、推送结果。',
            '异常日志带参数摘要，不要打印密码/token。',
            '慢 SQL 开 `log-impl` 临时排查。'
          ],
          frontend: '错误提示里带 traceId，方便用户报障。',
          verify: ['按 traceId 能查到一次发送的完整链路', '日志里没有明文密码'],
          pitfall: '异步线程不继承 MDC，要手动 set/clear。'
        }
      ]
    },
    {
      day: 24,
      title: '双实例与部署：从本机到服务器',
      hours: '约 3 小时',
      goal: '能独立启动两个实例，并说清生产环境还差什么。',
      deliver: ['双实例脚本', '端口规划', 'Nginx 拓扑'],
      sections: [
        {
          title: '双实例：端口、instanceId、消费组',
          goal: '用一条命令启动 node-1/node-2，并验证互推。',
          result: '两个实例健康检查都能返回，cluster-check 通过。',
          tech: {
            name: 'Spring Boot 参数覆盖',
            why: '同一个 jar 通过参数变成不同实例，是云原生部署的基本形态。',
            intro: '`--server.port=8082 --im.instance-id=node-2`；消费组按 instanceId 区分。'
          },
          role: '它是「水平扩展」的实操，也是简历里最能写的点。',
          backend: [
            '两个实例共享 MySQL/Redis/Kafka，不共享本地内存。',
            'WS 连接在本机，跨实例靠 Kafka 广播。',
            '定时任务多实例会重复跑，消费端必须幂等。'
          ],
          frontend: '前端只连一个入口；生产由 Nginx 负载均衡。',
          verify: ['`scripts/start-all.ps1` 能起两个', '`cluster-check` 延迟 < 1s'],
          pitfall: '两个实例用同一个 `im.instance-id` 会导致消费组冲突、事件被当成本机已推。'
        },
        {
          title: '启动脚本与配置外置',
          goal: '把端口、密码、JWT 密钥从代码里挪到环境变量。',
          result: '换机器只改环境变量，不改代码。',
          tech: {
            name: '环境变量 + application.yml 占位符',
            why: '密钥进 Git 是重大事故；配置外置才能多环境部署。',
            intro: '`${DB_PASSWORD:6666}`、`${JWT_SECRET:...}`；生产必须覆盖默认值。'
          },
          role: '它是「能交付」和「只能在自己电脑跑」的区别。',
          backend: [
            '列出必须覆盖的变量：DB_USER/DB_PASSWORD/JWT_SECRET/IM_INSTANCE_ID。',
            '启动脚本只做进程管理，不硬编码密码。',
            '生产关闭演示数据：`im.seed.enabled=false`。'
          ],
          frontend: '前端构建时用相对路径 `/api`，不要写死 `localhost:8081`。',
          verify: ['改环境变量后连接串变化', '代码仓库搜不到真实密码'],
          pitfall: '`application.yml` 默认密钥只能用于本地；上线前必须换。'
        },
        {
          title: '生产拓扑：Nginx 做什么',
          goal: '画出浏览器 → Nginx → 双实例 → MySQL/Redis/Kafka 的图。',
          result: '能解释为什么 Nginx 不需要 sticky session。',
          tech: {
            name: 'Nginx 反向代理 + WS Upgrade',
            why: '统一入口、TLS、静态资源、负载均衡；WS 需要 `proxy_read_timeout` 和 Upgrade 头。',
            intro: '`/` 指向 dist，`/api` 与 `/ws` 反代到 upstream；JWT 无状态，不需要粘滞。'
          },
          role: '它是「上线」的最后一公里，也是面试系统设计题。',
          backend: [
            'WS location 必须配 `proxy_http_version 1.1`、`Upgrade`、`Connection`。',
            '`proxy_read_timeout` 要大于心跳间隔，否则 60 秒断一次。',
            '上传目录要么共享存储，要么走对象存储。'
          ],
          frontend: '生产访问 80/443，不再用 5173；构建产物交给 Nginx。',
          verify: ['本地 nginx 配置能反代 /api 与 /ws', 'WS 连接 2 分钟不断'],
          pitfall: '只配 `/api` 不配 `/ws`，页面能开但消息收不到。'
        }
      ]
    },
    {
      day: 25,
      title: '前端联调：只调用，不实现',
      hours: '约 3 小时',
      goal: '看懂前端怎么调后端，能独立定位「是前端还是后端的问题」。',
      deliver: ['登录/刷新链路', 'WS 事件表', '联调清单'],
      sections: [
        {
          title: '登录与 401 单飞刷新',
          goal: '理解前端 axios 拦截器如何处理 token 过期。',
          result: '能复现「access 过期 → 自动刷新 → 重放请求」的完整过程。',
          tech: {
            name: 'axios 拦截器 + 单飞 Promise',
            why: '并发 10 个请求同时 401，不能刷新 10 次；要共用同一个刷新 Promise。',
            intro: '401 → 调 `/auth/refresh` → 写新 token → 重放原请求；失败才跳登录。'
          },
          role: '它是前后端联调最常见的故障点。',
          backend: [
            'refresh 必须返回新的 access+refresh，否则第二次刷新失败。',
            '登录/注册接口的 401 不要触发刷新逻辑。',
            'refresh 失效返回 401，前端清 token 跳登录。'
          ],
          frontend: '你只需要知道：前端会自动带 token、自动刷新；调不通先看 Network 的 401。',
          verify: ['手动改坏 access，页面仍能继续用', 'refresh 失效后跳登录'],
          pitfall: '把登录接口 401 也走刷新，会死循环。'
        },
        {
          title: 'WS 事件表：前端处理哪些消息',
          goal: '列出 MSG/ACK/READ_SYNC/RECALL/CS_* 的字段与前端动作。',
          result: '能对照事件表判断「后端发了吗、前端处理了吗」。',
          tech: {
            name: '事件驱动 UI',
            why: '前端不轮询，所有实时变化都来自事件；字段变更必须同步文档。',
            intro: 'MSG 插入气泡、ACK 替换临时消息、CS_QUEUED 显示排队、CS_ACCEPTED 显示坐席信息。'
          },
          role: '它是前后端契约的核心。',
          backend: [
            '事件统一带 type，必要时带 conversationId/clientMsgId。',
            '客服事件带 sessionId/agentId，前端据此刷新。',
            '错误用 ERROR + code/msg，前端标失败。'
          ],
          frontend: '前端按 type switch；未知类型忽略，不要报错。',
          verify: ['每个事件都能在浏览器 Console 看到', '前端界面随之变化'],
          pitfall: '字段名不一致（如 msgType vs type）会导致前端静默不处理。'
        },
        {
          title: '联调清单：页面 → 接口 → 数据',
          goal: '把 5 个页面各自调用的接口列成表。',
          result: '任何一个页面报错，你能立刻定位到接口和表。',
          tech: {
            name: '契约清单',
            why: '联调不是「点一点」，而是按清单逐项验证。',
            intro: '登录页/消息页/工作台/工单页/管理页，每页 3–8 个接口。'
          },
          role: '它是第 27 天全量回归的脚本基础。',
          backend: [
            '消息页：会话列表、历史、发送、已读、上传、WS。',
            '工作台：排队列表、接入、转接、结束、快捷回复、在线开关。',
            '工单页：列表、详情、创建、分配、响应、解决、关闭、重开。'
          ],
          frontend: '你不需要改页面；按清单用浏览器操作，看 Network 和 Console。',
          verify: ['每页主流程无红色请求', 'Console 无未捕获异常'],
          pitfall: '只看页面「看起来正常」不够，要确认数据真的落库。'
        }
      ]
    },
    {
      day: 26,
      title: '文档与演示：让别人 5 分钟看懂',
      hours: '约 3 小时',
      goal: '补齐 README、架构图、接口说明、3 分钟演示脚本。',
      deliver: ['README', '架构图', '演示脚本'],
      sections: [
        {
          title: 'README：从 clone 到跑起来',
          goal: '写清环境要求、启动步骤、账号、验证命令。',
          result: '换一台机器照 README 能跑起来。',
          tech: {
            name: '可执行文档',
            why: '文档里的命令必须能复制执行；否则等于没写。',
            intro: '环境 → 建库 → 启动中间件 → 启动后端 → 启动前端 → 登录账号 → 测试命令。'
          },
          role: '它是项目的第一印象，也是面试官最常看的部分。',
          backend: [
            '写清端口、默认密码、必须改的环境变量。',
            '附健康检查、e2e、cluster-check 命令。',
            '已知限制单独一节，不要藏。'
          ],
          frontend: '写清 `npm install && npm run dev`，以及代理到 8081。',
          verify: ['按 README 从零跑一遍', '所有命令可复制'],
          pitfall: 'README 写「支持高并发」但没有压测数据，面试会扣分。'
        },
        {
          title: '架构图与关键时序图',
          goal: '画 3 张图：部署图、发消息时序、客服分配时序。',
          result: '不看代码也能讲清数据怎么流。',
          tech: {
            name: 'C4/时序图',
            why: '图比文字更容易暴露设计问题。',
            intro: '部署图标实例与中间件；时序图标同步/异步分支。'
          },
          role: '它是面试白板题的基础。',
          backend: [
            '标出同步链路（HTTP 落库）和异步链路（Kafka 推送）。',
            '标出 Redis 的 5 类 key。',
            '标出可能失败和补偿的位置。'
          ],
          frontend: '图上把浏览器画成客户端即可，不需要展开组件。',
          verify: ['能对着图讲 3 分钟', '图与代码一致'],
          pitfall: '图画得比代码复杂，一问就穿帮。'
        },
        {
          title: '3 分钟演示脚本',
          goal: '准备一条「登录 → 发消息 → 客服接入 → 工单 → 看板」的演示路线。',
          result: '演示时不用现场想下一步，不会卡在造数据。',
          tech: {
            name: '演示脚本 + 预置数据',
            why: '现场造数据最容易翻车；提前准备好账号和会话。',
            intro: '两个浏览器：一个用户、一个坐席；按固定顺序操作。'
          },
          role: '它是你给面试官/老师的第一印象。',
          backend: [
            '演示前重置演示数据，确保坐席在线。',
            '准备一个已排队会话，直接展示接入。',
            '准备一张超时工单，展示 SLA 升级。'
          ],
          frontend: '提前打开两个浏览器窗口，避免现场登录浪费时间。',
          verify: ['完整走一遍不超过 5 分钟', '每一步都有可见结果'],
          pitfall: '演示时开 DevTools 报错会减分；提前清 Console。'
        }
      ]
    },
    {
      day: 27,
      title: '全量回归：19 条用例与浏览器巡检',
      hours: '约 3 小时',
      goal: '把项目当成别人的项目来测，找出至少 3 个真实问题。',
      deliver: ['回归报告', '缺陷修复', '复测通过'],
      sections: [
        {
          title: '逐条理解 19 条 e2e 用例',
          goal: '每条用例对应一条业务规则，能说出「它防的是什么」。',
          result: '测试全绿，且能解释每条断言的意义。',
          tech: {
            name: '行为测试',
            why: '测试不是走过场；每条用例都是一个需求。',
            intro: '注册/登录、幂等、越权、客服、工单、安全、上传、已读。'
          },
          role: '它是你改代码时的安全网。',
          backend: [
            '先跑全绿，再故意改坏一处看是否变红。',
            '记录每条用例的前置条件。',
            '新增功能要补用例，而不是只改代码。'
          ],
          frontend: '前端联调前先跑 e2e，确认后端契约稳定。',
          verify: ['`node --test tests/e2e.test.mjs` 19/19', '改坏一处能被测出来'],
          pitfall: '用例之间共享数据会互相污染；尽量用随机用户名。'
        },
        {
          title: '浏览器巡检：登录、工作台、工单、管理',
          goal: '用真实浏览器走一遍主流程，检查 Console 和 Network。',
          result: '无红色请求、无未捕获异常、关键页面数据正确。',
          tech: {
            name: 'Chrome DevTools + 自动化脚本',
            why: '接口测试测不出渲染和 WS 问题。',
            intro: 'ui-sweep 用 CDP 打开页面、点击、截图、收集 Console。'
          },
          role: '它是「能演示」的最后一道检查。',
          backend: [
            '重点看 401/403/500、WS 断连、消息重复。',
            '工作台开关后确认 Redis 状态变化。',
            '工单操作后确认数据库状态。'
          ],
          frontend: '你只需要会看 Console/Network；不需要改页面。',
          verify: ['ui-sweep 15/15', 'Console 0 异常'],
          pitfall: '只截首页不算巡检；要进每个页面并操作。'
        },
        {
          title: '缺陷修复流程：定位到层',
          goal: '拿到一个 bug，能判断是 SQL、Redis、MQ、WS 还是前端。',
          result: '形成自己的排查顺序，不靠猜。',
          tech: {
            name: '分层排查法',
            why: '大多数「消息收不到」不是 WS 的问题，而是消费组/在线状态/成员权限。',
            intro: '先看接口返回 → 再看数据库 → 再看 Redis → 再看 Kafka → 最后看 WS。'
          },
          role: '它是你这 4 周真正要学会的能力。',
          backend: [
            '先复现，记录 traceId。',
            '按链路逐层排除，不要一上来改代码。',
            '修复后补一条回归用例。'
          ],
          frontend: '前端问题看 Console/Network；后端问题看日志和中间件。',
          verify: ['至少修复 3 个问题并写清原因', '修复后回归通过'],
          pitfall: '改完不补测试，下次还会坏。'
        }
      ]
    },
    {
      day: 28,
      title: '复盘与面试：把项目变成你的能力',
      hours: '约 3 小时',
      goal: '能 10 分钟讲清项目，回答 15 个高频追问。',
      deliver: ['项目讲稿', '问答卡', '简历条目'],
      sections: [
        {
          title: '10 分钟项目讲稿',
          goal: '按「背景 → 难点 → 方案 → 结果 → 反思」讲一遍。',
          result: '不看稿能讲完，重点突出「消息不丢不重 + 多实例」。',
          tech: {
            name: 'STAR 结构',
            why: '面试官不关心你写了多少 CRUD，关心你解决了什么问题。',
            intro: 'S 背景、T 任务、A 行动、R 结果；每个技术点都落到取舍。'
          },
          role: '它是你 4 周成果的出口。',
          backend: [
            '背景：IM + 客服工单，单机到双实例。',
            '难点：消息顺序/幂等/跨实例/坐席并发。',
            '结果：19 条 e2e、双实例 300ms、SLA 自动升级。'
          ],
          frontend: '一句话带过「前端由队友/现成页面提供，我负责接口契约与联调」。',
          verify: ['录音听一遍不超过 12 分钟', '每个技术点能追问 2 层'],
          pitfall: '背项目介绍没用；要能现场画图。'
        },
        {
          title: '15 个高频追问与答案',
          goal: '准备消息、Redis、Kafka、并发、权限五类问题。',
          result: '每个问题 3 句话内答完，并能指到代码。',
          tech: {
            name: '问答卡',
            why: '面试是交流，不是背书；要能接住追问。',
            intro: '为什么双 token、为什么 seq、为什么独立消费组、CAS 怎么防超卖、下线怎么不丢会话。'
          },
          role: '它决定你是「做过」还是「想过」。',
          backend: [
            '每个答案包含：问题、方案、代价/边界。',
            '准备一个「我踩过的坑」故事（35 秒 WS 自断、群聊唯一键）。',
            '不会的坦白，别编。'
          ],
          frontend: '前端问题只需回答「如何联调、如何定位」。',
          verify: ['随机抽 5 题能答', '答案与代码一致'],
          pitfall: '把「用了 Kafka」当亮点，却说不清为什么不用 Redis Pub/Sub。'
        },
        {
          title: '简历写法与下一步',
          goal: '把项目写成 3 条可验证的简历 bullet。',
          result: '每条都有技术名词、动作、量化结果。',
          tech: {
            name: '结果导向表达',
            why: '「负责后端开发」没有信息量；「用 outbox 解决消息丢失」才有。',
            intro: '动词 + 技术 + 难点 + 结果。'
          },
          role: '它是这 4 周的最终交付物。',
          backend: [
            '示例：基于 Redis ZSet + CAS 实现客服排队分配，双实例下无重复接入。',
            '示例：Outbox + Kafka 独立消费组实现跨实例推送，断线 sync 补偿。',
            '示例：JWT 双 token + 401 单飞刷新，会话续期无感。'
          ],
          frontend: '不写「精通 Vue」；写「能按契约联调、定位前后端问题」。',
          verify: ['3 条 bullet 都能被追问', '数字真实可复现'],
          pitfall: '写「高并发」但没有压测数据，容易被问穿。'
        }
      ]
    }
  ]
});