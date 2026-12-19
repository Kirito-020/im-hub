/**
 * Axios 请求层：统一 baseURL、超时、携带访问令牌、401 单飞刷新与错误提示。
 * 被谁使用：api/index.ts 的所有业务请求；store、视图和 WebSocket 票据请求都经过它。
 * 关键边界：baseURL 固定为 /api、超时 20s；刷新 token 使用原生 fetch 直连，避免再次触发
 * 401 拦截器；每个请求最多重试一次；刷新失败会清空本地 token 并广播 imhub:auth-expired；
 * 业务 code 非 0 由 request() 统一抛错，调用方只需处理 Promise 异常。
 */

// 引入 axios，创建带项目默认配置的实例。
import axios from 'axios';
// 引入 Element Plus 的消息提示，用于非静默请求的失败反馈。
import { ElMessage } from 'element-plus';

// 后端统一响应包：HTTP 200 内再包一层业务 code/msg/data/traceId。
interface ApiEnvelope<T> {
  // 业务状态码，0 表示成功。
  code: number;
  // 业务提示文案，失败时用于展示和抛错。
  msg: string;
  // 真正的业务数据，由 request<T>() 解包后返回。
  data: T;
  // 链路追踪 ID，便于前后端联调排查。
  traceId: string;
}

// 创建 axios 实例：所有请求统一走 /api，20 秒超时。
const http = axios.create({ baseURL: '/api', timeout: 20000 });

// 单飞刷新锁：同一时刻只允许一个刷新请求，其他 401 请求复用同一个 Promise。
let refreshing: Promise<boolean> | null = null;

// 用 refreshToken 换取新 token；成功返回 true，任何失败返回 false。
async function refreshSession(): Promise<boolean> {
  // 从 localStorage 读取刷新令牌；没有则说明从未登录或已被清理。
  const refreshToken = localStorage.getItem('imhub.refresh');
  // 无刷新令牌时直接失败，交由上层做登出处理。
  if (!refreshToken) return false;
  // 刷新过程可能因网络或后端异常失败，这里全部吞掉并返回 false。
  try {
    // 使用原生 fetch 直连刷新接口，绕过 axios 拦截器，避免 401 递归。
    const response = await fetch('/api/auth/refresh', {
      // 刷新接口固定使用 POST。
      method: 'POST',
      // 显式声明 JSON 请求体。
      headers: { 'content-type': 'application/json' },
      // 只提交 refreshToken，不携带旧 accessToken。
      body: JSON.stringify({ refreshToken }),
    });
    // 解析后端统一响应包。
    const body = await response.json();
    // 业务码非 0 或缺少新 accessToken 都视为刷新失败。
    if (body.code !== 0 || !body.data?.accessToken) return false;
    // 保存新的访问令牌，供后续请求拦截器读取。
    localStorage.setItem('imhub.token', body.data.accessToken);
    // 保存新的刷新令牌，实现 token 轮换。
    localStorage.setItem('imhub.refresh', body.data.refreshToken);
    // 广播 token 已刷新，让 App.vue 同步更新 Pinia 中的 token。
    window.dispatchEvent(new CustomEvent('imhub:token-refreshed', { detail: body.data.accessToken }));
    // 刷新成功。
    return true;
  // 网络异常、JSON 解析失败等统一按刷新失败处理。
  } catch {
    // 返回失败，由调用方决定是否登出。
    return false;
  }
}

// 请求拦截器：每次请求前从 localStorage 取最新 accessToken 注入请求头。
http.interceptors.request.use((config) => {
  // 读取当前访问令牌；刷新后无需重启应用即可拿到新值。
  const token = localStorage.getItem('imhub.token');
  // 有 token 才注入，避免登录/注册接口带上空 Authorization。
  if (token) {
    // 使用 Bearer 方案，与后端鉴权中间件约定一致。
    config.headers.Authorization = `Bearer ${token}`;
  }
  // 返回配置，继续发送请求。
  return config;
});

// 响应拦截器：成功直接透传，失败统一处理 401、业务错误和提示。
http.interceptors.response.use(
  // HTTP 2xx 时不做解包，交给 request<T>() 处理业务 code。
  (response) => response,
  // 失败分支可能是 HTTP 错误，也可能是网络错误。
  async (error) => {
    // HTTP 状态码；网络错误时为空。
    const status = error.response?.status;
    // 后端错误响应体，通常含 msg。
    const body = error.response?.data;
    // 请求 URL，用于判断是否是登录/注册/刷新这类鉴权接口。
    const url = error.config?.url || '';
    // 鉴权接口自身返回 401 时不触发刷新，避免死循环。
    const isAuthCall = /\/auth\/(login|register|refresh)/.test(url);
    // 仅对非鉴权接口的首次 401 尝试刷新，__retried 防止无限重试。
    if (status === 401 && !isAuthCall && !(error.config as any).__retried) {
      // 保留原始请求配置，刷新成功后用它重放。
      const original = error.config as any;
      // 给原请求打上已重试标记，第二次 401 直接走登出。
      original.__retried = true;
      // 若当前没有进行中的刷新，则发起一次并记录 Promise。
      if (!refreshing) {
        // finally 中释放单飞锁，无论成功失败都允许后续请求再次尝试刷新。
        refreshing = refreshSession().finally(() => { refreshing = null; });
      }
      // 所有并发 401 请求在这里等待同一个刷新结果。
      const ok = await refreshing;
      // 刷新成功才重放原请求。
      if (ok) {
        // 重新读取刷新后的访问令牌。
        const token = localStorage.getItem('imhub.token');
        // 用新令牌覆盖原请求头。
        if (token) original.headers.Authorization = `Bearer ${token}`;
        // 重放原请求；若再次 401 会因 __retried 进入登出分支。
        return http.request(original);
      }
    }
    // 走到这里说明刷新失败、鉴权接口 401，或重试后仍然 401。
    if (status === 401) {
      // 清理访问令牌，防止后续请求继续携带失效凭证。
      localStorage.removeItem('imhub.token');
      // 清理刷新令牌，避免下次启动继续尝试刷新。
      localStorage.removeItem('imhub.refresh');
      // 登录/注册/刷新接口自身的 401 不广播全局登出，保留给页面展示具体错误。
      if (!isAuthCall) {
        // 登录态失效：通知 App 统一清理（避免每个请求都弹一次提示）
        // 通知 App 清空 store、关闭 WebSocket 并跳转登录页。
        window.dispatchEvent(new CustomEvent('imhub:auth-expired'));
        // 当前不在登录页时才改 hash，避免重复导航。
        if (!location.hash.startsWith('#/login')) {
          // 兜底跳转 hash 路由的登录地址。
          location.hash = '#/login';
        }
      }
      // 抛出后端文案或统一过期提示，调用方 catch 后不再重复弹窗。
      return Promise.reject(new Error(body?.msg || '登录已过期，请重新登录'));
    }
    // 非 401 的普通错误：优先使用后端 msg，其次 axios 错误信息。
    const message = body?.msg || error.message || '网络异常';
    // 请求配置带 silent 时只抛错，不弹全局提示。
    if (!error.config?.silent) {
      // 统一弹出错误提示。
      ElMessage.error(message);
    }
    // 统一转成 Error，保证调用方拿到的异常结构一致。
    return Promise.reject(new Error(message));
  },
);

// 业务请求入口：发送请求、校验业务 code、解包 data。
export async function request<T>(config: Parameters<typeof http.request>[0]): Promise<T> {
  // 调用 axios 并声明期望的响应包类型。
  const response = await http.request<ApiEnvelope<T>>(config);
  // 取出后端统一响应体。
  const body = response.data;
  // 业务码非 0 视为失败，即使 HTTP 状态是 200。
  if (body.code !== 0) {
    // silent 请求不弹提示，由调用方自行处理。
    if (!(config as any).silent) {
      // 展示后端返回的具体业务错误。
      ElMessage.error(body.msg);
    }
    // 抛出业务错误，打断后续成功逻辑。
    throw new Error(body.msg);
  }
  // 成功时只把 data 交给业务层，隐藏 code/msg 外壳。
  return body.data;
}

// 默认导出 axios 实例，供特殊场景直接使用（如需要完整响应头）。
export default http;