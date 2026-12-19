/**
 * WebSocket 单例：负责票据握手、事件分发、心跳保活、指数退避重连和离线发送队列。
 * 被谁使用：App.vue 建立连接并监听通知；Chat/Workbench 注册业务事件；api.wsTicket 提供握手票据。
 * 关键边界：全局只有一个 ImSocket 实例；连接地址按当前协议自动切 ws/wss；每 25 秒发 PING，
 * 10 秒未收到 PONG 会主动关闭并触发重连；重连延迟 1s 起翻倍、封顶 15s 并加随机抖动；
 * 未连接时 send 会入队，连接成功后 flush；主动 close() 后底层 onclose 仍可能调度一次重连。
 */

// 引入聊天 API，仅用于连接前获取一次性 WebSocket 票据。
import { chatApi } from '../api';

// 事件处理器签名：data 是业务数据，message 是包含 type/conversationId 等字段的完整帧。
type Handler = (data: any, message: any) => void;

// WebSocket 客户端封装类，对外只暴露单例 socket。
class ImSocket {
  // 底层 WebSocket 实例；未连接或关闭后为 undefined。
  private ws?: WebSocket;
  // 连接状态：idle 未开始、connecting 握手中、open 已连接、closed 已断开。
  private state: 'idle' | 'connecting' | 'open' | 'closed' = 'idle';
  // 连续重连次数，用于计算指数退避延迟，连接成功后清零。
  private retry = 0;
  // 心跳定时器 ID（25 秒一次）。
  private heartbeat?: number;
  // PONG 超时定时器 ID；超时未回包会主动断开以触发重连。
  private pongTimer?: number;
  // 离线发送队列；连接未就绪时暂存已序列化的消息。
  private queue: string[] = [];
  // 按消息 type 注册的业务处理器集合，一个事件可挂多个监听。
  private handlers = new Map<string, Set<Handler>>();
  // 连接状态监听器集合，供顶栏状态灯等 UI 订阅。
  private statusHandlers = new Set<(status: string) => void>();

  // 注册指定类型的处理器，返回取消订阅函数。
  on(type: string, handler: Handler) {
    // 首次注册该类型时创建 Set，避免重复初始化。
    if (!this.handlers.has(type)) this.handlers.set(type, new Set());
    // 加入处理器集合；同一函数重复注册会被 Set 去重。
    this.handlers.get(type)!.add(handler);
    // 返回取消函数，组件卸载时调用以防内存泄漏。
    return () => this.handlers.get(type)?.delete(handler);
  }

  // 注册连接状态监听器，返回取消订阅函数。
  onStatus(handler: (status: string) => void) {
    // 加入状态监听集合。
    this.statusHandlers.add(handler);
    // 返回删除该监听器的函数。
    return () => this.statusHandlers.delete(handler);
  }

  // 把状态变更广播给所有订阅者。
  private emitStatus(status: string) {
    // 逐个调用监听器；这里不捕获异常，监听器应自行保证健壮。
    this.statusHandlers.forEach((fn) => fn(status));
  }

  // 建立连接：先换票据，再按当前页面协议拼 ws/wss 地址。
  async connect() {
    // 已在握手或已连接时直接返回，避免重复建连。
    if (this.state === 'connecting' || this.state === 'open') return;
    // 进入 connecting 状态，阻止并发 connect。
    this.state = 'connecting';
    // 票据请求或 WebSocket 构造失败时统一走 catch。
    try {
      // 用当前登录态换取一次性 WebSocket 票据。
      const { ticket } = await chatApi.wsTicket();
      // 页面是 https 时用 wss，否则用 ws。
      const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
      // 同源连接 /ws，票据放在查询参数中，避免额外自定义头。
      const ws = new WebSocket(`${protocol}://${location.host}/ws?ticket=${ticket}`);
      // 连接建立后的初始化：更新状态、重置退避、启动心跳并冲刷队列。
      ws.onopen = () => {
        // 标记连接可用。
        this.state = 'open';
        // 成功连接后重置重连次数。
        this.retry = 0;
        // 通知 UI 状态灯变为 open。
        this.emitStatus('open');
        // 启动 25 秒心跳。
        this.startHeartbeat();
        // 把断线期间积压的消息按顺序发出。
        this.flush();
      };
      // 收到服务端帧：先尝试 JSON 解析，非法帧直接丢弃。
      ws.onmessage = (event) => {
        // 声明解析后的消息对象。
        let message: any;
        // 解析失败说明不是合法 JSON，不应进入业务分发。
        try {
          // 使用 JSON.parse 解析文本帧。
          message = JSON.parse(event.data);
        // 解析异常时静默返回，避免坏帧打断连接。
        } catch {
          // 忽略非法帧。
          return;
        }
        // PONG 表示心跳链路正常，清除超时定时器。
        if (message.type === "PONG" && this.pongTimer) {
          // 取消“等待 PONG 超时”的关闭动作。
          window.clearTimeout(this.pongTimer);
          // 清空定时器 ID，避免重复清理。
          this.pongTimer = undefined;
        }
        // 分发给对应 type 的处理器和通配处理器。
        this.dispatch(message);
      };
      // 连接关闭：更新状态、停止心跳并按退避策略重连。
      ws.onclose = () => {
        // 标记为已关闭。
        this.state = 'closed';
        // 通知 UI 状态灯变为 closed。
        this.emitStatus('closed');
        // 清理心跳和 PONG 超时定时器。
        this.stopHeartbeat();
        // 调度下一次重连。
        this.scheduleReconnect();
      };
      // 底层错误统一转为 close，让 onclose 走同一套重连逻辑。
      ws.onerror = () => ws.close();
      // 保存实例，供 send/flush/close 使用。
      this.ws = ws;
    // 票据请求失败或 WebSocket 构造异常。
    } catch (error: any) {
      // 标记连接失败。
      this.state = 'closed';
      // 通知 UI 连接已关闭。
      this.emitStatus('closed');
      // 读取错误文案，用于识别登录态失效。
      const message = error?.message || '';
      // 票据接口返回 401/未登录时不再重连，直接触发全局登出。
      if (/登录|401|未登录/.test(message)) {
        // 广播登录过期事件，由 App 统一清理并跳转登录页。
        window.dispatchEvent(new CustomEvent('imhub:auth-expired'));
        // 直接结束，避免对失效登录态无限重连。
        return;
      }
      // 其他错误（网络抖动、服务未启动）进入退避重连。
      this.scheduleReconnect();
    }
  }

  // 把一帧消息分发给注册了该 type 的处理器，以及 '*' 通配处理器。
  private dispatch(message: any) {
    // 取出该类型的处理器集合。
    const handlers = this.handlers.get(message.type);
    // 只有存在订阅者时才遍历。
    if (handlers) {
      // 逐个调用业务处理器。
      handlers.forEach((handler) => {
        // 单个处理器异常不能影响其他处理器。
        try {
          // 传入业务数据和完整帧，方便取 conversationId 等外层字段。
          handler(message.data, message);
        // 捕获并记录处理器异常。
        } catch (e) {
          // 在控制台留下上下文，便于排查业务回调问题。
          console.error('ws handler error', e);
        }
      });
    }
    // 通配处理器接收所有类型的事件。
    const all = this.handlers.get('*');
    // 通配处理器不单独做异常隔离，遵循注册方自行处理的原则。
    all?.forEach((handler) => handler(message.data, message));
  }

  // 指数退避重连：1s、2s、4s……封顶 15s，再加 0-400ms 抖动避免惊群。
  private scheduleReconnect() {
    // 只有处于 closed 状态才调度，避免连接中/已连接时重复建连。
    if (this.state === 'closed') {
      // 计算本次延迟：2 的 retry 次方秒，最大 15 秒。
      const delay = Math.min(1000 * 2 ** this.retry, 15000);
      // 重连次数自增，下一次延迟更大。
      this.retry += 1;
      // 延迟后重新 connect，随机抖动打散多客户端同时重连。
      setTimeout(() => this.connect(), delay + Math.random() * 400);
    }
  }

  // 启动心跳：每 25 秒发 PING，并设置 10 秒 PONG 超时。
  private startHeartbeat() {
    // 先清理旧定时器，避免重复心跳。
    this.stopHeartbeat();
    // 记录心跳 interval，便于停止。
    this.heartbeat = window.setInterval(() => {
      // 发送带时间戳的 PING 帧。
      this.send({ type: "PING", ts: Date.now() });
      // 为本次 PING 启动 PONG 等待定时器。
      this.pongTimer = window.setTimeout(() => {
        // 10 秒内没有收到 PONG，主动断开以触发重连。
        this.ws?.close();
      }, 10000);
    }, 25000);
  }

  // 停止心跳和 PONG 超时定时器。
  private stopHeartbeat() {
    // 存在心跳定时器时清理。
    if (this.heartbeat) window.clearInterval(this.heartbeat);
    // 存在 PONG 超时定时器时清理，防止关闭后误触发。
    if (this.pongTimer) window.clearTimeout(this.pongTimer);
  }

  // 发送消息：连接可用时立即发送，否则入队并尝试建连。
  send(payload: Record<string, unknown>) {
    // 先序列化，保证队列中存的都是可直接发送的字符串。
    const data = JSON.stringify(payload);
    // 只有状态为 open 且底层 readyState 也是 OPEN 时才真正发送。
    if (this.state === 'open' && this.ws?.readyState === WebSocket.OPEN) {
      // 直接写入 WebSocket。
      this.ws.send(data);
    // 未连接时进入离线队列。
    } else {
      // 暂存序列化后的消息，待 onopen 时按顺序冲刷。
      this.queue.push(data);
      // 尝试建立连接；若已在连接中则 connect 会直接返回。
      this.connect();
    }
  }

  // 连接成功后冲刷离线队列。
  private flush() {
    // 复制一份队列，避免发送过程中新入队的数据被误清空。
    const pending = [...this.queue];
    // 先清空原队列，确保每条消息只发送一次。
    this.queue = [];
    // 按入队顺序逐条发送。
    pending.forEach((data) => this.ws?.send(data));
  }

  // 主动关闭连接并停止心跳。
  close() {
    // 标记为 closed，阻止 send 直接发送。
    this.state = 'closed';
    // 清理心跳相关定时器。
    this.stopHeartbeat();
    // 关闭底层 WebSocket；onclose 仍会触发一次重连调度。
    this.ws?.close();
    // 释放实例引用。
    this.ws = undefined;
  }
}

// 导出全局唯一实例，所有组件共享同一条 WebSocket 连接。
export const socket = new ImSocket();