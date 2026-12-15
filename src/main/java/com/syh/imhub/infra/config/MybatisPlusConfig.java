package com.syh.imhub.infra.config;

import com.baomidou.mybatisplus.annotation.DbType;
import com.baomidou.mybatisplus.core.handlers.MetaObjectHandler;
import com.baomidou.mybatisplus.extension.plugins.MybatisPlusInterceptor;
import com.baomidou.mybatisplus.extension.plugins.inner.OptimisticLockerInnerInterceptor;
import com.baomidou.mybatisplus.extension.plugins.inner.PaginationInnerInterceptor;
import org.apache.ibatis.reflection.MetaObject;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import java.time.LocalDateTime;

/**
 * MyBatis-Plus 配置：注册分页插件、乐观锁插件，以及 createdAt/updatedAt 的自动填充。
 * 链路位置：所有 Mapper 的查询/更新都会经过这两个内部拦截器；实体上标了 @TableField(fill=...) 的字段由 MetaObjectHandler 填值。
 * 关键注意点：分页插件必须显式指定 DbType.MYSQL，否则分页方言不对；乐观锁只对带 @Version 的实体生效（如工单的 version），
 *   更新返回 0 行说明版本冲突，业务层要转成 CONFLICT，不能当成更新成功。
 */
@Configuration
public class MybatisPlusConfig {

    /** 注册 MyBatis-Plus 内部拦截器链：先分页、再乐观锁（顺序不能反，乐观锁要在最终 SQL 生成前生效）。返回拦截器 Bean。 */
    @Bean
    public MybatisPlusInterceptor mybatisPlusInterceptor() {
        // 创建拦截器容器，按顺序挂内部插件
        MybatisPlusInterceptor interceptor = new MybatisPlusInterceptor();
        // 分页插件：显式指定 MySQL 方言，count 语句由插件自动派生
        interceptor.addInnerInterceptor(new PaginationInnerInterceptor(DbType.MYSQL));
        // 乐观锁插件：更新带 @Version 的实体时自动追加 version 条件并自增
        interceptor.addInnerInterceptor(new OptimisticLockerInnerInterceptor());
        // 返回给 MyBatis-Plus 装配
        return interceptor;
    }

    /** 字段自动填充处理器：insert 时补 createdAt/updatedAt，update 时只补 updatedAt。返回匿名实现 Bean。 */
    @Bean
    public MetaObjectHandler metaObjectHandler() {
        // 用匿名实现，避免为两行逻辑单开一个类
        return new MetaObjectHandler() {
            /** insert 前的自动填充：只在字段为 null 且带 @TableField(fill) 时才写入，手动 set 过的值不会被覆盖。参数 metaObject 为待插入实体的元数据。 */
            @Override
            public void insertFill(MetaObject metaObject) {
                // 创建时间：实体没显式赋值时用当前时间
                strictInsertFill(metaObject, "createdAt", LocalDateTime.class, LocalDateTime.now());
                // 更新时间：插入时与创建时间取同一时刻
                strictInsertFill(metaObject, "updatedAt", LocalDateTime.class, LocalDateTime.now());
            }

            /** update 前的自动填充：同样只在字段为 null 时补值。参数 metaObject 为待更新实体的元数据。 */
            @Override
            public void updateFill(MetaObject metaObject) {
                // 更新时刷新 updatedAt，createdAt 保持不动
                strictUpdateFill(metaObject, "updatedAt", LocalDateTime.class, LocalDateTime.now());
            }
        };
    }
}