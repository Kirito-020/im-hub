package com.syh.imhub.modules.notify.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Getter;
import lombok.Setter;

import java.time.LocalDateTime;

// 依赖导入：MyBatis-Plus 主键策略与表名注解
// 依赖导入：创建时间类型

// 站内通知实体，对应 notification 表。
// 用途：业务事件（工单分配、状态变更等）落一条通知，用户通过列表接口或 WS 推送感知。
// 注意：readFlag 0=未读／1=已读，未读数与列表过滤都依赖它；bizId 指向关联业务主键，落库时 null 会被补 0。
@TableName("notification")
@Getter
@Setter
public class Notification {

    // 主键 ID：数据库自增，插入后回填
    @TableId(type = IdType.AUTO)
    private Long id;
    // 接收人用户 ID：所有查询/更新都以它为隔离条件
    private Long userId;
    // 通知类型：业务侧自定义（如 TICKET／CONVERSATION），前端据此决定跳转
    private String type;
    // 标题：列表一级文案
    private String title;
    // 正文：可为空，WS 推送时 null 会转成空串
    private String content;
    // 关联业务主键：指向工单/会话等 ID，无关联时为 0
    private Long bizId;
    // 已读标记：0 未读、1 已读
    private Integer readFlag;
    // 创建时间：落库时由业务代码写入当前时间
    private LocalDateTime createdAt;
}