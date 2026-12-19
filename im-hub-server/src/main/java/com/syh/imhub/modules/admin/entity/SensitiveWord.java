package com.syh.imhub.modules.admin.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Getter;
import lombok.Setter;

import java.time.LocalDateTime;

// 依赖导入：MyBatis-Plus 主键策略与表名注解
// 依赖导入：创建时间类型

// 敏感词实体，对应 sensitive_word 表。
// 用途：管理端维护词库，SensitiveWordService 启动/变更时把它构建进 DFA 前缀树。
// 注意：action 决定命中后的处置——1 拦截整条消息、2 命中区间替换为星号、3 仅标记命中；enabled=0 的词不参与匹配。
@TableName("sensitive_word")
@Getter
@Setter
public class SensitiveWord {

    // 主键 ID：数据库自增（IdType.AUTO），插入后由 MyBatis-Plus 回填
    @TableId(type = IdType.AUTO)
    private Long id;
    // 敏感词词面：DFA 的字符路径，逐字符精确匹配（区分大小写，含空格也按原样匹配）
    private String word;
    // 分类：仅用于后台筛选与统计（违法／违规／营销／隐私），不参与匹配逻辑
    private String category;
    // 处置动作：1 拦截／2 替换为星号／3 仅标记；为 null 时过滤逻辑按 1 处理
    private Integer action;
    // 是否启用：1 启用、0 停用；只有启用的词会被 reload() 加载进 DFA
    private Integer enabled;
    // 创建时间：管理端新增时写入，列表按主键倒序展示
    private LocalDateTime createdAt;
}