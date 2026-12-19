/**
 * TypeScript / Vite 环境声明文件：补充 Vite 客户端类型和 .vue 单文件组件的模块声明。
 * 被谁使用：tsconfig 会隐式纳入该声明，仅参与类型检查，不产生任何运行时代码。
 * 关键边界：这里把 SFC 默认导出声明为宽松的 DefineComponent，只解决类型识别问题，
 * 不约束各组件的 props/emits；具体类型仍由各组件内部的 defineProps/defineEmits 提供。
 */

// 引入 Vite 客户端类型（import.meta.env、静态资源导入等）。
/// <reference types="vite/client" />

// 为所有 .vue 文件提供模块声明，让 TypeScript 能识别 SFC 默认导入。
declare module '*.vue' {
  // 仅引入 DefineComponent 类型，编译后会被擦除。
  import type { DefineComponent } from 'vue';
  // 将 SFC 的默认导出描述为宽松组件类型，不在此处约束具体 props。
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, unknown>;
  // 导出该组件类型，供所有 import ... from '*.vue' 使用。
  export default component;
}