<!--
Tickets.vue —— 工单列表与详情：按状态/关键字筛选、分页、创建工单、查看 SLA 与流转记录，
坐席还可执行分配、首次响应、解决、关闭、重开和追加备注。
被谁使用：路由 /tickets，登录用户均可访问；操作按钮仅对坐席角色展示。
关键边界：每页固定 10 条；列表加载不捕获异常，错误由请求层统一提示；分配给自己时使用
store.user.id；备注为空时 comment 直接返回；每次操作后重新拉详情和当前页列表。
-->

<script setup lang="ts">
// 引入组合式 API：computed 判断坐席身份，onMounted 首次加载，ref 保存列表与弹层状态。
import { computed, onMounted, ref } from 'vue';
// 引入消息提示，用于创建成功和操作成功反馈。
import { ElMessage } from 'element-plus';
// 引入工单 API，列表、详情、创建和状态操作都走这里。
import { ticketApi } from '../api';
// 引入工单实体类型。
import type { Ticket } from '../api/types';
// 引入用户 store，取当前坐席 ID 并判断角色。
import { useUserStore } from '../stores/user';

// 当前用户 store，用于角色判断和“分配给我”。
const store = useUserStore();
// 当前页工单列表。
const list = ref<Ticket[]>([]);
// 符合条件的工单总数，分页组件使用。
const total = ref(0);
// 当前页码，从 1 开始。
const page = ref(1);
// 状态筛选值；空串表示全部状态。
const status = ref('');
// 标题/工单号搜索关键字。
const keyword = ref('');
// 列表加载中标记，驱动表格 loading 遮罩。
const loading = ref(false);
// 详情抽屉是否可见。
const detailVisible = ref(false);
// 当前打开的工单详情；操作后会被重新拉取。
const current = ref<Ticket | null>(null);
// 新建工单弹窗是否可见。
const createVisible = ref(false);
// 新建工单表单；分类默认 bug，优先级默认 P2。
const form = ref({ title: '', description: '', category: 'bug', priority: 2 });
// 详情页备注输入；用于首次响应/解决/关闭/重开和追加备注。
const remark = ref('');

// 状态下拉选项，与后端工单状态枚举保持一致。
const statuses = [
  // 空值表示不按状态过滤。
  { value: '', label: '全部状态' },
  // 新工单，尚未有处理人响应。
  { value: 'OPEN', label: '待处理' },
  // 已有处理人正在处理。
  { value: 'PROCESSING', label: '处理中' },
  // 等待用户补充信息。
  { value: 'PENDING_USER', label: '待用户回复' },
  // 已给出解决方案。
  { value: 'RESOLVED', label: '已解决' },
  // 已关闭，不能继续流转。
  { value: 'CLOSED', label: '已关闭' },
  // 关闭/解决后重新打开。
  { value: 'REOPENED', label: '已重开' },
];

// 状态展示元数据：把后端状态码映射为中文文案和 el-tag 颜色。
const statusMeta: Record<string, { text: string; type: string }> = {
  // OPEN 用 warning 色提示待处理。
  OPEN: { text: '待处理', type: 'warning' },
  // PROCESSING 用主色表示正在处理。
  PROCESSING: { text: '处理中', type: 'primary' },
  // PENDING_USER 用 info 色提示等待用户。
  PENDING_USER: { text: '待用户回复', type: 'info' },
  // RESOLVED 用 success 色表示已解决。
  RESOLVED: { text: '已解决', type: 'success' },
  // CLOSED 用 info 色表示已关闭。
  CLOSED: { text: '已关闭', type: 'info' },
  // REOPENED 用 danger 色提示重新打开。
  REOPENED: { text: '已重开', type: 'danger' },
};

// 当前用户是否具备坐席权限；决定详情页是否展示流转操作按钮。
const isAgent = computed(() => store.isAgent);

// 加载工单列表：带上当前筛选、页码和固定页大小。
async function load() {
  // 进入加载态，表格显示遮罩。
  loading.value = true;
  // 请求结束后无论成功失败都要关闭 loading。
  try {
    // 调用列表接口；空字符串转 undefined，避免把空筛选传给后端。
    const result = await ticketApi.list({ status: status.value || undefined, keyword: keyword.value || undefined, page: page.value, size: 10 });
    // 写入当前页数据。
    list.value = result.records;
    // 写入总数，分页组件据此计算页数。
    total.value = result.total;
  // finally 保证异常时也复位 loading。
  } finally {
    // 关闭加载态。
    loading.value = false;
  }
}

// 打开工单详情：按 ID 拉取完整数据（含流转日志）后再展示抽屉。
async function openDetail(ticket: Ticket) {
  // 用列表行 ID 请求详情，保证拿到最新状态和 logs。
  current.value = await ticketApi.detail(ticket.id);
  // 数据就绪后打开抽屉。
  detailVisible.value = true;
}

// 创建工单：提交表单、关闭弹窗、重置表单并刷新列表。
async function create() {
  // 直接把表单对象提交给后端。
  await ticketApi.create(form.value);
  // 成功后关闭弹窗。
  createVisible.value = false;
  // 重置为默认值，避免下次打开残留上次内容。
  form.value = { title: '', description: '', category: 'bug', priority: 2 };
  // 提示创建成功。
  ElMessage.success('工单已创建');
  // 重新加载当前页，让新工单出现在列表中。
  await load();
}

// 执行工单流转动作；kind 决定调用哪个接口。
async function action(kind: 'assign' | 'response' | 'resolve' | 'close' | 'reopen' | 'comment') {
  // 没有打开的详情时不允许操作。
  if (!current.value) return;
  // 分配动作：把工单分配给当前登录用户。
  if (kind === 'assign') {
    // 使用 store 中的用户 ID 作为处理人。
    await ticketApi.assign(current.value.id, store.user!.id);
  // 备注动作：只提交备注，不改变状态。
  } else if (kind === 'comment') {
    // 备注为空时不提交。
    if (!remark.value.trim()) return;
    // 调用追加备注接口。
    await ticketApi.comment(current.value.id, remark.value);
    // 提交成功后清空备注输入。
    remark.value = '';
  // 其余动作（首次响应/解决/关闭/重开）共用动态方法调用。
  } else {
    // 通过 kind 取同名 API 方法，并把备注作为可选参数。
    await (ticketApi as any)[kind](current.value.id, remark.value || undefined);
  }
  // 操作后重新拉取详情，刷新状态、SLA 和日志。
  current.value = await ticketApi.detail(current.value.id);
  // 同时刷新列表，保持行内状态一致。
  await load();
  // 提示操作成功。
  ElMessage.success('操作成功');
}

// 优先级数字转 P1–P4 文案，越界时兜底 P2。
function priorityLabel(priority: number) {
  // 数组下标从 0 开始，所以 priority - 1；非法值回退 P2。
  return ['P1', 'P2', 'P3', 'P4'][priority - 1] || 'P2';
}

// 首次挂载立即加载第一页。
onMounted(load);
</script>

<template>
  <!-- 工单页整体容器。 -->
  <div class="page">
    <!-- 页面标题。 -->
    <h2 class="page-title">工单</h2>
    <!-- SLA 说明：首次响应/解决时限与超时升级。 -->
    <p class="page-sub">SLA 首次响应与解决时限，超时自动升级并通知主管</p>

    <!-- 筛选工具栏：状态、关键字、查询和新建。 -->
    <div class="toolbar">
      <!-- 状态下拉：切换后立即重新加载。 -->
      <el-select v-model="status" style="width: 160px" @change="load">
        <!-- 状态选项来自本地枚举，空值表示全部。 -->
        <el-option v-for="item in statuses" :key="item.value" :label="item.label" :value="item.value" />
      </el-select>
      <!-- 关键字搜索：回车触发查询，支持清空。 -->
      <el-input v-model="keyword" placeholder="搜索标题 / 工单号" style="width: 240px" clearable @keyup.enter="load" />
      <!-- 查询按钮。 -->
      <el-button type="primary" @click="load">查询</el-button>
      <!-- 打开新建工单弹窗。 -->
      <el-button @click="createVisible = true">新建工单</el-button>
    </div>

    <!-- 工单表格：加载遮罩、行点击打开详情。 -->
    <el-table :data="list" v-loading="loading" style="background: transparent" @row-click="openDetail">
      <!-- 工单号列。 -->
      <el-table-column label="工单号" width="170">
        <template #default="{ row }">
          <span class="ticket-title">{{ row.ticketNo }}</span>
        </template>
      </el-table-column>
      <!-- 标题列。 -->
      <el-table-column prop="title" label="标题" min-width="220" />
      <!-- 优先级列。 -->
      <el-table-column label="优先级" width="90">
        <template #default="{ row }">
          <!-- P1/P2 用 danger 色强调。 -->
          <span class="tag" :class="row.priority <= 2 ? 'danger' : ''">{{ priorityLabel(row.priority) }}</span>
        </template>
      </el-table-column>
      <!-- 状态列。 -->
      <el-table-column label="状态" width="110">
        <template #default="{ row }">
          <!-- 状态标签：按 statusMeta 映射文案和颜色。 -->
          <el-tag :type="(statusMeta[row.status]?.type as any) || 'info'" effect="light">
            {{ statusMeta[row.status]?.text || row.status }}
          </el-tag>
        </template>
      </el-table-column>
      <!-- 处理人列。 -->
      <el-table-column prop="assigneeName" label="处理人" width="110" />
      <!-- SLA 列：根据 slaBreached 展示超时/正常。 -->
      <el-table-column label="SLA" width="90">
        <template #default="{ row }">
          <!-- SLA 已超时。 -->
          <span v-if="row.slaBreached" class="tag danger">超时</span>
          <!-- SLA 正常。 -->
          <span v-else class="tag success">正常</span>
        </template>
      </el-table-column>
      <!-- 创建时间列。 -->
      <el-table-column prop="createdAt" label="创建时间" width="170" />
    </el-table>

    <!-- 分页容器，右对齐。 -->
    <div style="display: flex; justify-content: flex-end; margin-top: 14px">
      <!-- 分页组件：当前页变化时重新加载。 -->
      <el-pagination
        v-model:current-page="page"
        :page-size="10"
        :total="total"
        layout="total, prev, pager, next"
        @current-change="load"
      />
    </div>

    <!-- 工单详情抽屉，标题优先显示工单号。 -->
    <el-drawer v-model="detailVisible" size="520px" :title="current?.ticketNo || '工单详情'">
      <!-- 只有详情数据就绪时才渲染内容。 -->
      <template v-if="current">
        <!-- 工单标题。 -->
        <h3 style="margin: 0 0 6px">{{ current.title }}</h3>
        <!-- 状态、优先级和 SLA 概览。 -->
        <div style="margin-bottom: 14px">
          <!-- 状态标签。 -->
          <el-tag :type="(statusMeta[current.status]?.type as any) || 'info'" effect="light">
            {{ statusMeta[current.status]?.text || current.status }}
          </el-tag>
          <!-- 优先级标签。 -->
          <span class="tag" style="margin-left: 8px">{{ priorityLabel(current.priority) }}</span>
          <!-- SLA 超时标记。 -->
          <span v-if="current.slaBreached" class="tag danger" style="margin-left: 8px">SLA 超时</span>
        </div>

        <!-- 关键字段明细：创建人、处理人、SLA 时间和描述。 -->
        <div class="detail-block">
          <!-- 创建人。 -->
          <span class="detail-label">创建人</span><span>{{ current.creatorName }}</span>
          <!-- 处理人；未分配时显示“未分配”。 -->
          <span class="detail-label">处理人</span><span>{{ current.assigneeName || '未分配' }}</span>
          <!-- 首次响应时间。 -->
          <span class="detail-label">首次响应</span><span>{{ current.firstResponseAt || '—' }}</span>
          <!-- 首次响应截止时间。 -->
          <span class="detail-label">响应截止</span><span>{{ current.respondDueAt || '—' }}</span>
          <!-- 解决截止时间。 -->
          <span class="detail-label">解决截止</span><span>{{ current.resolveDueAt || '—' }}</span>
          <!-- 问题描述。 -->
          <span class="detail-label">描述</span><span>{{ current.description || '—' }}</span>
        </div>

        <!-- 坐席操作区：分配、首次响应、解决、关闭、重开。 -->
        <div v-if="isAgent" style="display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 14px">
          <!-- 分配给我：处理人设为当前登录用户。 -->
          <el-button size="small" @click="action('assign')">分配给我</el-button>
          <!-- 记录首次响应，启动 SLA 响应计时。 -->
          <el-button size="small" @click="action('response')">首次响应</el-button>
          <!-- 标记为已解决。 -->
          <el-button size="small" type="success" plain @click="action('resolve')">解决</el-button>
          <!-- 关闭工单。 -->
          <el-button size="small" type="info" plain @click="action('close')">关闭</el-button>
          <!-- 重开已关闭/已解决的工单。 -->
          <el-button size="small" type="warning" plain @click="action('reopen')">重开</el-button>
        </div>

        <!-- 备注输入：供响应/解决/关闭/重开和追加备注使用。 -->
        <el-input v-model="remark" type="textarea" :rows="2" placeholder="追加备注…" style="margin-bottom: 10px" />
        <!-- 只追加备注，不改变工单状态。 -->
        <el-button size="small" @click="action('comment')">提交备注</el-button>

        <!-- 流转记录标题。 -->
        <h4 style="margin: 22px 0 10px">流转记录</h4>
        <!-- 按 logs 顺序展示每一次状态变更。 -->
        <div v-for="log in current.logs || []" :key="log.id" class="timeline-item">
          <!-- 日志头：动作和操作人。 -->
          <div style="font-size: 13px; font-weight: 600">{{ log.action }} · {{ log.operatorName }}</div>
          <!-- 状态迁移和备注。 -->
          <div style="font-size: 12px; color: var(--muted)">{{ log.fromStatus }} → {{ log.toStatus }} · {{ log.remark }}</div>
          <!-- 操作时间。 -->
          <div style="font-size: 11px; color: #a0a8bd">{{ log.createdAt }}</div>
        </div>
      </template>
    </el-drawer>

    <!-- 新建工单弹窗。 -->
    <el-dialog v-model="createVisible" title="新建工单" width="460px">
      <!-- 新建表单。 -->
      <el-form label-position="top">
        <!-- 标题输入项。 -->
        <el-form-item label="标题">
          <!-- 标题输入框。 -->
          <el-input v-model="form.title" placeholder="一句话描述问题" />
        </el-form-item>
        <!-- 描述输入项。 -->
        <el-form-item label="描述">
          <!-- 多行描述输入。 -->
          <el-input v-model="form.description" type="textarea" :rows="3" />
        </el-form-item>
        <!-- 分类选择项。 -->
        <el-form-item label="分类">
          <!-- 分类下拉：bug/request/account/other。 -->
          <el-select v-model="form.category" style="width: 100%">
            <el-option label="Bug" value="bug" />
            <el-option label="使用咨询" value="request" />
            <el-option label="账号权限" value="account" />
            <el-option label="其他" value="other" />
          </el-select>
        </el-form-item>
        <!-- 优先级选择项。 -->
        <el-form-item label="优先级">
          <!-- 优先级下拉，括号内为对应 SLA 时限提示。 -->
          <el-select v-model="form.priority" style="width: 100%">
            <el-option label="P1 紧急（4h）" :value="1" />
            <el-option label="P2 高（8h）" :value="2" />
            <el-option label="P3 中（24h）" :value="3" />
            <el-option label="P4 低（72h）" :value="4" />
          </el-select>
        </el-form-item>
      </el-form>
      <!-- 弹窗底部操作。 -->
      <template #footer>
        <!-- 取消并关闭弹窗。 -->
        <el-button @click="createVisible = false">取消</el-button>
        <!-- 提交创建。 -->
        <el-button type="primary" @click="create">创建</el-button>
      </template>
    </el-dialog>
  </div>
</template>