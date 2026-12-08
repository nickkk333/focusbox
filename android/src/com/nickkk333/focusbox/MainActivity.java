package com.nickkk333.focusbox;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.ResolveInfo;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.provider.MediaStore;
import android.text.TextUtils;
import android.util.Log;
import android.view.Gravity;
import android.view.Menu;
import android.view.MenuItem;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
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

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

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
    private static final int REQUEST_SAVE_EXPORT = 1002;
    private static final int REQUEST_CAPTURE_IMAGE = 1003;
    private static final int REQUEST_CAPTURE_VIDEO = 1004;
    private static final int MENU_REFRESH = 1;
    private static final long MAX_CAPTURE_BYTES = 50L * 1024 * 1024;

    // 仅本地调试时改为 true，正式 APK 保持 false。
    private static final boolean WEBVIEW_DEBUG = false;

    private WebView webView;
    private ProgressBar progressBar;
    private View errorView;
    private TextView errorText;
    private boolean errorShown = false;

    private ValueCallback<Uri[]> filePathCallback;
    private String pendingExportContent;
    private String pendingExportName;
    private String captureFileName;
    private String captureKind;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        WebView.setWebContentsDebuggingEnabled(WEBVIEW_DEBUG);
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
        settings.setUserAgentString(settings.getUserAgentString() + " FocusBoxAndroid/1.1.2");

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
        });

        webView.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent,
                                        String contentDisposition, String mimeType,
                                        long contentLength) {
                if (url != null && url.startsWith(APP_ORIGIN)) {
                    // 兜底：没有命中桥接层的导出链接，改为在页面内取数并交给原生保存
                    requestExportThroughBridge();
                    return;
                }
                Toast.makeText(MainActivity.this,
                        "暂不支持此下载方式", Toast.LENGTH_SHORT).show();
            }
        });
    }

    private void requestExportThroughBridge() {
        if (webView == null) return;
        String script = "(function(){fetch('/api/data/export').then(function(r){"
                + "if(!r.ok)throw new Error('HTTP '+r.status);return r.text();"
                + "}).then(function(t){var d=new Date().toISOString().slice(0,10);"
                + "FocusBoxNative.saveText(JSON.stringify({filename:'focusbox-backup-'+d+'.json',content:t}));"
                + "}).catch(function(){FocusBoxNative.toast('导出失败，请稍后重试');});})()";
        webView.evaluateJavascript(script, null);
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

        /** 前端导出备份：把 JSON 文本交给系统「保存到」对话框。 */
        @JavascriptInterface
        public void saveText(final String payload) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        JSONObject o = new JSONObject(payload);
                        pendingExportContent = o.optString("content", "");
                        pendingExportName = o.optString("filename", "focusbox-backup.json");
                        openSaveDialog(pendingExportName, "application/json");
                    } catch (JSONException e) {
                        Toast.makeText(MainActivity.this,
                                "导出数据格式异常", Toast.LENGTH_SHORT).show();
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
            intent.putExtra(MediaStore.EXTRA_VIDEO_QUALITY, 0);
            intent.putExtra(MediaStore.EXTRA_DURATION_LIMIT, 90);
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

    private void openSaveDialog(String fileName, String mimeType) {
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(TextUtils.isEmpty(mimeType) ? "application/json" : mimeType);
        intent.putExtra(Intent.EXTRA_TITLE, fileName);
        try {
            startActivityForResult(intent, REQUEST_SAVE_EXPORT);
        } catch (ActivityNotFoundException e) {
            pendingExportContent = null;
            Toast.makeText(this, "无法打开保存对话框", Toast.LENGTH_SHORT).show();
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
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);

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
                notifyCaptureResult(kind, null, null, "拍摄文件超过 50MB，请拍短一点");
                return;
            }
            notifyCaptureResult(kind, name, mimeFor(name), null);
            return;
        }

        if (requestCode == REQUEST_SAVE_EXPORT) {
            if (resultCode == RESULT_OK && data != null && data.getData() != null
                    && pendingExportContent != null) {
                writeExport(data.getData(), pendingExportContent);
            }
            pendingExportContent = null;
        }
    }

    /** 桥接层导出的 JSON 文本直接写入用户选择的文件。 */
    private void writeExport(final Uri target, final String content) {
        new Thread(new Runnable() {
            @Override
            public void run() {
                boolean ok = false;
                OutputStream output = null;
                try {
                    output = getContentResolver().openOutputStream(target, "w");
                    if (output == null) throw new IllegalStateException("无法打开目标文件");
                    output.write(content.getBytes(StandardCharsets.UTF_8));
                    output.flush();
                    ok = true;
                } catch (Exception e) {
                    Log.w("FocusBoxAndroid", "write export failed", e);
                } finally {
                    if (output != null) {
                        try { output.close(); } catch (Exception ignored) { }
                    }
                }
                final boolean success = ok;
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        Toast.makeText(MainActivity.this,
                                success ? "已导出到所选位置" : "导出失败",
                                Toast.LENGTH_SHORT).show();
                    }
                });
            }
        }).start();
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
        destroyWebView();
        super.onDestroy();
    }
}
