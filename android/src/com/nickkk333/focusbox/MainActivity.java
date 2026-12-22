package com.nickkk333.focusbox;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;
import android.view.Gravity;
import android.view.Menu;
import android.view.MenuItem;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.InputMethodManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

import javax.net.ssl.SSLException;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/**
 * 专注盒子 Android 客户端（完全离线）。
 *
 * 前端资源随 APK 内置在 assets/app 下，通过虚拟 HTTPS 源加载，
 * ES Modules 可以正常工作，且界面完全不需要联网。
 *
 * 数据由 assets/bridge/local-api.js 保存在 WebView 的 localStorage 中，
 * 只存在于这台手机，不上传、不与其他设备同步。
 */
public class MainActivity extends Activity {

    /** 虚拟源：不发起真实网络请求，全部由 shouldInterceptRequest 从 assets 提供。 */
    private static final String APP_ORIGIN = "https://focusbox.app";
    private static final String APP_URL = APP_ORIGIN + "/";

    private static final int REQUEST_FILE_CHOOSER = 1001;
    private static final int REQUEST_CAPTURE_IMAGE = 1003;
    private static final int REQUEST_CAPTURE_VIDEO = 1004;
    private static final int REQUEST_NOTIFICATIONS = 1005;
    private static final int REQUEST_AUDIO_PERMISSION = 1006;
    private static final int REQUEST_SAVE_EXPORT = 1007;
    private static final String PREFS = "focusbox.prefs";
    private static final String PREF_NOTIFICATION_ASKED = "notification_permission_asked";
    private static final int MENU_REFRESH = 1;
    private static final long MAX_CAPTURE_BYTES = 1024L * 1024 * 1024;
    private static final int WEBDAV_CONNECT_TIMEOUT = 20000;
    private static final int WEBDAV_DEFAULT_READ_TIMEOUT = 180000;
    private static final int WEBDAV_TEXT_LIMIT = 4 * 1024 * 1024;
    private static final int MAX_REDIRECTS = 5;
    private static final String USER_AGENT = "FocusBoxAndroid/1.9.2";

    // 仅本地调试时改为 true，正式 APK 保持 false。
    private static final boolean WEBVIEW_DEBUG = false;

    private WebView webView;
    private ProgressBar progressBar;
    private View errorView;
    private TextView errorText;
    private boolean errorShown = false;

    private ValueCallback<Uri[]> filePathCallback;
    private String captureFileName;
    private String captureKind;
    private String pendingLink;
    private boolean updateDownloading = false;
    private PermissionRequest pendingAudioPermissionRequest;
    private String pendingSaveExportPath;
    private String pendingSaveExportMime;
    private long exportSeq = 0;
    private final Map<String, ExportTask> exportTasks = new ConcurrentHashMap<>();
    private final Map<String, WebdavUpload> webdavUploads = new ConcurrentHashMap<>();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        WebView.setWebContentsDebuggingEnabled(WEBVIEW_DEBUG);
        Reminders.ensureChannel(this);
        Reminders.clearStaleNotifications(this);
        Reminders.reschedule(this);
        cleanupExportCache();
        pendingLink = linkFromIntent(getIntent());
        showWebScreen();
    }

    private void showWebScreen() {
        destroyWebView();
        setTitle("专注盒子");

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.WHITE);

        webView = new WebView(this);
        configureWebView();
        root.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));

        progressBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progressBar.setMax(100);
        progressBar.setIndeterminate(false);
        progressBar.setVisibility(View.GONE);
        root.addView(progressBar, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(3),
                Gravity.TOP));

        errorView = buildErrorView();
        root.addView(errorView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));
        errorView.setVisibility(View.GONE);

        setContentView(root);
        invalidateOptionsMenu();
        webView.loadUrl(APP_URL);
    }

    private void destroyWebView() {
        if (webView == null) return;
        webView.stopLoading();
        webView.loadUrl("about:blank");
        webView.setWebViewClient(null);
        webView.setWebChromeClient(null);
        webView.destroy();
        webView = null;
    }

    private void configureWebView() {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        // 首页由 assets 动态生成，配置变更后必须拿到新版本
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setUserAgentString(settings.getUserAgentString() + " FocusBoxAndroid/1.9.2");

        webView.setBackgroundColor(Color.WHITE);
        webView.setOverScrollMode(View.OVER_SCROLL_IF_CONTENT_SCROLLS);
        webView.addJavascriptInterface(new NativeBridge(), "FocusBoxNative");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return serveLocalAsset(request);
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                errorShown = false;
                hideError();
                if (progressBar != null) {
                    progressBar.setProgress(0);
                    progressBar.setVisibility(View.VISIBLE);
                }
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (progressBar != null) progressBar.setVisibility(View.GONE);
                if (!errorShown) hideError();
                dispatchPendingLink();
                maybeRequestNotificationPermission();
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request,
                                            WebResourceResponse errorResponse) {
                Log.w("FocusBoxAndroid", "asset http error "
                        + errorResponse.getStatusCode() + " " + request.getUrl());
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request,
                                        WebResourceError error) {
                if (request.isForMainFrame()) {
                    if (progressBar != null) progressBar.setVisibility(View.GONE);
                    showError("界面加载失败，请重启应用。\n"
                            + (error == null ? "" : String.valueOf(error.getDescription())));
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String scheme = uri.getScheme();
                if (APP_ORIGIN.equalsIgnoreCase(scheme + "://" + uri.getHost())) {
                    return false;
                }
                if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
                    // 应用内没有外部链接，其余链接交给系统浏览器
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    } catch (Exception ignored) {
                    }
                }
                return true;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                if (progressBar != null) {
                    progressBar.setProgress(newProgress);
                    progressBar.setVisibility(newProgress >= 100 ? View.GONE : View.VISIBLE);
                }
            }

            @Override
            public boolean onShowFileChooser(WebView view,
                                             ValueCallback<Uri[]> callback,
                                             WebChromeClient.FileChooserParams params) {
                if (filePathCallback != null) filePathCallback.onReceiveValue(null);
                filePathCallback = callback;
                Intent intent = params.createIntent();
                try {
                    startActivityForResult(intent, REQUEST_FILE_CHOOSER);
                    return true;
                } catch (ActivityNotFoundException e) {
                    filePathCallback = null;
                    callback.onReceiveValue(null);
                    Toast.makeText(MainActivity.this,
                            "无法打开文件选择器", Toast.LENGTH_SHORT).show();
                    return false;
                }
            }

            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                final String[] resources = request.getResources();
                boolean wantsAudio = false;
                for (String resource : resources) {
                    if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) {
                        wantsAudio = true;
                        break;
                    }
                }
                if (!wantsAudio) {
                    request.deny();
                    return;
                }
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO)
                                == PackageManager.PERMISSION_GRANTED) {
                            request.grant(resources);
                            return;
                        }
                        if (pendingAudioPermissionRequest != null
                                && pendingAudioPermissionRequest != request) {
                            try {
                                pendingAudioPermissionRequest.deny();
                            } catch (Exception ignored) {
                            }
                        }
                        pendingAudioPermissionRequest = request;
                        requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO},
                                REQUEST_AUDIO_PERMISSION);
                    }
                });
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (pendingAudioPermissionRequest == request) {
                    pendingAudioPermissionRequest = null;
                }
            }
        });
    }

    private void copyUriToFile(Uri source, File target) {
        InputStream input = null;
        OutputStream output = null;
        try {
            input = getContentResolver().openInputStream(source);
            if (input == null) return;
            output = new FileOutputStream(target, false);
            byte[] buffer = new byte[8192];
            int read;
            while ((read = input.read(buffer)) != -1) output.write(buffer, 0, read);
            output.flush();
        } catch (Exception error) {
            Log.w("FocusBoxAndroid", "copy capture failed", error);
        } finally {
            if (input != null) {
                try { input.close(); } catch (Exception ignored) { }
            }
            if (output != null) {
                try { output.close(); } catch (Exception ignored) { }
            }
        }
    }

    /** 把虚拟 origin 的请求映射到 APK 内置资源。 */
    private WebResourceResponse serveLocalAsset(WebResourceRequest request) {
        Uri uri = request.getUrl();
        if (uri == null) return null;
        String origin = uri.getScheme() + "://" + uri.getHost();
        if (!APP_ORIGIN.equalsIgnoreCase(origin)) return null;

        String path = uri.getPath();
        if (path == null || path.isEmpty() || "/".equals(path)) path = "/index.html";

        // 前端读取刚刚拍摄的临时文件，处理后写入 IndexedDB。
        if (path.startsWith("/local-capture/")) {
            return serveCapture(path.substring("/local-capture/".length()));
        }

        // WebDAV 下载的临时文件：前端读出后写入 IndexedDB，再由前端删除。
        if (path.startsWith("/local-temp/")) {
            return serveTemp(path.substring("/local-temp/".length()));
        }

        // 漏网的相对 /api 请求：明确报错，不要发到不存在的域名
        if (path.equals("/api") || path.startsWith("/api/")) {
            return jsonAssetResponse(502, "{ \"error\": \"桥接层未接管该请求\" }");
        }

        String assetPath;
        if (path.startsWith("/bridge/")) {
            assetPath = "bridge/" + path.substring("/bridge/".length());
        } else if (path.equals("/favicon.svg")) {
            assetPath = "app/favicon.svg";
        } else {
            assetPath = "app" + path;
        }

        try {
            if (path.equals("/index.html")) {
                String html = injectBridge(readAssetText(assetPath));
                return assetResponse(200, "OK", "text/html", html);
            }
            InputStream stream = getAssets().open(assetPath);
            return assetResponse(200, "OK", mimeFor(assetPath), null, stream);
        } catch (Exception e) {
            Log.w("FocusBoxAndroid", "asset missing: " + assetPath);
            return jsonAssetResponse(404, "{ \"error\": \"资源不存在\" }");
        }
    }

    /** 把缓存目录中的拍摄文件提供给 WebView（只读、只允许单个文件名）。 */
    private WebResourceResponse serveCapture(String encodedName) {
        try {
            String name = Uri.decode(encodedName);
            File dir = CaptureFileProvider.captureDir(this);
            File file = new File(dir, name);
            String base = dir.getCanonicalPath() + File.separator;
            if (!file.getCanonicalPath().startsWith(base) || !file.isFile()) {
                return jsonAssetResponse(404, "{ \"error\": \"拍摄文件不存在\" }");
            }
            return assetResponse(200, "OK", mimeFor(name), null, new FileInputStream(file));
        } catch (Exception error) {
            Log.w("FocusBoxAndroid", "serve capture failed", error);
            return jsonAssetResponse(404, "{ \"error\": \"拍摄文件读取失败\" }");
        }
    }

    /** 把 WebDAV 下载到缓存目录的临时文件提供给 WebView。 */
    private WebResourceResponse serveTemp(String encodedName) {
        try {
            String name = Uri.decode(encodedName);
            File dir = webdavTempDir();
            File file = new File(dir, name);
            String base = dir.getCanonicalPath() + File.separator;
            if (!file.getCanonicalPath().startsWith(base) || !file.isFile()) {
                return jsonAssetResponse(404, "{ \"error\": \"临时文件不存在\" }");
            }
            return assetResponse(200, "OK", "application/octet-stream", null, new FileInputStream(file));
        } catch (Exception error) {
            Log.w("FocusBoxAndroid", "serve temp failed", error);
            return jsonAssetResponse(404, "{ \"error\": \"临时文件读取失败\" }");
        }
    }

    private File webdavTempDir() {
        File dir = new File(getCacheDir(), "webdav");
        if (!dir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
        }
        return dir;
    }

    private String injectBridge(String html) {
        String injection = "<script>window.__FOCUSBOX__={\"mode\":\"local\"};</script>\n"
                + "<script src=\"/bridge/native-bridge.js\"></script>\n"
                + "<script src=\"/bridge/android-branding.js\"></script>\n</head>";
        return html.replace("</head>", injection);
    }

    private String readAssetText(String assetPath) throws Exception {
        InputStream in = getAssets().open(assetPath);
        try {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int read;
            while ((read = in.read(buffer)) != -1) out.write(buffer, 0, read);
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        } finally {
            in.close();
        }
    }

    private WebResourceResponse assetResponse(int code, String reason, String mime, String text) {
        return assetResponse(code, reason, mime, text, null);
    }

    private WebResourceResponse assetResponse(int code, String reason, String mime,
                                              String text, InputStream stream) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        headers.put("Access-Control-Allow-Origin", "*");
        byte[] bytes = text == null ? null : text.getBytes(StandardCharsets.UTF_8);
        InputStream body = stream != null ? stream
                : new ByteArrayInputStream(bytes == null ? new byte[0] : bytes);
        return new WebResourceResponse(mime, "UTF-8", code, reason, headers, body);
    }

    private WebResourceResponse jsonAssetResponse(int code, String json) {
        return assetResponse(code, code == 404 ? "Not Found" : "Error",
                "application/json", json);
    }

    private String mimeFor(String path) {
        if (path.endsWith(".html")) return "text/html";
        if (path.endsWith(".css")) return "text/css";
        if (path.endsWith(".js") || path.endsWith(".mjs")) return "application/javascript";
        if (path.endsWith(".json")) return "application/json";
        if (path.endsWith(".svg")) return "image/svg+xml";
        if (path.endsWith(".png")) return "image/png";
        if (path.endsWith(".jpg") || path.endsWith(".jpeg")) return "image/jpeg";
        if (path.endsWith(".webp")) return "image/webp";
        if (path.endsWith(".gif")) return "image/gif";
        if (path.endsWith(".mp4")) return "video/mp4";
        if (path.endsWith(".webm")) return "video/webm";
        if (path.endsWith(".3gp")) return "video/3gpp";
        if (path.endsWith(".mov")) return "video/quicktime";
        if (path.endsWith(".woff2")) return "font/woff2";
        if (path.endsWith(".ico")) return "image/x-icon";
        return "application/octet-stream";
    }

    /* ------------------------------------------------------------------ *
     * 原生 ↔ 前端桥接
     * ------------------------------------------------------------------ */

    private class NativeBridge {
        @JavascriptInterface
        public void toast(final String message) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Toast.makeText(MainActivity.this, message, Toast.LENGTH_SHORT).show();
                }
            });
        }

        /**
         * 主动弹出软键盘。WebView 中已聚焦的输入框被再次点击时，系统不会重新弹出键盘，
         * 前端在触摸输入框后调用这里补一次 showSoftInput。
         */
        @JavascriptInterface
        public void showKeyboard() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (webView == null) return;
                    webView.requestFocus();
                    InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
                    if (imm != null) {
                        imm.showSoftInput(webView, InputMethodManager.SHOW_IMPLICIT);
                    }
                }
            });
        }

        /** 直接调用系统相机 / 录像界面。 */
        @JavascriptInterface
        public void captureMedia(final String kind) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    startCapture("video".equals(kind) ? "video" : "image");
                }
            });
        }

        /** 前端处理完拍摄文件后删除临时文件。 */
        @JavascriptInterface
        public void deleteCapture(final String name) {
            if (name == null || name.isEmpty()) return;
            new Thread(new Runnable() {
                @Override
                public void run() {
                    try {
                        File dir = CaptureFileProvider.captureDir(MainActivity.this);
                        File file = new File(dir, name);
                        String base = dir.getCanonicalPath() + File.separator;
                        if (file.getCanonicalPath().startsWith(base)) {
                            //noinspection ResultOfMethodCallIgnored
                            file.delete();
                        }
                    } catch (Exception ignored) {
                    }
                }
            }).start();
        }

        /** 异步执行 WebDAV 请求，完成后回调 window.__focusboxWebdavResult。 */
        @JavascriptInterface
        public void webdavRequest(final String requestId, final String optionsJson) {
            new Thread(new Runnable() {
                @Override
                public void run() {
                    String result = executeWebdavRequest(optionsJson);
                    postWebdavResult(requestId, result);
                }
            }).start();
        }

        @JavascriptInterface
        public String webdavBeginUpload(String requestId, String url, String headersJson, long contentLength) {
            try {
                if (requestId == null || requestId.isEmpty()) throw new IOException("上传任务无效");
                if (webdavUploads.containsKey(requestId)) throw new IOException("上传任务重复");
                JSONObject headers = new JSONObject(headersJson == null ? "{}" : headersJson);
                WebdavUpload upload = openWebdavUpload(url, headers, contentLength);
                webdavUploads.put(requestId, upload);
                return okResult();
            } catch (Exception error) {
                return webdavErrorResult(error);
            }
        }

        @JavascriptInterface
        public String webdavWriteChunk(String requestId, String base64) {
            try {
                WebdavUpload upload = webdavUploads.get(requestId);
                if (upload == null) throw new IOException("上传任务不存在");
                byte[] bytes = Base64.decode(base64 == null ? "" : base64, Base64.DEFAULT);
                synchronized (upload) {
                    upload.out.write(bytes);
                    upload.written += bytes.length;
                }
                return okResult();
            } catch (Exception error) {
                return webdavErrorResult(error);
            }
        }

        @JavascriptInterface
        public String webdavEndUpload(String requestId) {
            WebdavUpload upload = webdavUploads.remove(requestId);
            if (upload == null) return webdavErrorResult(new IOException("上传任务不存在"));
            try {
                synchronized (upload) {
                    upload.out.flush();
                    try {
                        upload.socket.shutdownOutput();
                    } catch (Exception ignored) {
                        /* 部分实现不支持半关闭，继续读取响应 */
                    }
                }
                WebdavResponse response = readWebdavResponse(upload.in, null);
                return webdavResponseResult(response);
            } catch (Exception error) {
                return webdavErrorResult(error);
            } finally {
                closeQuietly(upload.socket);
            }
        }

        @JavascriptInterface
        public void webdavAbortUpload(String requestId) {
            WebdavUpload upload = webdavUploads.remove(requestId);
            if (upload == null) return;
            closeQuietly(upload.socket);
        }

        @JavascriptInterface
        public void deleteTemp(String name) {
            if (name == null || name.isEmpty()) return;
            new Thread(new Runnable() {
                @Override
                public void run() {
                    try {
                        File dir = webdavTempDir();
                        File file = new File(dir, name);
                        String base = dir.getCanonicalPath() + File.separator;
                        if (file.getCanonicalPath().startsWith(base)) {
                            //noinspection ResultOfMethodCallIgnored
                            file.delete();
                        }
                    } catch (Exception ignored) {
                    }
                }
            }).start();
        }

        /* ---------------- 附件打开 / 保存到手机 ---------------- */

        @JavascriptInterface
        public String exportFileBegin(String name, String mime) {
            try {
                String displayName = sanitizeExportName(name);
                String type = normalizeMime(mime);
                String extension = extensionOf(displayName);
                if (extension.isEmpty()) {
                    String guessed = android.webkit.MimeTypeMap.getSingleton()
                            .getExtensionFromMimeType(type);
                    if (guessed != null) extension = guessed;
                }
                String token = "ex" + System.currentTimeMillis() + "_" + (++exportSeq);
                String tempName = "exp_" + System.currentTimeMillis() + "_" + exportSeq
                        + (extension.isEmpty() ? "" : "." + extension);
                File dir = CaptureFileProvider.captureDir(MainActivity.this);
                File file = new File(dir, tempName);
                ExportTask task = new ExportTask();
                task.file = file;
                task.displayName = displayName;
                task.mime = type;
                task.out = new BufferedOutputStream(new FileOutputStream(file, false), 16384);
                exportTasks.put(token, task);
                JSONObject result = new JSONObject();
                result.put("ok", true);
                result.put("token", token);
                return result.toString();
            } catch (Exception error) {
                return exportErrorResult(error);
            }
        }

        @JavascriptInterface
        public String exportFileWrite(String token, String base64) {
            try {
                if (token == null) throw new IOException("导出任务不存在");
                ExportTask task = exportTasks.get(token);
                if (task == null || task.finished) throw new IOException("导出任务不存在");
                byte[] bytes = Base64.decode(base64 == null ? "" : base64, Base64.DEFAULT);
                synchronized (task) {
                    task.out.write(bytes);
                    task.written += bytes.length;
                }
                return okResult();
            } catch (Exception error) {
                return exportErrorResult(error);
            }
        }

        @JavascriptInterface
        public String exportFileEnd(String token, String action) {
            if (token == null) return exportErrorResult(new IOException("导出任务不存在"));
            ExportTask task = exportTasks.remove(token);
            if (task == null) return exportErrorResult(new IOException("导出任务不存在"));
            try {
                synchronized (task) {
                    task.out.flush();
                    task.out.close();
                    task.finished = true;
                }
                if (!task.file.isFile() || task.file.length() == 0) {
                    //noinspection ResultOfMethodCallIgnored
                    task.file.delete();
                    throw new IOException("文件内容为空");
                }
                if ("open".equals(action)) openExportedFile(task);
                else startExportSave(task);
                return okResult();
            } catch (Exception error) {
                //noinspection ResultOfMethodCallIgnored
                task.file.delete();
                return exportErrorResult(error);
            }
        }

        @JavascriptInterface
        public void exportFileAbort(String token) {
            if (token == null) return;
            ExportTask task = exportTasks.remove(token);
            if (task == null) return;
            try {
                synchronized (task) {
                    if (!task.finished) {
                        task.out.close();
                        task.finished = true;
                    }
                }
            } catch (Exception ignored) {
            }
            //noinspection ResultOfMethodCallIgnored
            task.file.delete();
        }

        /* ---------------- 系统通知与定时提醒 ---------------- */

        @JavascriptInterface
        public String notificationStatus() {
            return Reminders.statusJson(MainActivity.this);
        }

        @JavascriptInterface
        public void requestNotificationPermission() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    requestNotificationPermissionInternal();
                }
            });
        }

        @JavascriptInterface
        public void showNotification(String id, String title, String body, String link) {
            Reminders.showNow(MainActivity.this, id, title, body, link);
        }

        @JavascriptInterface
        public void openNotificationSettings() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    openNotificationSettingsInternal();
                }
            });
        }

        /** 接收未来几天的提醒计划，交给 AlarmManager 排期。 */
        @JavascriptInterface
        public void syncReminders(String planJson) {
            Reminders.sync(MainActivity.this, planJson);
        }

        @JavascriptInterface
        public void scheduleTimerReminder(long atMillis, String title, String body, String link) {
            Reminders.scheduleTimer(MainActivity.this, atMillis, title, body, link);
        }

        @JavascriptInterface
        public void cancelTimerReminder() {
            Reminders.cancelTimer(MainActivity.this);
        }

        /* ---------------- GitHub 更新 ---------------- */

        @JavascriptInterface
        public void checkUpdate() {
            new Thread(new Runnable() {
                @Override
                public void run() {
                    final String result = Updater.check(MainActivity.this);
                    postUpdateResult(result);
                }
            }).start();
        }

        @JavascriptInterface
        public void installUpdate(final String url, final String versionName) {
            if (!Updater.canInstall(MainActivity.this)) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        openInstallPermissionSettings();
                        postUpdateResult("{\"ok\":false,\"needsPermission\":true,"
                                + "\"error\":\"请允许专注盒子安装未知应用后重试\"}");
                    }
                });
                return;
            }
            synchronized (MainActivity.this) {
                if (updateDownloading) {
                    postUpdateResult("{\"ok\":false,\"error\":\"更新正在下载中\"}");
                    return;
                }
                updateDownloading = true;
            }
            new Thread(new Runnable() {
                @Override
                public void run() {
                    String result;
                    try {
                        result = Updater.download(MainActivity.this, url, versionName,
                                new Updater.Progress() {
                                    @Override
                                    public void onProgress(int percent, long downloaded, long total) {
                                        postUpdateProgress(percent, downloaded, total);
                                    }
                                });
                    } finally {
                        synchronized (MainActivity.this) {
                            updateDownloading = false;
                        }
                    }
                    postUpdateResult(result);
                    try {
                        JSONObject parsed = new JSONObject(result);
                        if (parsed.optBoolean("ok", false)) {
                            final String fileName = parsed.optString("fileName", "");
                            runOnUiThread(new Runnable() {
                                @Override
                                public void run() {
                                    launchUpdateInstaller(fileName);
                                }
                            });
                        }
                    } catch (Exception ignored) {
                    }
                }
            }).start();
        }
    }

    private String sanitizeExportName(String name) {
        String text = name == null ? "" : name
                .replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_")
                .trim();
        if (text.isEmpty()) text = "文件";
        if (text.length() > 100) {
            int dot = text.lastIndexOf('.');
            String extension = dot > 0 && text.length() - dot <= 16
                    ? text.substring(dot) : "";
            text = text.substring(0, 100 - extension.length()) + extension;
        }
        return text;
    }

    private String normalizeMime(String mime) {
        String type = mime == null ? "" : mime.trim().toLowerCase(Locale.ROOT);
        if (type.isEmpty() || !type.matches("[a-z0-9.+-]+/[a-z0-9.+-]+")) {
            return "application/octet-stream";
        }
        return type;
    }

    private String extensionOf(String name) {
        int dot = name == null ? -1 : name.lastIndexOf('.');
        if (dot < 0 || dot == name.length() - 1) return "";
        return name.substring(dot + 1).replaceAll("[^A-Za-z0-9]", "").toLowerCase(Locale.ROOT);
    }

    private String exportErrorResult(Exception error) {
        try {
            JSONObject result = new JSONObject();
            result.put("ok", false);
            result.put("error", error == null || error.getMessage() == null
                    ? "文件操作失败" : error.getMessage());
            return result.toString();
        } catch (JSONException ignored) {
            return "{\"ok\":false,\"error\":\"文件操作失败\"}";
        }
    }

    private void startExportSave(final ExportTask task) {
        pendingSaveExportPath = task.file.getAbsolutePath();
        pendingSaveExportMime = task.mime;
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType(task.mime);
                intent.putExtra(Intent.EXTRA_TITLE, task.displayName);
                try {
                    startActivityForResult(intent, REQUEST_SAVE_EXPORT);
                } catch (Exception error) {
                    pendingSaveExportPath = null;
                    pendingSaveExportMime = null;
                    //noinspection ResultOfMethodCallIgnored
                    task.file.delete();
                    Toast.makeText(MainActivity.this,
                            "没有可用的文件保存器", Toast.LENGTH_LONG).show();
                }
            }
        });
    }

    private void openExportedFile(final ExportTask task) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                Uri uri = CaptureFileProvider.uriFor(task.file.getName());
                Intent intent = new Intent(Intent.ACTION_VIEW);
                intent.setDataAndType(uri, task.mime);
                intent.setClipData(android.content.ClipData.newRawUri(task.displayName, uri));
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                        | Intent.FLAG_ACTIVITY_NEW_TASK);
                try {
                    startActivity(intent);
                } catch (ActivityNotFoundException error) {
                    Toast.makeText(MainActivity.this,
                            "没有可打开该文件的应用，请改用「保存到手机」",
                            Toast.LENGTH_LONG).show();
                }
            }
        });
    }

    private void cleanupExportCache() {
        try {
            File dir = CaptureFileProvider.captureDir(this);
            File[] files = dir.listFiles();
            if (files == null) return;
            long cutoff = System.currentTimeMillis() - 3L * 24 * 60 * 60 * 1000;
            for (File file : files) {
                if (file.getName().startsWith("exp_") && file.lastModified() < cutoff) {
                    //noinspection ResultOfMethodCallIgnored
                    file.delete();
                }
            }
        } catch (Exception ignored) {
        }
    }

    private boolean copyFileToUri(File source, Uri target) {
        InputStream input = null;
        OutputStream output = null;
        try {
            input = new FileInputStream(source);
            output = getContentResolver().openOutputStream(target);
            if (output == null) return false;
            byte[] buffer = new byte[16384];
            int read;
            while ((read = input.read(buffer)) != -1) output.write(buffer, 0, read);
            output.flush();
            return true;
        } catch (Exception error) {
            Log.w("FocusBoxAndroid", "save export failed", error);
            return false;
        } finally {
            if (input != null) {
                try { input.close(); } catch (Exception ignored) { }
            }
            if (output != null) {
                try { output.close(); } catch (Exception ignored) { }
            }
        }
    }

    private void startCapture(String kind) {
        if (webView == null) return;
        if (captureFileName != null) {
            Toast.makeText(this, "相机正在打开，请稍候", Toast.LENGTH_SHORT).show();
            return;
        }
        boolean video = "video".equals(kind);
        String extension = video ? ".mp4" : ".jpg";
        String name = "cap_" + System.currentTimeMillis() + extension;
        File dir = CaptureFileProvider.captureDir(this);
        File file = new File(dir, name);
        try {
            if (!file.exists() && !file.createNewFile()) {
                throw new IllegalStateException("无法创建拍摄文件");
            }
        } catch (Exception error) {
            notifyCaptureResult(kind, null, null, "无法创建拍摄文件");
            return;
        }

        Uri uri = CaptureFileProvider.uriFor(name);
        Intent intent = new Intent(video ? MediaStore.ACTION_VIDEO_CAPTURE : MediaStore.ACTION_IMAGE_CAPTURE);
        intent.putExtra(MediaStore.EXTRA_OUTPUT, uri);
        if (video) {
            // 1 = 最高画质；之前使用 0 会让系统录像界面输出低清视频。
            intent.putExtra(MediaStore.EXTRA_VIDEO_QUALITY, 1);
            intent.putExtra(MediaStore.EXTRA_SIZE_LIMIT, MAX_CAPTURE_BYTES);
        }
        int flags = Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION;
        intent.addFlags(flags);

        List<ResolveInfo> targets = getPackageManager().queryIntentActivities(intent, 0);
        if (targets.isEmpty()) {
            //noinspection ResultOfMethodCallIgnored
            file.delete();
            notifyCaptureResult(kind, null, null, video ? "没有找到可用的录像应用" : "没有找到可用的相机应用");
            return;
        }
        for (ResolveInfo target : targets) {
            try {
                grantUriPermission(target.activityInfo.packageName, uri, flags);
            } catch (Exception ignored) {
                /* 个别相机包不接受显式授权，仍可依赖 Intent 的 grant 标志 */
            }
        }

        captureFileName = name;
        captureKind = kind;
        try {
            startActivityForResult(intent, video ? REQUEST_CAPTURE_VIDEO : REQUEST_CAPTURE_IMAGE);
        } catch (ActivityNotFoundException error) {
            //noinspection ResultOfMethodCallIgnored
            file.delete();
            captureFileName = null;
            captureKind = null;
            notifyCaptureResult(kind, null, null, video ? "没有找到可用的录像应用" : "没有找到可用的相机应用");
        }
    }

    private void notifyCaptureResult(String kind, String fileName, String mime, String error) {
        if (webView == null) return;
        try {
            JSONObject payload = new JSONObject();
            payload.put("kind", kind);
            if (error != null) {
                payload.put("cancelled", true);
                payload.put("error", error);
            } else if (fileName != null) {
                payload.put("cancelled", false);
                payload.put("name", fileName);
                payload.put("url", "/local-capture/" + Uri.encode(fileName));
                payload.put("mime", mime == null ? mimeFor(fileName) : mime);
            } else {
                payload.put("cancelled", true);
            }
            String script = "window.__focusboxCaptureResult && window.__focusboxCaptureResult("
                    + payload.toString() + ");";
            webView.evaluateJavascript(script, null);
        } catch (JSONException ignored) {
        }
    }

    /* ------------------------------------------------------------------ *
     * WebDAV：用原始 Socket 发送任意 HTTP 方法
     *
     * HttpURLConnection 不允许 PROPFIND / MKCOL，因此这里直接实现一个
     * 最小 HTTP/1.1 客户端；HTTPS 使用系统证书并校验证书主机名。
     * ------------------------------------------------------------------ */

    private static class WebdavResponse {
        int status;
        String reason = "";
        final Map<String, String> headers = new LinkedHashMap<>();
        byte[] body = new byte[0];
        File file;
        long fileSize;
    }

    private static class WebdavUpload {
        Socket socket;
        BufferedOutputStream out;
        BufferedInputStream in;
        long expected;
        long written;
    }

    private static class ExportTask {
        File file;
        String displayName;
        String mime;
        BufferedOutputStream out;
        long written;
        boolean finished;
    }

    private String executeWebdavRequest(String optionsJson) {
        try {
            JSONObject options = new JSONObject(optionsJson == null ? "{}" : optionsJson);
            String method = options.optString("method", "GET").toUpperCase(Locale.ROOT);
            String urlText = options.optString("url", "");
            if (urlText.isEmpty()) throw new IOException("WebDAV 地址为空");
            String bodyText = null;
            if (options.has("bodyText") && !options.isNull("bodyText")) {
                bodyText = options.optString("bodyText", null);
            }
            byte[] body = bodyText == null ? null : bodyText.getBytes(StandardCharsets.UTF_8);
            if (body == null && ("PUT".equals(method) || "POST".equals(method) || "MKCOL".equals(method))) {
                body = new byte[0];
            }
            boolean download = options.optBoolean("downloadToTemp", false);
            int timeout = options.optInt("timeout", WEBDAV_DEFAULT_READ_TIMEOUT);
            if (timeout < 5000) timeout = WEBDAV_DEFAULT_READ_TIMEOUT;
            WebdavResponse response = sendWebdavHttp(
                    urlText, method, options.optJSONObject("headers"), body, download, timeout, 0);
            return webdavResponseResult(response);
        } catch (Exception error) {
            return webdavErrorResult(error);
        }
    }

    private WebdavResponse sendWebdavHttp(String urlText, String method, JSONObject headers,
                                          byte[] body, boolean download, int readTimeout,
                                          int redirectCount) throws Exception {
        URL url = new URL(urlText);
        String protocol = url.getProtocol().toLowerCase(Locale.ROOT);
        if (!"http".equals(protocol) && !"https".equals(protocol)) {
            throw new IOException("只支持 http:// 或 https:// 地址");
        }
        String host = url.getHost();
        int port = url.getPort() == -1 ? ("https".equals(protocol) ? 443 : 80) : url.getPort();
        String path = url.getFile();
        if (path == null || path.isEmpty()) path = "/";

        Socket socket = openWebdavSocket(protocol, host, port, readTimeout);
        try {
            BufferedOutputStream out = new BufferedOutputStream(socket.getOutputStream(), 16384);
            BufferedInputStream in = new BufferedInputStream(socket.getInputStream(), 16384);
            writeWebdavHead(out, method, path, host, port, protocol, headers,
                    body == null ? -1 : body.length);
            if (body != null && body.length > 0) out.write(body);
            out.flush();

            WebdavResponse response = readWebdavResponse(in, download ? webdavTempDir() : null);
            String location = response.headers.get("location");
            if (isRedirect(response.status) && location != null && redirectCount < MAX_REDIRECTS) {
                URL next = new URL(url, location);
                String nextMethod = response.status == 303 ? "GET" : method;
                byte[] nextBody = response.status == 303 ? null : body;
                if (response.file != null) {
                    //noinspection ResultOfMethodCallIgnored
                    response.file.delete();
                }
                return sendWebdavHttp(next.toString(), nextMethod, headers, nextBody,
                        download, readTimeout, redirectCount + 1);
            }
            return response;
        } finally {
            closeQuietly(socket);
        }
    }

    private Socket openWebdavSocket(String protocol, String host, int port, int readTimeout)
            throws IOException {
        Socket raw = new Socket();
        raw.connect(new InetSocketAddress(host, port), WEBDAV_CONNECT_TIMEOUT);
        raw.setSoTimeout(readTimeout);
        if (!"https".equals(protocol)) return raw;
        try {
            SSLSocket ssl = (SSLSocket) ((SSLSocketFactory) SSLSocketFactory.getDefault())
                    .createSocket(raw, host, port, true);
            SSLParameters parameters = ssl.getSSLParameters();
            parameters.setEndpointIdentificationAlgorithm("HTTPS");
            ssl.setSSLParameters(parameters);
            ssl.startHandshake();
            return ssl;
        } catch (Exception error) {
            closeQuietly(raw);
            throw error;
        }
    }

    private WebdavUpload openWebdavUpload(String urlText, JSONObject headers, long contentLength)
            throws Exception {
        URL url = new URL(urlText);
        String protocol = url.getProtocol().toLowerCase(Locale.ROOT);
        if (!"http".equals(protocol) && !"https".equals(protocol)) {
            throw new IOException("只支持 http:// 或 https:// 地址");
        }
        if (contentLength < 0) throw new IOException("上传文件大小无效");
        String host = url.getHost();
        int port = url.getPort() == -1 ? ("https".equals(protocol) ? 443 : 80) : url.getPort();
        String path = url.getFile();
        if (path == null || path.isEmpty()) path = "/";

        Socket socket = openWebdavSocket(protocol, host, port, WEBDAV_DEFAULT_READ_TIMEOUT);
        try {
            BufferedOutputStream out = new BufferedOutputStream(socket.getOutputStream(), 16384);
            BufferedInputStream in = new BufferedInputStream(socket.getInputStream(), 16384);
            writeWebdavHead(out, "PUT", path, host, port, protocol, headers, contentLength);
            out.flush();
            WebdavUpload upload = new WebdavUpload();
            upload.socket = socket;
            upload.out = out;
            upload.in = in;
            upload.expected = contentLength;
            upload.written = 0;
            return upload;
        } catch (Exception error) {
            closeQuietly(socket);
            throw error;
        }
    }

    private void writeWebdavHead(OutputStream out, String method, String path, String host, int port,
                                 String protocol, JSONObject headers, long contentLength)
            throws IOException {
        StringBuilder head = new StringBuilder(640);
        head.append(method).append(' ').append(path).append(" HTTP/1.1\r\n");
        head.append("Host: ").append(host);
        boolean defaultPort = ("https".equals(protocol) && port == 443)
                || ("http".equals(protocol) && port == 80);
        if (!defaultPort) head.append(':').append(port);
        head.append("\r\n");
        head.append("Connection: close\r\n");
        head.append("User-Agent: ").append(USER_AGENT).append("\r\n");
        head.append("Accept: */*\r\n");
        head.append("Accept-Encoding: identity\r\n");
        if (contentLength >= 0) {
            head.append("Content-Length: ").append(contentLength).append("\r\n");
        }
        if (headers != null) {
            Iterator<String> keys = headers.keys();
            while (keys.hasNext()) {
                String key = keys.next();
                String lower = key.toLowerCase(Locale.ROOT);
                if ("host".equals(lower) || "connection".equals(lower)
                        || "content-length".equals(lower) || "user-agent".equals(lower)) {
                    continue;
                }
                String value = headers.optString(key, null);
                if (value == null) continue;
                value = value.replace("\r", "").replace("\n", "");
                head.append(key).append(": ").append(value).append("\r\n");
            }
        }
        head.append("\r\n");
        out.write(head.toString().getBytes(StandardCharsets.ISO_8859_1));
    }

    private WebdavResponse readWebdavResponse(BufferedInputStream in, File downloadDir)
            throws IOException {
        String statusLine = readLine(in);
        if (statusLine == null || statusLine.isEmpty()) {
            throw new IOException("网盘没有返回响应");
        }
        String[] parts = statusLine.split(" ", 3);
        if (parts.length < 2) throw new IOException("网盘响应格式错误");
        int status;
        try {
            status = Integer.parseInt(parts[1].trim());
        } catch (NumberFormatException error) {
            throw new IOException("网盘响应状态码无效");
        }
        WebdavResponse response = new WebdavResponse();
        response.status = status;
        response.reason = parts.length > 2 ? parts[2] : "";

        String line;
        while ((line = readLine(in)) != null) {
            if (line.isEmpty()) break;
            int colon = line.indexOf(':');
            if (colon <= 0) continue;
            String key = line.substring(0, colon).trim().toLowerCase(Locale.ROOT);
            String value = line.substring(colon + 1).trim();
            String existing = response.headers.get(key);
            response.headers.put(key, existing == null ? value : existing + ", " + value);
        }

        String transfer = response.headers.get("transfer-encoding");
        boolean chunked = transfer != null
                && transfer.toLowerCase(Locale.ROOT).contains("chunked");
        long contentLength = -1;
        String lengthText = response.headers.get("content-length");
        if (lengthText != null) {
            try {
                contentLength = Long.parseLong(lengthText.trim());
            } catch (NumberFormatException ignored) {
                contentLength = -1;
            }
        }

        if (downloadDir != null && status >= 200 && status < 300) {
            File file = File.createTempFile("wd_", ".bin", downloadDir);
            FileOutputStream output = new FileOutputStream(file);
            try {
                copyResponseBody(in, output, chunked, contentLength, Long.MAX_VALUE);
            } finally {
                output.close();
            }
            response.file = file;
            response.fileSize = file.length();
        } else {
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            copyResponseBody(in, output, chunked, contentLength, WEBDAV_TEXT_LIMIT);
            response.body = output.toByteArray();
        }
        return response;
    }

    private void copyResponseBody(InputStream in, OutputStream out, boolean chunked,
                                  long contentLength, long limit) throws IOException {
        if (chunked) {
            long remaining = limit;
            while (true) {
                String line = readLine(in);
                if (line == null || line.isEmpty()) {
                    if (line == null) break;
                    continue;
                }
                int semi = line.indexOf(';');
                String sizeText = (semi >= 0 ? line.substring(0, semi) : line).trim();
                long size;
                try {
                    size = Long.parseLong(sizeText, 16);
                } catch (NumberFormatException error) {
                    throw new IOException("网盘返回的分块格式错误");
                }
                if (size == 0) {
                    String trailer;
                    while ((trailer = readLine(in)) != null && !trailer.isEmpty()) {
                        /* 忽略 trailer */
                    }
                    break;
                }
                long copied = copyExactly(in, out, size, remaining);
                remaining -= copied;
                readLine(in);
                if (remaining <= 0) break;
            }
            return;
        }

        if (contentLength >= 0) {
            copyExactly(in, out, contentLength, limit);
        } else {
            copyUntilEof(in, out, limit);
        }
    }

    private long copyExactly(InputStream in, OutputStream out, long length, long limit)
            throws IOException {
        byte[] buffer = new byte[16384];
        long remaining = length;
        long copied = 0;
        while (remaining > 0 && copied < limit) {
            int want = (int) Math.min(buffer.length, remaining);
            int read = in.read(buffer, 0, want);
            if (read < 0) break;
            int allowed = (int) Math.min(read, limit - copied);
            if (allowed > 0) {
                out.write(buffer, 0, allowed);
                copied += allowed;
            }
            remaining -= read;
        }
        return copied;
    }

    private void copyUntilEof(InputStream in, OutputStream out, long limit) throws IOException {
        byte[] buffer = new byte[16384];
        long copied = 0;
        while (copied < limit) {
            int want = (int) Math.min(buffer.length, limit - copied);
            int read = in.read(buffer, 0, want);
            if (read < 0) break;
            out.write(buffer, 0, read);
            copied += read;
        }
    }

    private String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        int value;
        boolean any = false;
        while ((value = in.read()) != -1) {
            any = true;
            if (value == '\n') break;
            if (value != '\r') buffer.write(value);
            if (buffer.size() > 16384) break;
        }
        if (!any && buffer.size() == 0) return null;
        return new String(buffer.toByteArray(), StandardCharsets.ISO_8859_1);
    }

    private boolean isRedirect(int status) {
        return status == 301 || status == 302 || status == 303 || status == 307 || status == 308;
    }

    private String webdavResponseResult(WebdavResponse response) {
        try {
            JSONObject result = new JSONObject();
            result.put("ok", true);
            result.put("status", response.status);
            result.put("reason", response.reason);
            if (response.file != null) {
                result.put("tempName", response.file.getName());
                result.put("size", response.fileSize);
            } else {
                result.put("bodyText", new String(response.body, StandardCharsets.UTF_8));
            }
            return result.toString();
        } catch (JSONException error) {
            return webdavErrorResult(error);
        }
    }

    private String okResult() {
        return "{\"ok\":true}";
    }

    private String webdavErrorResult(Exception error) {
        String message;
        if (error instanceof SSLException) {
            message = "HTTPS 证书校验失败，请使用有效证书或改用 http 地址";
        } else if (error instanceof UnknownHostException) {
            message = "找不到网盘服务器，请检查地址";
        } else if (error instanceof SocketTimeoutException) {
            message = "连接网盘超时，请检查网络";
        } else if (error instanceof ConnectException) {
            message = "无法连接网盘，请检查地址和端口";
        } else {
            message = error.getMessage();
            if (message == null || message.isEmpty()) {
                message = "网盘请求失败";
            }
        }
        try {
            JSONObject result = new JSONObject();
            result.put("ok", false);
            result.put("error", message);
            return result.toString();
        } catch (JSONException ignored) {
            return "{\"ok\":false,\"error\":\"网盘请求失败\"}";
        }
    }

    private void postWebdavResult(final String requestId, final String resultJson) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (webView == null) return;
                String script = "(function(){try{window.__focusboxWebdavResult&&window.__focusboxWebdavResult("
                        + JSONObject.quote(requestId == null ? "" : requestId)
                        + "," + JSONObject.quote(resultJson == null ? "{}" : resultJson)
                        + ");}catch(e){}})()";
                webView.evaluateJavascript(script, null);
            }
        });
    }

    /* ------------------------------------------------------------------ *
     * 通知权限、通知点击跳转与 GitHub 更新
     * ------------------------------------------------------------------ */

    private String linkFromIntent(Intent intent) {
        if (intent == null) return null;
        String link = intent.getStringExtra(Reminders.EXTRA_LINK);
        return link == null || link.trim().isEmpty() ? null : link.trim();
    }

    private void dispatchPendingLink() {
        if (webView == null || pendingLink == null) return;
        final String link = pendingLink;
        pendingLink = null;
        webView.evaluateJavascript(
                "(function(){try{location.hash=" + JSONObject.quote(link) + ";}catch(e){}})()",
                null);
    }

    private void requestNotificationPermissionInternal() {
        if (Build.VERSION.SDK_INT < 33) {
            notifyJs("window.__focusboxNotificationPermissionResult", "true");
            return;
        }
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                == PackageManager.PERMISSION_GRANTED) {
            notifyJs("window.__focusboxNotificationPermissionResult", "true");
            return;
        }
        requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS},
                REQUEST_NOTIFICATIONS);
    }

    /** 首次进入应用时询问一次通知权限，之后的提醒才能显示在系统通知栏。 */
    private void maybeRequestNotificationPermission() {
        if (Build.VERSION.SDK_INT < 33) return;
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                == PackageManager.PERMISSION_GRANTED) return;
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        if (prefs.getBoolean(PREF_NOTIFICATION_ASKED, false)) return;
        prefs.edit().putBoolean(PREF_NOTIFICATION_ASKED, true).apply();
        requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS},
                REQUEST_NOTIFICATIONS);
    }

    private void notifyJs(String functionName, String argument) {
        if (webView == null) return;
        webView.evaluateJavascript(
                "(function(){try{" + functionName + "&&" + functionName + "(" + argument
                        + ");}catch(e){}})()",
                null);
    }

    private void openNotificationSettingsInternal() {
        try {
            Intent intent = new Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, getPackageName());
            startActivity(intent);
        } catch (Exception error) {
            try {
                startActivity(new Intent(
                        android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.parse("package:" + getPackageName())));
            } catch (Exception ignored) {
                Toast.makeText(this, "请到系统设置中允许专注盒子发送通知", Toast.LENGTH_LONG).show();
            }
        }
    }

    private void openInstallPermissionSettings() {        if (Build.VERSION.SDK_INT < 26) return;
        try {
            Intent intent = new Intent(
                    android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getPackageName()));
            startActivity(intent);
        } catch (Exception error) {
            try {
                startActivity(new Intent(
                        android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES));
            } catch (Exception ignored) {
                Toast.makeText(this, "请到系统设置中允许安装未知应用", Toast.LENGTH_LONG).show();
            }
        }
    }

    private void launchUpdateInstaller(String fileName) {
        if (fileName == null || fileName.isEmpty()) return;
        Uri uri = UpdateFileProvider.uriFor(fileName);
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, "application/vnd.android.package-archive");
        intent.setClipData(android.content.ClipData.newRawUri("update", uri));
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            startActivity(intent);
        } catch (ActivityNotFoundException error) {
            Toast.makeText(this, "没有找到系统安装器", Toast.LENGTH_LONG).show();
        }
    }

    private void postUpdateProgress(final int percent, final long downloaded, final long total) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (webView == null) return;
                String script = "(function(){try{window.__focusboxUpdateProgress&&"
                        + "window.__focusboxUpdateProgress(" + percent + "," + downloaded + ","
                        + total + ");}catch(e){}})()";
                webView.evaluateJavascript(script, null);
            }
        });
    }

    private void postUpdateResult(final String resultJson) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (webView == null) return;
                String script = "(function(){try{window.__focusboxUpdateResult&&"
                        + "window.__focusboxUpdateResult("
                        + JSONObject.quote(resultJson == null ? "{}" : resultJson)
                        + ");}catch(e){}})()";
                webView.evaluateJavascript(script, null);
            }
        });
    }

    private void closeQuietly(Socket socket) {
        if (socket == null) return;
        try {
            socket.close();
        } catch (Exception ignored) {
        }
    }

    private View buildErrorView() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setBackgroundColor(Color.WHITE);
        box.setPadding(dp(32), dp(32), dp(32), dp(32));

        TextView title = new TextView(this);
        title.setText("加载失败");
        title.setTextSize(20);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setTextColor(Color.rgb(31, 35, 40));
        title.setGravity(Gravity.CENTER);
        box.addView(title);

        errorText = new TextView(this);
        errorText.setTextSize(14);
        errorText.setTextColor(Color.rgb(95, 102, 114));
        errorText.setGravity(Gravity.CENTER);
        errorText.setPadding(0, dp(12), 0, dp(24));
        box.addView(errorText, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT));

        Button retry = new Button(this);
        retry.setText("重试");
        retry.setAllCaps(false);
        retry.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (webView == null) return;
                errorShown = false;
                hideError();
                webView.loadUrl(APP_URL);
            }
        });
        box.addView(retry);

        return box;
    }

    private void showError(String message) {
        errorShown = true;
        if (errorText != null) errorText.setText(message);
        if (errorView != null) errorView.setVisibility(View.VISIBLE);
    }

    private void hideError() {
        if (errorView != null) errorView.setVisibility(View.GONE);
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    @Override
    public boolean onCreateOptionsMenu(Menu menu) {
        menu.add(Menu.NONE, MENU_REFRESH, 0, "刷新界面")
                .setShowAsAction(MenuItem.SHOW_AS_ACTION_NEVER);
        return true;
    }

    @Override
    public boolean onOptionsItemSelected(MenuItem item) {
        if (item.getItemId() == MENU_REFRESH) {
            if (webView != null) webView.loadUrl(APP_URL);
            return true;
        }
        return super.onOptionsItemSelected(item);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        String link = linkFromIntent(intent);
        if (link != null) {
            pendingLink = link;
            dispatchPendingLink();
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions,
                                           int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQUEST_AUDIO_PERMISSION) {
            PermissionRequest request = pendingAudioPermissionRequest;
            pendingAudioPermissionRequest = null;
            if (request == null) return;
            boolean granted = grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            if (granted) request.grant(request.getResources());
            else request.deny();
            return;
        }
        if (requestCode != REQUEST_NOTIFICATIONS) return;
        boolean granted = grantResults.length > 0
                && grantResults[0] == PackageManager.PERMISSION_GRANTED;
        notifyJs("window.__focusboxNotificationPermissionResult", String.valueOf(granted));
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);

        if (requestCode == REQUEST_SAVE_EXPORT) {
            String path = pendingSaveExportPath;
            pendingSaveExportPath = null;
            pendingSaveExportMime = null;
            if (path == null) return;
            File file = new File(path);
            boolean saved = false;
            if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                saved = copyFileToUri(file, data.getData());
            }
            //noinspection ResultOfMethodCallIgnored
            file.delete();
            Toast.makeText(this, saved ? "文件已保存到手机" : "已取消保存",
                    Toast.LENGTH_SHORT).show();
            return;
        }

        if (requestCode == REQUEST_FILE_CHOOSER) {
            if (filePathCallback == null) return;
            Uri[] results = null;
            if (resultCode == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    int count = data.getClipData().getItemCount();
                    List<Uri> uris = new ArrayList<>();
                    for (int i = 0; i < count; i++) {
                        uris.add(data.getClipData().getItemAt(i).getUri());
                    }
                    results = uris.toArray(new Uri[0]);
                } else if (data.getData() != null) {
                    results = new Uri[]{data.getData()};
                }
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
            return;
        }

        if (requestCode == REQUEST_CAPTURE_IMAGE || requestCode == REQUEST_CAPTURE_VIDEO) {
            String name = captureFileName;
            String kind = captureKind;
            captureFileName = null;
            captureKind = null;
            if (name == null) return;
            File file = new File(CaptureFileProvider.captureDir(this), name);
            if (resultCode != RESULT_OK) {
                //noinspection ResultOfMethodCallIgnored
                file.delete();
                notifyCaptureResult(kind, null, null, null);
                return;
            }
            // 少数相机应用忽略 EXTRA_OUTPUT，改为通过返回的 data URI 读取。
            if ((!file.isFile() || file.length() == 0) && data != null && data.getData() != null) {
                copyUriToFile(data.getData(), file);
            }
            if (!file.isFile() || file.length() == 0) {
                //noinspection ResultOfMethodCallIgnored
                file.delete();
                notifyCaptureResult(kind, null, null, "拍摄没有生成文件，请重试");
                return;
            }
            if (file.length() > MAX_CAPTURE_BYTES) {
                //noinspection ResultOfMethodCallIgnored
                file.delete();
                notifyCaptureResult(kind, null, null, "拍摄文件超过 1GB，请换一段视频");
                return;
            }
            notifyCaptureResult(kind, name, mimeFor(name), null);
            return;
        }
    }

    @Override
    public void onBackPressed() {
        if (webView == null) {
            super.onBackPressed();
            return;
        }
        // 优先交给网页关闭最上层弹出的浮层（对话框、编辑页、图片灯箱等），
        // 没有浮层时才执行历史后退或退出。
        webView.evaluateJavascript(
                "(function(){try{return window.__focusboxHandleBack?window.__focusboxHandleBack():false;}catch(e){return false;}})()",
                new ValueCallback<String>() {
                    @Override
                    public void onReceiveValue(String value) {
                        if ("true".equals(value)) return;
                        if (webView != null && webView.canGoBack()) {
                            webView.goBack();
                        } else {
                            finish();
                        }
                    }
                });
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (webView != null) webView.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
    }

    @Override
    protected void onDestroy() {
        if (filePathCallback != null) {
            filePathCallback.onReceiveValue(null);
            filePathCallback = null;
        }
        if (pendingAudioPermissionRequest != null) {
            try {
                pendingAudioPermissionRequest.deny();
            } catch (Exception ignored) {
            }
            pendingAudioPermissionRequest = null;
        }
        for (ExportTask task : exportTasks.values()) {
            try {
                synchronized (task) {
                    if (!task.finished) {
                        task.out.close();
                        task.finished = true;
                    }
                }
            } catch (Exception ignored) {
            }
            //noinspection ResultOfMethodCallIgnored
            task.file.delete();
        }
        exportTasks.clear();
        destroyWebView();
        super.onDestroy();
    }
}
