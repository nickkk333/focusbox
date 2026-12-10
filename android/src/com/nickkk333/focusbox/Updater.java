package com.nickkk333.focusbox;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * 从 GitHub Releases 检查并下载新版本 APK。
 *
 * 应用不依赖应用商店：发布时把签名一致的 APK 上传到 GitHub Release，
 * 这里通过 Releases API 读取最新版本，下载后交给系统安装器覆盖升级。
 * 数据保存在 WebView localStorage 中，覆盖安装不会丢失。
 */
final class Updater {

    static final String RELEASES_API =
            "https://api.github.com/repos/nickkk333/focusbox/releases/latest";
    private static final String USER_AGENT = "FocusBoxAndroid-Updater";
    private static final String PACKAGE_NAME = "com.nickkk333.focusbox";
    private static final int CONNECT_TIMEOUT = 20000;
    private static final int READ_TIMEOUT = 60000;

    interface Progress {
        void onProgress(int percent, long downloaded, long total);
    }

    private Updater() {
    }

    static File updateDir(Context context) {
        File dir = new File(context.getCacheDir(), "updates");
        if (!dir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
        }
        return dir;
    }

    static int currentVersionCode(Context context) {
        try {
            PackageInfo info = context.getPackageManager()
                    .getPackageInfo(context.getPackageName(), 0);
            return info.versionCode;
        } catch (Exception ignored) {
            return 0;
        }
    }

    static String currentVersionName(Context context) {
        try {
            PackageInfo info = context.getPackageManager()
                    .getPackageInfo(context.getPackageName(), 0);
            return info.versionName == null ? "" : info.versionName;
        } catch (Exception ignored) {
            return "";
        }
    }

    /** 查询最新 Release，返回给网页层展示的结果。 */
    static String check(Context context) {
        HttpURLConnection connection = null;
        try {
            connection = open(RELEASES_API);
            connection.setRequestProperty("Accept", "application/vnd.github+json");
            int status = connection.getResponseCode();
            if (status != 200) {
                return error("GitHub 返回 HTTP " + status);
            }
            String body = readText(connection.getInputStream());
            JSONObject release = new JSONObject(body);
            String tag = release.optString("tag_name", "").trim();
            String latestVersion = normalizeVersion(tag.startsWith("v") ? tag.substring(1) : tag);
            if (latestVersion.isEmpty()) return error("无法识别新版本号");

            JSONArray assets = release.optJSONArray("assets");
            JSONObject apk = pickApk(assets);
            if (apk == null) {
                return error("最新版本还没有提供 APK 安装包");
            }
            String url = apk.optString("browser_download_url", "");
            if (!url.startsWith("https://")) return error("安装包地址无效");

            String current = currentVersionName(context);
            boolean available = compareVersions(latestVersion, current) > 0;
            JSONObject result = new JSONObject();
            result.put("ok", true);
            result.put("available", available);
            result.put("currentVersion", current);
            result.put("latestVersion", latestVersion);
            result.put("tag", tag);
            result.put("notes", release.optString("body", ""));
            result.put("url", url);
            result.put("assetName", apk.optString("name", ""));
            result.put("size", apk.optLong("size", 0L));
            result.put("publishedAt", release.optString("published_at", ""));
            return result.toString();
        } catch (Exception error) {
            return error(friendly(error));
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    /**
     * 下载并校验 APK，成功返回本地文件名；调用方随后用系统安装器打开它。
     */
    static String download(Context context, String url, String expectedVersion, Progress progress) {
        if (url == null || !url.startsWith("https://")) {
            return error("安装包地址无效");
        }
        HttpURLConnection connection = null;
        File target = new File(updateDir(context), "focusbox-update.apk");
        try {
            connection = open(url);
            connection.setRequestProperty("Accept", "application/octet-stream");
            int status = connection.getResponseCode();
            if (status != 200) return error("下载安装包失败（HTTP " + status + "）");

            long total = connection.getContentLengthLong();
            //noinspection ResultOfMethodCallIgnored
            target.delete();
            InputStream input = new BufferedInputStream(connection.getInputStream());
            BufferedOutputStream output = new BufferedOutputStream(new FileOutputStream(target));
            byte[] buffer = new byte[64 * 1024];
            long downloaded = 0;
            int read;
            long lastReport = 0;
            try {
                while ((read = input.read(buffer)) != -1) {
                    output.write(buffer, 0, read);
                    downloaded += read;
                    if (progress != null && downloaded - lastReport >= 256 * 1024) {
                        lastReport = downloaded;
                        int percent = total > 0
                                ? (int) Math.min(100, downloaded * 100 / total)
                                : -1;
                        progress.onProgress(percent, downloaded, total);
                    }
                }
            } finally {
                try { output.flush(); } catch (Exception ignored) { }
                try { output.close(); } catch (Exception ignored) { }
                try { input.close(); } catch (Exception ignored) { }
            }

            if (!target.isFile() || target.length() < 1024) {
                //noinspection ResultOfMethodCallIgnored
                target.delete();
                return error("下载的安装包不完整");
            }

            PackageInfo archive = context.getPackageManager()
                    .getPackageArchiveInfo(target.getAbsolutePath(), 0);
            if (archive == null || !PACKAGE_NAME.equals(archive.packageName)) {
                //noinspection ResultOfMethodCallIgnored
                target.delete();
                return error("安装包校验失败，请稍后重试");
            }
            if (archive.versionCode <= currentVersionCode(context)) {
                //noinspection ResultOfMethodCallIgnored
                target.delete();
                return error("安装包版本不高于当前版本");
            }
            if (expectedVersion != null && !expectedVersion.isEmpty()
                    && archive.versionName != null
                    && compareVersions(archive.versionName, expectedVersion) < 0) {
                //noinspection ResultOfMethodCallIgnored
                target.delete();
                return error("安装包版本信息不一致");
            }

            JSONObject result = new JSONObject();
            result.put("ok", true);
            result.put("fileName", target.getName());
            result.put("versionName", archive.versionName == null ? "" : archive.versionName);
            result.put("versionCode", archive.versionCode);
            return result.toString();
        } catch (Exception error) {
            return error(friendly(error));
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    static boolean canInstall(Context context) {
        if (android.os.Build.VERSION.SDK_INT >= 26) {
            return context.getPackageManager().canRequestPackageInstalls();
        }
        return true;
    }

    private static HttpURLConnection open(String url) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        connection.setConnectTimeout(CONNECT_TIMEOUT);
        connection.setReadTimeout(READ_TIMEOUT);
        connection.setInstanceFollowRedirects(true);
        connection.setRequestProperty("User-Agent", USER_AGENT);
        return connection;
    }

    private static JSONObject pickApk(JSONArray assets) {
        if (assets == null) return null;
        JSONObject fallback = null;
        for (int index = 0; index < assets.length(); index += 1) {
            JSONObject asset = assets.optJSONObject(index);
            if (asset == null) continue;
            String name = asset.optString("name", "");
            if (!name.toLowerCase().endsWith(".apk")) continue;
            if (name.startsWith("focusbox-android-")) return asset;
            if (fallback == null) fallback = asset;
        }
        return fallback;
    }

    private static String normalizeVersion(String value) {
        if (value == null) return "";
        String text = value.trim();
        if (text.startsWith("v") || text.startsWith("V")) text = text.substring(1);
        return text.matches("\\d+(\\.\\d+){1,3}") ? text : "";
    }

    /** 依次比较 1.10.0 与 1.9.3 这类版本号。 */
    static int compareVersions(String left, String right) {
        String[] a = String.valueOf(left == null ? "" : left).trim()
                .replaceAll("^[vV]", "").split("[^0-9]+");
        String[] b = String.valueOf(right == null ? "" : right).trim()
                .replaceAll("^[vV]", "").split("[^0-9]+");
        int count = Math.max(a.length, b.length);
        for (int index = 0; index < count; index += 1) {
            int x = index < a.length ? parseInt(a[index]) : 0;
            int y = index < b.length ? parseInt(b[index]) : 0;
            if (x != y) return x > y ? 1 : -1;
        }
        return 0;
    }

    private static int parseInt(String value) {
        try {
            return Integer.parseInt(value);
        } catch (Exception ignored) {
            return 0;
        }
    }

    private static String readText(InputStream input) throws Exception {
        try {
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int read;
            while ((read = input.read(buffer)) != -1) out.write(buffer, 0, read);
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        } finally {
            try { input.close(); } catch (Exception ignored) { }
        }
    }

    private static String friendly(Exception error) {
        String message = error == null ? null : error.getMessage();
        if (error instanceof java.net.UnknownHostException
                || error instanceof java.net.ConnectException
                || error instanceof java.net.SocketTimeoutException) {
            return "无法连接 GitHub，请检查网络后重试";
        }
        if (message == null || message.trim().isEmpty()) message = "网络请求失败";
        return message;
    }

    private static String error(String message) {
        try {
            JSONObject result = new JSONObject();
            result.put("ok", false);
            result.put("error", message == null ? "网络请求失败" : message);
            return result.toString();
        } catch (Exception ignored) {
            return "{\"ok\":false,\"error\":\"网络请求失败\"}";
        }
    }
}
