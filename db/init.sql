-- ============================================================
-- IM + 客服工单中台  im_hub 建表脚本
-- MySQL 8+ / utf8mb4
-- 用法: mysql -uroot -p < db/init.sql
-- ============================================================
CREATE DATABASE IF NOT EXISTS `im_hub` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE `im_hub`;

-- ============ 用户 ============
-- 用户表：账号、密码散列、角色、技能组、坐席最大并发。
-- 角色：USER 普通用户 / AGENT 坐席 / SUPERVISOR 主管 / ADMIN 管理员。
-- status=1 正常、0 禁用；deleted 走 MyBatis-Plus 逻辑删除。
CREATE TABLE IF NOT EXISTS `im_user` (
  `id`           BIGINT       NOT NULL AUTO_INCREMENT,
  `username`     VARCHAR(64)  NOT NULL COMMENT '登录名',
  `password`     VARCHAR(100) NOT NULL COMMENT 'BCrypt',
  `nickname`     VARCHAR(64)  NOT NULL DEFAULT '',
  `avatar`       VARCHAR(255) NOT NULL DEFAULT '',
  `role`         VARCHAR(16)  NOT NULL DEFAULT 'USER' COMMENT 'USER/AGENT/SUPERVISOR/ADMIN',
  `skill_group`  VARCHAR(64)  NOT NULL DEFAULT 'default' COMMENT '坐席技能组',
  `max_sessions` TINYINT      NOT NULL DEFAULT 5 COMMENT '坐席最大并发会话',
  `status`       TINYINT      NOT NULL DEFAULT 1 COMMENT '1正常 0禁用',
  `created_at`   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `deleted`      TINYINT      NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_username` (`username`),
  KEY `idx_role` (`role`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户';

-- ============ 会话 ============
-- 会话表：单聊(type=1)、群聊(type=2)、客服会话(type=3)。
-- 单聊用 biz_key=min:max 保证唯一；群聊用 group:uuid；客服会话用 cs:userId:uuid。
-- last_msg_id/last_msg_at 用于会话列表排序与预览。
CREATE TABLE IF NOT EXISTS `im_conversation` (
  `id`          BIGINT      NOT NULL AUTO_INCREMENT,
  `type`        TINYINT     NOT NULL COMMENT '1单聊 2群聊 3客服会话',
  `biz_key`     VARCHAR(64) NOT NULL DEFAULT '' COMMENT '单聊 min:max；群聊 group:uuid；客服 cs:userId:uuid',
  `title`       VARCHAR(128) NOT NULL DEFAULT '',
  `owner_id`    BIGINT      NOT NULL DEFAULT 0 COMMENT '群主/会话归属',
  `status`      TINYINT     NOT NULL DEFAULT 1 COMMENT '1活跃；客服会话状态以 cs_session.status 为准',
  `last_msg_id` BIGINT      NOT NULL DEFAULT 0,
  `last_msg_at` DATETIME(3) NULL,
  `created_at`  DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`  DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_biz_key` (`biz_key`),
  KEY `idx_last_msg` (`last_msg_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='会话';

-- ============ 会话成员 ============
-- 会话成员表：谁在会话里、角色、已读到的 seq、置顶/免打扰。
-- member_role：0 普通成员 / 1 群管理 / 2 群主 / 3 坐席 / 4 客户。
-- left_at 非空表示已退出，重新入群时显式置回 NULL。
CREATE TABLE IF NOT EXISTS `im_conversation_member` (
  `id`              BIGINT   NOT NULL AUTO_INCREMENT,
  `conversation_id` BIGINT   NOT NULL,
  `user_id`         BIGINT   NOT NULL,
  `member_role`     TINYINT  NOT NULL DEFAULT 0 COMMENT '0成员 1管理 2群主 3坐席 4客户',
  `read_seq`        BIGINT   NOT NULL DEFAULT 0 COMMENT '已读到的最大 seq',
  `pinned`          TINYINT  NOT NULL DEFAULT 0,
  `muted`           TINYINT  NOT NULL DEFAULT 0,
  `joined_at`       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `left_at`         DATETIME NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_conv_user` (`conversation_id`,`user_id`),
  KEY `idx_user` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='会话成员';

-- ============ 消息 ============
-- 消息表：会话内 seq 单调递增，配合 Redis INCR 分配。
-- uk_client_msg 保证同一发送者 + clientMsgId 只落一条，实现发送幂等。
-- status：1 正常 / 2 已撤回 / 3 被拦截；extra 存附件 URL、宽高等 JSON。
CREATE TABLE IF NOT EXISTS `im_message` (
  `id`              BIGINT       NOT NULL AUTO_INCREMENT,
  `conversation_id` BIGINT       NOT NULL,
  `seq`             BIGINT       NOT NULL COMMENT '会话内单调递增',
  `sender_id`       BIGINT       NOT NULL,
  `client_msg_id`   VARCHAR(64)  NOT NULL COMMENT '客户端幂等 id',
  `type`            TINYINT      NOT NULL DEFAULT 1 COMMENT '1文本 2图片 3文件 4系统 5卡片',
  `content`         TEXT         NULL,
  `extra`           JSON         NULL COMMENT '宽高/文件名/卡片数据',
  `status`          TINYINT      NOT NULL DEFAULT 1 COMMENT '1正常 2已撤回 3被拦截',
  `created_at`      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_conv_seq` (`conversation_id`,`seq`),
  UNIQUE KEY `uk_client_msg` (`sender_id`,`client_msg_id`),
  KEY `idx_conv_id` (`conversation_id`,`id`),
  KEY `idx_created` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='消息';

-- ============ 客服会话 ============
-- 客服会话表：排队、接入、转接、结束、评价。
-- status：1 排队中 / 2 进行中 / 3 已结束；agent_id 为空表示还没人接。
-- queued_at 参与排队 ZSet 与等待时长统计，first_response_at 用于首响指标。
CREATE TABLE IF NOT EXISTS `cs_session` (
  `id`                BIGINT      NOT NULL AUTO_INCREMENT,
  `conversation_id`   BIGINT      NOT NULL,
  `user_id`           BIGINT      NOT NULL COMMENT '客户',
  `agent_id`          BIGINT      NULL COMMENT '接入坐席，NULL=排队中',
  `skill_group`       VARCHAR(64) NOT NULL DEFAULT 'default',
  `status`            TINYINT     NOT NULL DEFAULT 1 COMMENT '1排队中 2进行中 3已结束 4已转接',
  `priority`          TINYINT     NOT NULL DEFAULT 0,
  `source`            VARCHAR(32) NOT NULL DEFAULT 'web',
  `queued_at`         DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `accepted_at`       DATETIME    NULL,
  `ended_at`          DATETIME    NULL,
  `close_reason`      VARCHAR(255) NOT NULL DEFAULT '',
  `summary`           VARCHAR(500) NOT NULL DEFAULT '',
  `tags`              VARCHAR(255) NOT NULL DEFAULT '',
  `satisfaction`      TINYINT     NULL,
  `first_response_at` DATETIME    NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_conversation` (`conversation_id`),
  KEY `idx_agent_status` (`agent_id`,`status`),
  KEY `idx_status_queue` (`status`,`queued_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='客服会话';

-- ============ 工单 ============
-- 工单表：状态机 + SLA 时限。
-- status：OPEN/PROCESSING/PENDING_USER/RESOLVED/CLOSED/REOPENED。
-- priority 1..4 对应 4h/8h/24h/72h；sla_breached=1 表示已升级/超时。
CREATE TABLE IF NOT EXISTS `ticket` (
  `id`                BIGINT       NOT NULL AUTO_INCREMENT,
  `ticket_no`         VARCHAR(32)  NOT NULL COMMENT 'TK202611200001',
  `title`             VARCHAR(200) NOT NULL,
  `description`       TEXT         NULL,
  `category`          VARCHAR(64)  NOT NULL DEFAULT 'other',
  `priority`          TINYINT      NOT NULL DEFAULT 2,
  `status`            VARCHAR(24)  NOT NULL DEFAULT 'OPEN',
  `creator_id`        BIGINT       NOT NULL,
  `assignee_id`       BIGINT       NULL,
  `conversation_id`   BIGINT       NULL,
  `version`           INT          NOT NULL DEFAULT 0,
  `first_response_at` DATETIME     NULL,
  `respond_due_at`    DATETIME     NULL,
  `resolve_due_at`    DATETIME     NULL,
  `resolved_at`       DATETIME     NULL,
  `closed_at`         DATETIME     NULL,
  `sla_breached`      TINYINT      NOT NULL DEFAULT 0,
  `created_at`        DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`        DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `deleted`           TINYINT      NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_ticket_no` (`ticket_no`),
  KEY `idx_status_assignee` (`status`,`assignee_id`),
  KEY `idx_creator` (`creator_id`),
  KEY `idx_created` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='工单';

-- ============ 工单流转日志 ============
-- 工单流转日志：创建、分配、响应、解决、关闭、重开、备注、SLA 升级。
-- 审计与详情页时间线都读这张表。
CREATE TABLE IF NOT EXISTS `ticket_log` (
  `id`          BIGINT      NOT NULL AUTO_INCREMENT,
  `ticket_id`   BIGINT      NOT NULL,
  `action`      VARCHAR(32) NOT NULL,
  `from_status` VARCHAR(24) NOT NULL DEFAULT '',
  `to_status`   VARCHAR(24) NOT NULL DEFAULT '',
  `operator_id` BIGINT      NOT NULL DEFAULT 0,
  `remark`      VARCHAR(500) NOT NULL DEFAULT '',
  `created_at`  DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_ticket` (`ticket_id`,`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='工单流转日志';

-- ============ 附件 ============
-- 工单附件表（预留）：当前附件主要走消息 extra + upload_file。
CREATE TABLE IF NOT EXISTS `ticket_attachment` (
  `id`         BIGINT       NOT NULL AUTO_INCREMENT,
  `ticket_id`  BIGINT       NOT NULL,
  `name`       VARCHAR(255) NOT NULL,
  `url`        VARCHAR(500) NOT NULL,
  `size`       BIGINT       NOT NULL DEFAULT 0,
  `mime`       VARCHAR(128) NOT NULL DEFAULT '',
  `created_at` DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_ticket` (`ticket_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='工单附件';

-- ============ 敏感词 ============
-- 敏感词表：action 1 拦截 / 2 替换 *** / 3 仅标记。
-- 启动时加载为 DFA 前缀树，管理端变更后 reload。
CREATE TABLE IF NOT EXISTS `sensitive_word` (
  `id`         BIGINT      NOT NULL AUTO_INCREMENT,
  `word`       VARCHAR(64) NOT NULL,
  `category`   VARCHAR(32) NOT NULL DEFAULT 'default',
  `action`     TINYINT     NOT NULL DEFAULT 1 COMMENT '1拦截 2替换 3标记',
  `enabled`    TINYINT     NOT NULL DEFAULT 1,
  `created_at` DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_word` (`word`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='敏感词';

-- ============ 快捷回复 ============
-- 坐席快捷回复：owner_id=0 为全局，>0 为个人。
CREATE TABLE IF NOT EXISTS `quick_reply` (
  `id`         BIGINT       NOT NULL AUTO_INCREMENT,
  `owner_id`   BIGINT       NOT NULL DEFAULT 0,
  `group_name` VARCHAR(64)  NOT NULL DEFAULT '默认',
  `content`    VARCHAR(1000) NOT NULL,
  `sort`       INT          NOT NULL DEFAULT 0,
  `created_at` DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_owner` (`owner_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='快捷回复';

-- ============ 站内通知 ============
-- 站内通知：工单分配、SLA 超时、客服接入等，read_flag 标记已读。
CREATE TABLE IF NOT EXISTS `notification` (
  `id`         BIGINT       NOT NULL AUTO_INCREMENT,
  `user_id`    BIGINT       NOT NULL,
  `type`       VARCHAR(32)  NOT NULL,
  `title`      VARCHAR(200) NOT NULL,
  `content`    VARCHAR(1000) NOT NULL DEFAULT '',
  `biz_id`     BIGINT       NOT NULL DEFAULT 0,
  `read_flag`  TINYINT      NOT NULL DEFAULT 0,
  `created_at` DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_user_read` (`user_id`,`read_flag`,`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='站内通知';

-- ============ 本地消息表 ============
-- 本地消息表：业务事务内落库，提交后投 Kafka，失败由定时任务重投。
-- status：0 待发 / 1 已发 / 2 失败；event_id 唯一用于幂等。
CREATE TABLE IF NOT EXISTS `outbox_message` (
  `id`            BIGINT      NOT NULL AUTO_INCREMENT,
  `event_id`      VARCHAR(64) NOT NULL,
  `topic`         VARCHAR(64) NOT NULL,
  `msg_key`       VARCHAR(64) NOT NULL DEFAULT '',
  `payload`       JSON        NOT NULL,
  `status`        TINYINT     NOT NULL DEFAULT 0 COMMENT '0待发 1已发 2失败',
  `retry_count`   INT         NOT NULL DEFAULT 0,
  `next_retry_at` DATETIME    NULL,
  `created_at`    DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_event` (`event_id`),
  KEY `idx_status_retry` (`status`,`next_retry_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='发件箱';

-- ============ 消费幂等 ============
-- 消费幂等表：event_id + consumer 唯一，保证同一事件只处理一次。
CREATE TABLE IF NOT EXISTS `consume_record` (
  `id`         BIGINT      NOT NULL AUTO_INCREMENT,
  `event_id`   VARCHAR(64) NOT NULL,
  `consumer`   VARCHAR(64) NOT NULL,
  `created_at` DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_event_consumer` (`event_id`,`consumer`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='消费幂等记录';

-- ============ 上传文件 ============
-- 上传文件记录：name/path/url/size/mime，便于审计与后续迁移对象存储。
CREATE TABLE IF NOT EXISTS `upload_file` (
  `id`         BIGINT       NOT NULL AUTO_INCREMENT,
  `user_id`    BIGINT       NOT NULL,
  `name`       VARCHAR(255) NOT NULL,
  `path`       VARCHAR(500) NOT NULL,
  `url`        VARCHAR(500) NOT NULL,
  `size`       BIGINT       NOT NULL DEFAULT 0,
  `mime`       VARCHAR(128) NOT NULL DEFAULT '',
  `created_at` DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_user` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='上传文件';