<!--
Admin.vue —— 管理后台：数据看板、敏感词管理和审计日志三个标签页。
被谁使用：路由 /admin，仅 ADMIN 角色可进入（角色校验在 router 守卫完成，本页不再判断）。
关键边界：看板数据来自 adminApi.dashboard，工单 SLA 统计额外来自 ticketApi.statistics；
敏感词新增/修改/删除后都会刷新当前页；审计日志固定取最近 20 条；分页固定每页 10 条；
日志字段使用后端 snake_case（ticket_no/created_at）；actionMeta 是预留映射，当前模板直接写选项。
-->

<script setup lang="ts">
// 引入组合式 API：onMounted 首次加载三块数据，ref 保存看板、词库、日志和分页状态。
import { onMounted, ref } from 'vue';
// 引入消息提示和确认弹窗，用于添加成功与删除确认。
import { ElMessage, ElMessageBox } from 'element-plus';
// 引入管理 API 和工单统计 API。
import { adminApi, ticketApi } from '../api';

// 管理看板汇总数据；字段由后端返回，前端用可选链兜底。
const dashboard = ref<Record<string, any>>({});
// 当前页敏感词列表。
const words = ref<Array<any>>([]);
// 敏感词总数，分页组件使用。
const wordTotal = ref(0);
// 敏感词当前页码。
const wordPage = ref(1);
// 敏感词搜索关键字。
const keyword = ref('');
// 审计日志列表，固定最近 20 条。
const logs = ref<Array<any>>([]);
// 当前激活的标签页：dashboard / words / logs。
const tab = ref('dashboard');
// 新增敏感词表单；action 默认 2（替换 ***）。
const newWord = ref({ word: '', action: 2, category: 'default' });

// 敏感词处理动作的展示映射（预留，模板目前直接写死选项）。
const actionMeta: Record<number, { text: string; type: string }> = {
  // 1 = 直接拦截消息。
  1: { text: '拦截', type: 'danger' },
  // 2 = 把命中词替换为 ***。
  2: { text: '替换 ***', type: 'warning' },
  // 3 = 仅标记，不改变消息内容。
  3: { text: '仅标记', type: 'info' },
};

// 加载管理看板汇总数据。
async function loadDashboard() {
  // 调用看板接口并整体替换数据对象。
  dashboard.value = await adminApi.dashboard();
}

// 加载当前页敏感词。
async function loadWords() {
  // 带上关键字、页码和固定页大小 10。
  const result = await adminApi.words({ keyword: keyword.value || undefined, page: wordPage.value, size: 10 });
  // 写入当前页词条。
  words.value = result.records;
  // 写入总数。
  wordTotal.value = result.total;
}

// 加载最近 20 条审计日志。
async function loadLogs() {
  // 审计日志接口只接受 limit 参数。
  logs.value = await adminApi.auditLogs(20);
}

// 新增敏感词：校验非空、提交、重置表单并刷新列表。
async function addWord() {
  // 空词条直接忽略。
  if (!newWord.value.word.trim()) return;
  // 提交新增请求；后端会重建 DFA 词库。
  await adminApi.addWord(newWord.value);
  // 清空输入并恢复默认动作。
  newWord.value = { word: '', action: 2, category: 'default' };
  // 重新加载当前页，显示新词条。
  await loadWords();
  // 提示新增成功及词库已重建。
  ElMessage.success('已添加并重建 DFA 词库');
}

// 删除敏感词：先确认，再删除并刷新列表。
async function removeWord(row: any) {
  // 二次确认，避免误删；用户取消会抛异常中断后续逻辑。
  await ElMessageBox.confirm(`删除敏感词「${row.word}」？`, '确认', { type: 'warning' });
  // 调用删除接口。
  await adminApi.deleteWord(row.id);
  // 删除后刷新当前页。
  await loadWords();
}

// 修改敏感词处理动作。
async function switchAction(row: any, action: number) {
  // 只提交 action，词条本身不变。
  await adminApi.updateWord(row.id, { action });
  // 刷新列表，展示后端最新状态。
  await loadWords();
}

// 工单统计（状态分布、SLA 超时率等），与看板数据分开请求。
const stats = ref<Record<string, any>>({});

// 首次挂载并行加载三块数据；这里按顺序 await，任一失败会中断后续加载。
onMounted(async () => {
  // 加载看板汇总。
  await loadDashboard();
  // 加载敏感词第一页。
  await loadWords();
  // 加载审计日志。
  await loadLogs();
  // 加载工单统计，供 SLA 超时率与状态分布使用。
  stats.value = await ticketApi.statistics();
});

// 计算柱状图高度：按当前列表最大值归一化到百分比。
function barHeight(value: number, list: Array<any>) {
  // 取 sessions 或 n 字段的最大值，至少为 1，避免除零。
  const max = Math.max(...list.map((item) => Number(item.sessions || item.n || 0)), 1);
  // 百分比高度，最低 4% 保证小值也可见。
  return `${Math.max(4, (Number(value) / max) * 100)}%`;
}
</script>

<template>
  <!-- 管理后台整体容器。 -->
  <div class="page">
    <!-- 页面标题。 -->
    <h2 class="page-title">管理后台</h2>
    <!-- 页面说明。 -->
    <p class="page-sub">会话量、响应时长、工单 SLA 与敏感词 DFA 管理</p>

    <!-- 三个管理标签页，当前页签由 tab 控制。 -->
    <el-tabs v-model="tab">
      <!-- 数据看板页签。 -->
      <el-tab-pane label="数据看板" name="dashboard">
        <!-- 关键指标卡片网格。 -->
        <div class="stat-grid">
          <!-- 今日会话数卡片。 -->
          <div class="stat-card">
            <div class="stat-label">今日会话</div>
            <div class="stat-value">{{ dashboard.todaySessions ?? 0 }}</div>
            <div class="stat-foot">进行中 {{ dashboard.activeSessions ?? 0 }}</div>
          </div>
          <!-- 今日消息数卡片。 -->
          <div class="stat-card">
            <div class="stat-label">今日消息</div>
            <div class="stat-value">{{ dashboard.todayMessages ?? 0 }}</div>
            <div class="stat-foot">实时经 Kafka 分发</div>
          </div>
          <!-- 今日工单数与 SLA 超时率卡片。 -->
          <div class="stat-card">
            <div class="stat-label">今日工单</div>
            <div class="stat-value">{{ dashboard.todayTickets ?? 0 }}</div>
            <div class="stat-foot">SLA 超时率 {{ ((stats.breachRate || 0) * 100).toFixed(1) }}%</div>
          </div>
          <!-- 当前排队与在线坐席卡片。 -->
          <div class="stat-card">
            <div class="stat-label">当前排队</div>
            <div class="stat-value">{{ dashboard.queueSize ?? 0 }}</div>
            <div class="stat-foot">在线坐席 {{ dashboard.agentsOnline ?? 0 }}</div>
          </div>
          <!-- 平均满意度卡片。 -->
          <div class="stat-card">
            <div class="stat-label">平均满意度</div>
            <div class="stat-value">{{ dashboard.avgSatisfaction ?? '—' }}</div>
            <div class="stat-foot">满分 5 星</div>
          </div>
        </div>

        <!-- 近 7 天会话量柱状图面板。 -->
        <div class="panel" style="padding: 18px; margin-bottom: 16px">
          <!-- 图表标题。 -->
          <div style="font-weight: 600; margin-bottom: 4px">近 7 天会话量</div>
          <!-- 柱状图区域，按 todayTrend 渲染。 -->
          <div class="bars">
            <!-- 每一天一根柱子，高度由 barHeight 计算。 -->
            <div v-for="item in dashboard.todayTrend || []" :key="item.day" class="bar-item">
              <!-- 柱子本体，高度按会话量归一化。 -->
              <div class="bar" :style="{ height: barHeight(item.sessions, dashboard.todayTrend || []) }" />
              <!-- 日期标签。 -->
              <span>{{ item.day }}</span>
              <!-- 当日会话数。 -->
              <span>{{ item.sessions }}</span>
            </div>
            <!-- 无趋势数据时的空状态。 -->
            <div v-if="!dashboard.todayTrend?.length" class="empty-hint">暂无数据</div>
          </div>
        </div>

        <!-- 工单状态分布与团队角色两栏。 -->
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 16px">
          <!-- 工单状态分布面板。 -->
          <div class="panel" style="padding: 18px">
            <!-- 面板标题。 -->
            <div style="font-weight: 600; margin-bottom: 12px">工单状态分布</div>
            <!-- 遍历 stats.byStatus，展示状态名和数量。 -->
            <div v-for="(count, name) in stats.byStatus || {}" :key="name" style="display: flex; justify-content: space-between; padding: 6px 0; border-bottom: 1px dashed var(--line)">
              <span>{{ name }}</span><strong>{{ count }}</strong>
            </div>
          </div>
          <!-- 团队角色分布面板。 -->
          <div class="panel" style="padding: 18px">
            <!-- 面板标题。 -->
            <div style="font-weight: 600; margin-bottom: 12px">团队角色</div>
            <!-- 遍历 dashboard.users，展示角色和人数。 -->
            <div v-for="item in dashboard.users || []" :key="item.role" style="display: flex; justify-content: space-between; padding: 6px 0; border-bottom: 1px dashed var(--line)">
              <span>{{ item.role }}</span><strong>{{ item.n }}</strong>
            </div>
          </div>
        </div>
      </el-tab-pane>

      <!-- 敏感词管理页签。 -->
      <el-tab-pane label="敏感词" name="words">
        <!-- 搜索与新增工具栏。 -->
        <div class="toolbar">
          <!-- 敏感词关键字搜索。 -->
          <el-input v-model="keyword" placeholder="搜索敏感词" style="width: 220px" clearable @keyup.enter="loadWords" />
          <!-- 查询按钮。 -->
          <el-button @click="loadWords">查询</el-button>
          <!-- 弹性占位，把新增控件推到右侧。 -->
          <div style="flex: 1" />
          <!-- 新增敏感词输入。 -->
          <el-input v-model="newWord.word" placeholder="新增敏感词" style="width: 160px" />
          <!-- 新增词的处理动作选择。 -->
          <el-select v-model="newWord.action" style="width: 130px">
            <el-option label="拦截" :value="1" />
            <el-option label="替换 ***" :value="2" />
            <el-option label="仅标记" :value="3" />
          </el-select>
          <!-- 提交新增。 -->
          <el-button type="primary" @click="addWord">添加</el-button>
        </div>

        <!-- 敏感词表格。 -->
        <el-table :data="words">
          <!-- 敏感词列。 -->
          <el-table-column prop="word" label="敏感词" width="180" />
          <!-- 分类列。 -->
          <el-table-column prop="category" label="分类" width="140" />
          <!-- 处理动作列，可在行内直接修改。 -->
          <el-table-column label="处理动作" width="220">
            <template #default="{ row }">
              <!-- 行内动作下拉，变化后立即提交。 -->
              <el-select :model-value="row.action" size="small" @change="(value: number) => switchAction(row, value)">
                <el-option label="拦截" :value="1" />
                <el-option label="替换 ***" :value="2" />
                <el-option label="仅标记" :value="3" />
              </el-select>
            </template>
          </el-table-column>
          <!-- 创建时间列。 -->
          <el-table-column prop="createdAt" label="创建时间" />
          <!-- 删除操作列。 -->
          <el-table-column width="90">
            <template #default="{ row }">
              <!-- 删除按钮，点击先确认。 -->
              <el-button link type="danger" @click="removeWord(row)">删除</el-button>
            </template>
          </el-table-column>
        </el-table>
        <!-- 敏感词分页容器。 -->
        <div style="display: flex; justify-content: flex-end; margin-top: 12px">
          <!-- 分页组件，页码变化重新加载。 -->
          <el-pagination v-model:current-page="wordPage" :page-size="10" :total="wordTotal" layout="total, prev, pager, next" @current-change="loadWords" />
        </div>
      </el-tab-pane>

      <!-- 审计日志页签。 -->
      <el-tab-pane label="审计日志" name="logs">
        <!-- 审计日志表格，固定最近 20 条。 -->
        <el-table :data="logs">
          <!-- 工单号列。 -->
          <el-table-column prop="ticket_no" label="工单号" width="170" />
          <!-- 工单标题列。 -->
          <el-table-column prop="title" label="标题" />
          <!-- 动作列。 -->
          <el-table-column prop="action" label="动作" width="140" />
          <!-- 说明/备注列。 -->
          <el-table-column prop="remark" label="说明" />
          <!-- 操作时间列。 -->
          <el-table-column prop="created_at" label="时间" width="180" />
        </el-table>
      </el-tab-pane>
    </el-tabs>
  </div>
</template>