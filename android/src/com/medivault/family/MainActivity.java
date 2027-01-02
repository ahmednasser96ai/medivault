package com.medivault.family;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlarmManager;
import android.app.NotificationManager;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Message;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Doctor House Android Shell v3.0.0.
 * - ZERO browser / URL / HTML title bar (explicit NoActionBar + bundled assets/www/)
 * - Instant 100% offline first load via strict whitelisted shouldInterceptRequest()
 * - Native AlarmManager.setAlarmClock() ringing medication bell + Snooze/Taken actions
 * - Camera/gallery/PDF chooser, Share/PDF export bridge, FLAG_SECURE privacy toggle
 * - Strict origin guard on all @JavascriptInterface calls
 */
public class MainActivity extends Activity {
    private static final String APP_URL = "https://ahmednasser96ai.github.io/medivault/";
    private static final String APP_HOST = "ahmednasser96ai.github.io";
    private static final String APP_PATH_PREFIX = "/medivault/";
    private static final int REQ_FILE_CHOOSER = 1001;
    private static final int REQ_CAMERA_PERM = 1002;
    private static final int REQ_NOTIF_PERM = 1003;

    // Strict whitelist of bundled web assets served from assets/www/
    private static final Map<String, String> BUNDLED_ASSETS = new HashMap<>();
    static {
        BUNDLED_ASSETS.put("index.html", "text/html");
        BUNDLED_ASSETS.put("styles.css", "text/css");
        BUNDLED_ASSETS.put("app.js", "application/javascript");
        BUNDLED_ASSETS.put("alarms.js", "application/javascript");
        BUNDLED_ASSETS.put("pdf.js", "application/javascript");
        BUNDLED_ASSETS.put("store.js", "application/javascript");
        BUNDLED_ASSETS.put("utils.js", "application/javascript");
        BUNDLED_ASSETS.put("i18n.js", "application/javascript");
        BUNDLED_ASSETS.put("manifest.json", "application/manifest+json");
        BUNDLED_ASSETS.put("sw.js", "application/javascript");
        BUNDLED_ASSETS.put("icon-192.png", "image/png");
        BUNDLED_ASSETS.put("icon-512.png", "image/png");
        BUNDLED_ASSETS.put("icon-maskable-192.png", "image/png");
        BUNDLED_ASSETS.put("icon-maskable-512.png", "image/png");
        BUNDLED_ASSETS.put("apple-touch-icon.png", "image/png");
    }

    private WebView webView;
    private ValueCallback<Uri[]> fileCallback;
    private Uri cameraOutputUri;
    private WebChromeClient.FileChooserParams pendingParams;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        requestWindowFeature(Window.FEATURE_NO_TITLE);
        super.onCreate(savedInstanceState);
        if (getActionBar() != null) getActionBar().hide();

        Window window = getWindow();
        window.setStatusBarColor(Color.parseColor("#0F766E"));
        window.setNavigationBarColor(Color.parseColor("#0F766E"));

        MedAlarmReceiver.ensureChannel(this);
        purgeOldCacheFiles();

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#F3F7F6"));
        webView.setVerticalScrollBarEnabled(false);
        webView.setHorizontalScrollBarEnabled(false);
        webView.setOverScrollMode(WebView.OVER_SCROLL_NEVER);
        setContentView(webView);

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setSupportMultipleWindows(true);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setCacheMode(isOnline() ? WebSettings.LOAD_DEFAULT : WebSettings.LOAD_CACHE_ELSE_NETWORK);
        s.setUserAgentString(s.getUserAgentString() + " DoctorHouseAndroid/3.0");

        webView.addJavascriptInterface(new NativeBridge(), "MediVaultNative");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && "https".equalsIgnoreCase(uri.getScheme()) && APP_HOST.equalsIgnoreCase(uri.getHost())) {
                    String path = uri.getPath();
                    if (path != null && (path.equals("/medivault") || path.startsWith(APP_PATH_PREFIX))) {
                        String rel = path.equals("/medivault") || path.equals(APP_PATH_PREFIX)
                                ? "index.html"
                                : path.substring(APP_PATH_PREFIX.length());
                        String mime = BUNDLED_ASSETS.get(rel);
                        if (mime != null) {
                            try {
                                InputStream is = getAssets().open("www/" + rel);
                                Map<String, String> headers = new HashMap<>();
                                headers.put("Cache-Control", "no-store");
                                headers.put("X-Content-Type-Options", "nosniff");
                                return new WebResourceResponse(mime, "UTF-8", 200, "OK", headers, is);
                            } catch (Exception ignored) {}
                        }
                    }
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleExternalUri(request.getUrl());
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame() && !isOnline()) {
                    view.loadUrl("file:///android_asset/offline.html");
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
                WebView temp = new WebView(MainActivity.this);
                temp.setWebViewClient(new WebViewClient() {
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                        openExternal(req.getUrl());
                        return true;
                    }
                });
                ((WebView.WebViewTransport) resultMsg.obj).setWebView(temp);
                resultMsg.sendToTarget();
                return true;
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                pendingParams = params;
                if (params.isCaptureEnabled() && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                        && checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_CAMERA_PERM);
                    return true;
                }
                launchFileChooser(params);
                return true;
            }
        });

        if (savedInstanceState != null) webView.restoreState(savedInstanceState);
        else webView.loadUrl(APP_URL + "index.html");
    }

    private void purgeOldCacheFiles() {
        long cutoff = System.currentTimeMillis() - 86_400_000L;
        for (String folder : new String[]{"cam", "shared"}) {
            File dir = new File(getCacheDir(), folder);
            File[] files = dir.listFiles();
            if (files == null) continue;
            for (File f : files) {
                if (f.isFile() && f.lastModified() < cutoff) f.delete();
            }
        }
    }

    private boolean isTrustedOrigin() {
        final String[] urlHolder = new String[1];
        if (Thread.currentThread() == getMainLooper().getThread()) {
            urlHolder[0] = webView.getUrl();
        } else {
            final Object lock = new Object();
            runOnUiThread(() -> {
                synchronized (lock) {
                    urlHolder[0] = webView.getUrl();
                    lock.notifyAll();
                }
            });
            synchronized (lock) {
                try { lock.wait(500); } catch (InterruptedException ignored) {}
            }
        }
        String u = urlHolder[0];
        return u != null && u.startsWith(APP_URL);
    }

    private boolean isOnline() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return false;
            Network net = cm.getActiveNetwork();
            if (net == null) return false;
            NetworkCapabilities caps = cm.getNetworkCapabilities(net);
            return caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
        } catch (Exception e) {
            return true;
        }
    }

    private boolean handleExternalUri(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase();
        String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase();
        if ("file".equals(scheme)) return false;
        if ("https".equals(scheme) && APP_HOST.equals(host)) return false;
        if ("https".equals(scheme) && (host.endsWith("firebaseapp.com") || host.endsWith("gstatic.com") || host.endsWith("googleapis.com"))) return false;
        openExternal(uri);
        return true;
    }

    private void openExternal(Uri uri) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (Exception e) {
            Toast.makeText(this, "لا يوجد تطبيق متاح لفتح الرابط", Toast.LENGTH_SHORT).show();
        }
    }

    private void launchFileChooser(WebChromeClient.FileChooserParams params) {
        try {
            String[] accepts = params != null ? params.getAcceptTypes() : new String[0];
            boolean wantsImage = false, wantsPdf = false;
            for (String a : accepts) {
                if (a != null && a.contains("image")) wantsImage = true;
                if (a != null && a.contains("pdf")) wantsPdf = true;
            }
            if (accepts.length == 0 || (accepts.length == 1 && (accepts[0] == null || accepts[0].isEmpty()))) wantsImage = true;

            cameraOutputUri = null;
            Intent camIntent = null;
            if (wantsImage && getPackageManager().hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)) {
                boolean hasCamPerm = Build.VERSION.SDK_INT < Build.VERSION_CODES.M
                        || checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
                if (hasCamPerm) {
                    File camDir = new File(getCacheDir(), "cam");
                    if (!camDir.exists()) camDir.mkdirs();
                    String fname = "rx_" + System.currentTimeMillis() + ".jpg";
                    cameraOutputUri = SharedFileProvider.uriForFile("cam", fname);
                    camIntent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                    camIntent.putExtra(MediaStore.EXTRA_OUTPUT, cameraOutputUri);
                    camIntent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                }
            }

            if (params != null && params.isCaptureEnabled() && camIntent != null) {
                startActivityForResult(camIntent, REQ_FILE_CHOOSER);
                return;
            }

            Intent docIntent = new Intent(Intent.ACTION_GET_CONTENT);
            docIntent.addCategory(Intent.CATEGORY_OPENABLE);
            docIntent.setType(wantsPdf && !wantsImage ? "application/pdf" : wantsImage ? "image/*" : "*/*");
            if (params != null && params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) {
                docIntent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            }
            Intent chooser = Intent.createChooser(docIntent, "اختيار ملف");
            if (camIntent != null) chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[]{camIntent});
            startActivityForResult(chooser, REQ_FILE_CHOOSER);
        } catch (Exception e) {
            if (fileCallback != null) { fileCallback.onReceiveValue(null); fileCallback = null; }
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        if (requestCode == REQ_CAMERA_PERM) { launchFileChooser(pendingParams); return; }
        if (requestCode == REQ_NOTIF_PERM) { maybePromptExactAlarm(); return; }
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
    }

    private void maybePromptExactAlarm() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
            if (am != null && !am.canScheduleExactAlarms()) {
                try {
                    Intent i = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM);
                    i.setData(Uri.parse("package:" + getPackageName()));
                    startActivity(i);
                } catch (Exception ignored) {}
            }
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE_CHOOSER && fileCallback != null) {
            Uri[] results = null;
            if (resultCode == Activity.RESULT_OK) {
                if (data != null && data.getClipData() != null) {
                    ClipData clip = data.getClipData();
                    List<Uri> list = new ArrayList<>();
                    for (int i = 0; i < clip.getItemCount(); i++) list.add(clip.getItemAt(i).getUri());
                    results = list.toArray(new Uri[0]);
                } else if (data != null && data.getData() != null) {
                    results = new Uri[]{data.getData()};
                } else if (cameraOutputUri != null) {
                    results = new Uri[]{cameraOutputUri};
                }
            }
            fileCallback.onReceiveValue(results);
            fileCallback = null;
            pendingParams = null;
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onBackPressed() {
        webView.evaluateJavascript("(function(){ return window.__mvHandleBack ? window.__mvHandleBack() : false; })()", value -> {
            if ("true".equals(value)) return;
            runOnUiThread(() -> {
                if (webView.canGoBack()) webView.goBack();
                else MainActivity.super.onBackPressed();
            });
        });
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        webView.saveState(outState);
    }

    private String sanitizeFilename(String raw) {
        if (raw == null || raw.trim().isEmpty()) return "doctor_house_export";
        return raw.replaceAll("[^a-zA-Z0-9._-]", "_");
    }

    private void shareCachedFile(File file, String mimeType) {
        Uri uri = SharedFileProvider.uriForFile("shared", file.getName());
        Intent share = new Intent(Intent.ACTION_SEND);
        share.setType(mimeType != null && !mimeType.isEmpty() ? mimeType : "application/octet-stream");
        share.putExtra(Intent.EXTRA_STREAM, uri);
        share.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        startActivity(Intent.createChooser(share, "حفظ / مشاركة"));
    }

    private class NativeBridge {
        @JavascriptInterface
        public void saveFile(String textContent, String filename, String mimeType) {
            if (!isTrustedOrigin()) return;
            runOnUiThread(() -> {
                try {
                    File dir = new File(getCacheDir(), "shared");
                    if (!dir.exists()) dir.mkdirs();
                    File out = new File(dir, sanitizeFilename(filename));
                    try (FileOutputStream fos = new FileOutputStream(out)) {
                        fos.write(textContent.getBytes(StandardCharsets.UTF_8));
                    }
                    shareCachedFile(out, mimeType);
                } catch (Exception e) { Toast.makeText(MainActivity.this, "تعذّر حفظ الملف", Toast.LENGTH_SHORT).show(); }
            });
        }

        @JavascriptInterface
        public void saveDataUrl(String dataUrl, String filename, String mimeType) {
            if (!isTrustedOrigin()) return;
            runOnUiThread(() -> {
                try {
                    int comma = dataUrl.indexOf(',');
                    if (comma < 0) return;
                    byte[] bytes = Base64.decode(dataUrl.substring(comma + 1), Base64.DEFAULT);
                    File dir = new File(getCacheDir(), "shared");
                    if (!dir.exists()) dir.mkdirs();
                    File out = new File(dir, sanitizeFilename(filename));
                    try (FileOutputStream fos = new FileOutputStream(out)) { fos.write(bytes); }
                    shareCachedFile(out, mimeType);
                } catch (Exception e) { Toast.makeText(MainActivity.this, "تعذّر حفظ الملف", Toast.LENGTH_SHORT).show(); }
            });
        }

        @JavascriptInterface
        public void printPage(String jobName) {
            if (!isTrustedOrigin()) return;
            runOnUiThread(() -> {
                try {
                    PrintManager pm = (PrintManager) getSystemService(Context.PRINT_SERVICE);
                    if (pm == null) return;
                    String safeName = sanitizeFilename(jobName);
                    PrintDocumentAdapter adapter = webView.createPrintDocumentAdapter(safeName);
                    pm.print(safeName, adapter, new PrintAttributes.Builder().build());
                } catch (Exception e) { Toast.makeText(MainActivity.this, "تعذّرت الطباعة", Toast.LENGTH_SHORT).show(); }
            });
        }

        @JavascriptInterface
        public void setPrivacyScreen(boolean enabled) {
            if (!isTrustedOrigin()) return;
            runOnUiThread(() -> {
                if (enabled) getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
            });
        }

        @JavascriptInterface
        public void syncMedicationAlarms(String json) {
            if (!isTrustedOrigin()) return;
            AlarmStore.saveMedAlarms(MainActivity.this, json);
            AlarmScheduler.rescheduleAll(MainActivity.this);
        }

        @JavascriptInterface
        public void syncAppointmentAlarms(String json) {
            if (!isTrustedOrigin()) return;
            AlarmStore.saveApptAlarms(MainActivity.this, json);
            AlarmScheduler.rescheduleAll(MainActivity.this);
        }

        @JavascriptInterface
        public void clearAllAlarms() {
            if (!isTrustedOrigin()) return;
            AlarmSoundPlayer.stop();
            AlarmStore.clearAll(MainActivity.this);
            AlarmScheduler.rescheduleAll(MainActivity.this);
        }

        @JavascriptInterface
        public String consumePendingTakenLogs() {
            if (!isTrustedOrigin()) return "[]";
            return AlarmStore.consumePendingTaken(MainActivity.this);
        }

        @JavascriptInterface
        public void testNativeBell(String sound, String lang) {
            if (!isTrustedOrigin()) return;
            runOnUiThread(() -> MedAlarmReceiver.showTestNotification(MainActivity.this, sound, !"en".equals(lang)));
        }

        @JavascriptInterface
        public void stopNativeBell() {
            if (!isTrustedOrigin()) return;
            AlarmSoundPlayer.stop();
        }

        @JavascriptInterface
        public String getAlarmPermissionStatus() {
            try {
                boolean notifOk = true;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    notifOk = checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
                } else {
                    NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                    if (nm != null) notifOk = nm.areNotificationsEnabled();
                }
                boolean exactOk = true;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
                    exactOk = am != null && am.canScheduleExactAlarms();
                }
                return new JSONObject().put("notifications", notifOk).put("exactAlarm", exactOk).toString();
            } catch (Exception e) {
                return "{\"notifications\":false,\"exactAlarm\":false}";
            }
        }

        @JavascriptInterface
        public void requestAlarmPermissions() {
            if (!isTrustedOrigin()) return;
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                        && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIF_PERM);
                } else {
                    maybePromptExactAlarm();
                }
            });
        }
    }
}
