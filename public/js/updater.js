/**
 * 应用内更新：从 GitHub Releases 检查、下载并交给系统安装器。
 *
 * 只有打包在 APK 内运行（存在 FocusBoxNative 桥）时才可用；
 * 浏览器调试时返回不可用，界面会隐藏更新按钮。
 */

function bridge() {
  if (typeof window === 'undefined') return null;
  return window.FocusBoxNative || null;
}

export function updaterAvailable() {
  const native = bridge();
  return Boolean(native && typeof native.checkUpdate === 'function');
}

function waitForResult(method, args, timeoutMs = 30000) {
  const native = bridge();
  if (!native || typeof native[method] !== 'function') {
    return Promise.resolve({ ok: false, error: '当前环境不支持应用内更新' });
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      window.__focusboxUpdateResult = null;
      if (typeof result === 'string') {
        try {
          result = JSON.parse(result);
        } catch (_) {
          result = { ok: false, error: '更新服务返回了无法识别的数据' };
        }
      }
      resolve(result || { ok: false, error: '更新服务没有返回结果' });
    };
    window.__focusboxUpdateResult = finish;
    setTimeout(() => finish({ ok: false, error: '更新请求超时，请稍后重试' }), timeoutMs);
    try {
      native[method](...args);
    } catch (error) {
      finish({ ok: false, error: error.message || '无法启动更新请求' });
    }
  });
}

export function checkForUpdate() {
  return waitForResult('checkUpdate', []);
}

/** 下载并打开系统安装器；onProgress 收到 0-100 或 -1（未知总大小）。 */
export function installUpdate(url, versionName, { onProgress } = {}) {
  const native = bridge();
  if (!native || typeof native.installUpdate !== 'function') {
    return Promise.resolve({ ok: false, error: '当前环境不支持应用内更新' });
  }
  window.__focusboxUpdateProgress = (percent, downloaded, total) => {
    if (typeof onProgress === 'function') onProgress({ percent, downloaded, total });
  };
  return waitForResult('installUpdate', [url, versionName || ''], 10 * 60 * 1000).finally(() => {
    window.__focusboxUpdateProgress = null;
  });
}
