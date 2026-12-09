/* ==========================================================================
   FocusBox Android · 原生桥接层（完全离线）

   由 MainActivity 在返回 index.html 时注入，必须以普通 <script> 同步执行，
   且必须早于 /js/app.js（ES Module）加载，以便先安装 fetch 垫片。

   前端源码对运行位置一无所知：它始终请求相对路径 /api/*。
   本层把全部 /api/* 请求交给 APK 内置的纯浏览器端 API（localStorage 持久化），
   不会出现登录页或服务器设置。WebDAV 备份走原生桥接，不经过这里。
   ========================================================================== */
(function () {
  'use strict';

  var nativeFetch = window.fetch ? window.fetch.bind(window) : null;
  var localApiPromise = null;

  function notify(method, arg) {
    try {
      var bridge = window.FocusBoxNative;
      if (bridge && typeof bridge[method] === 'function') {
        bridge[method](arg);
      }
    } catch (e) {
      /* 原生层未就绪时静默降级 */
    }
  }

  function getLocalApi() {
    if (!localApiPromise) {
      localApiPromise = import('/bridge/local-api.js')
        .then(function (mod) {
          return mod.createLocalApi({});
        })
        .catch(function (error) {
          localApiPromise = null;
          throw error;
        });
    }
    return localApiPromise;
  }

  function jsonResponse(result) {
    var body = result && result.data !== undefined && result.data !== null
      ? JSON.stringify(result.data)
      : '';
    return new Response(body, {
      status: (result && result.status) || 500,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }

  function parseInput(input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    var options = init || {};
    var method = String(options.method || (input && input.method) || 'GET').toUpperCase();

    var rawBody = options.body;
    var body = null;
    if (typeof rawBody === 'string' && rawBody) {
      try {
        body = JSON.parse(rawBody);
      } catch (e) {
        body = null;
      }
    } else if (rawBody && typeof rawBody === 'object') {
      body = rawBody;
    }

    var headers = {};
    if (options.headers) {
      if (typeof options.headers.forEach === 'function') {
        options.headers.forEach(function (value, key) { headers[key] = value; });
      } else {
        Object.keys(options.headers).forEach(function (key) { headers[key] = options.headers[key]; });
      }
    }

    var qIndex = url.indexOf('?');
    var path = qIndex >= 0 ? url.slice(0, qIndex) : url;
    var query = {};
    if (qIndex >= 0) {
      new URLSearchParams(url.slice(qIndex + 1)).forEach(function (value, key) {
        query[key] = value;
      });
    }
    return { url: url, path: path, query: query, method: method, body: body, headers: headers };
  }

  function isApiPath(path) {
    return path === '/api' || path.indexOf('/api/') === 0;
  }

  function localRequest(req) {
    return getLocalApi().then(function (api) {
      return api.handle({
        method: req.method,
        path: req.path,
        query: req.query,
        body: req.body,
        headers: req.headers,
      });
    }).then(jsonResponse);
  }

  window.fetch = function (input, init) {
    var req;
    try {
      req = parseInput(input, init);
    } catch (e) {
      return Promise.reject(e);
    }

    // 只接管指向 /api 的相对请求；绝对 URL、blob:、data: 原样放行
    if (!isApiPath(req.path) || !nativeFetch) {
      return nativeFetch ? nativeFetch(input, init) : Promise.reject(new Error('fetch unavailable'));
    }

    return localRequest(req).catch(function (error) {
      return jsonResponse({
        status: 500,
        data: { error: '本地数据读写失败：' + (error && error.message ? error.message : '未知错误') },
      });
    });
  };

  window.__FOCUSBOX_BRIDGE_READY__ = true;
})();
