import { bus } from './bus.js';

async function request(method, path, body) {
  const options = {
    method,
    headers: { Accept: 'application/json' },
    credentials: 'same-origin',
  };
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(path, options);
  } catch (error) {
    throw new Error('本地数据服务未就绪，请重启应用');
  }
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch (_) {
      data = null;
    }
  }
  // 会话失效时通知外壳切回登录页；登录接口自身的 401 由登录表单展示错误。
  if (response.status === 401 && !path.startsWith('/api/auth/')) {
    bus.emit('auth-required');
  }
  if (!response.ok) {
    throw new Error(data?.error || `请求失败（${response.status}）`);
  }
  // 本地写入成功后通知跨设备同步；同步合并本身与提醒计划不触发循环。
  if (
    method !== 'GET' &&
    !path.startsWith('/api/sync/') &&
    !path.startsWith('/api/notifications/')
  ) {
    bus.emit('data-changed', { method, path });
  }
  return data;
}

export const api = {
  get(path) {
    return request('GET', path);
  },
  post(path, body) {
    return request('POST', path, body);
  },
  patch(path, body) {
    return request('PATCH', path, body);
  },
  put(path, body) {
    return request('PUT', path, body);
  },
  delete(path) {
    return request('DELETE', path);
  },
};

export function withQuery(path, params = {}) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `${path}?${query}` : path;
}
