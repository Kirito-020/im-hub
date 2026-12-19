package com.syh.imhub.modules.agent.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Getter;
import lombok.Setter;

import java.time.LocalDateTime;

// 快捷回复实体，映射 MySQL 表 quick_reply：坐席在客服工作台里一键发送的话术模板
// owner_id = 0 表示全局公共话术（所有坐席可见），> 0 表示某个坐席私有话术
// 查询按 ownerId ∈ {0, 当前登录坐席} 过滤，并按 sort 升序排（CsController.quickReplies）
// 该表没有状态位和软删除列，删除是物理 DELETE（CsController.deleteQuickReply）
// 字段驼峰转下划线由 MyBatis-Plus 自动映射：groupName → group_name、createdAt → created_at
@TableName("quick_reply")
@Getter
@Setter
public class QuickReply {

    // 主键：数据库自增 id（IdType.AUTO），插入后由数据库回填
    @TableId(type = IdType.AUTO)
    private Long id;
    // 归属坐席：0 为公共话术，其余存坐席 userId
    private Long ownerId;
    // 分组名（如「开场白」「退款」），前端按它分标签页；入参为 null 时落库为「默认」
    private String groupName;
    // 话术正文，新增时做 trim 和空校验，长度由数据库列约束
    private String content;
    // 排序值，列表按它升序；新增时固定写 0
    private Integer sort;
    // 创建时间，由 controller 插入前用 LocalDateTime.now() 赋值（表无默认值/自动填充）
    private LocalDateTime createdAt;
}