package studio.mbrew.thebench;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ContentValues;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Map;

/**
 * The Bench Android app.
 *
 * The game itself is the live website, so every server update reaches the app instantly
 * (and the site's own "new version" pop-up still works). This shell only adds:
 *  - a full-screen game view that keeps the screen on
 *  - saving pictures to the gallery and the Android share sheet
 *  - the back button closing menus inside the game
 *  - self-updating the app itself from GitHub Releases, with a pop-up
 */
public class MainActivity extends Activity {

    // Offline edition: the whole game ships inside the app (assets/game) and is served to the page from this
    // made-up address, so it behaves like a normal website without ever touching the network.
    private static final String OFF_HOST = "appassets.androidplatform.net";
    private static final String OFF_TAG = "offline-v";
    private static String startUrl() { return BuildConfig.OFFLINE ? "https://" + OFF_HOST + "/index.html" : BuildConfig.GAME_URL; }

    private static final int REQ_FILE = 41;
    private static final int REQ_STORAGE = 42;
    private static final long AUTO_CHECK_EVERY_MS = 30L * 60L * 1000L; // re-check after 30 min away

    private WebView web;
    private ValueCallback<Uri[]> fileCallback;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private SharedPreferences prefs;

    private boolean updateDialogOpen = false;
    private boolean downloading = false;
    private File pendingApk = null;        // downloaded, waiting for "install unknown apps" permission
    private long lastCheck = 0;

    // ------------------------------------------------------------------ lifecycle

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences("bench", MODE_PRIVATE);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#0c0c0d"));
        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#0c0c0d"));
        root.addView(web, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);
        goImmersive();

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setTextZoom(100); // system font size must not break the game's layout
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setAllowFileAccess(false);
        s.setUserAgentString(s.getUserAgentString() + " TheBenchApp/" + BuildConfig.VERSION_NAME);

        web.addJavascriptInterface(new Bridge(), "BenchApp");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());

        String start = startUrl();
        Uri link = getIntent() != null ? getIntent().getData() : null;
        if (isOurs(link)) start = link.toString();

        if (savedInstanceState != null) web.restoreState(savedInstanceState);
        else web.loadUrl(start);

        ui.postDelayed(() -> checkForUpdate(false), 4000);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        Uri link = intent.getData();
        if (web != null && isOurs(link)) web.loadUrl(link.toString());
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web == null) return;
        web.onResume();
        goImmersive();
        // came back from the "install unknown apps" settings screen
        if (pendingApk != null && canInstall()) {
            File apk = pendingApk;
            pendingApk = null;
            install(apk);
        } else if (lastCheck > 0 && System.currentTimeMillis() - lastCheck > AUTO_CHECK_EVERY_MS) {
            checkForUpdate(false);
        }
    }

    @Override
    protected void onPause() {
        if (web != null) web.onPause();
        super.onPause();
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        if (web != null) web.saveState(out);
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) goImmersive();
    }

    private void goImmersive() {
        WindowInsetsControllerCompat c =
                WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        c.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        c.hide(WindowInsetsCompat.Type.systemBars());
    }

    /** Back button: let the game close its open menu first; otherwise go back / leave. */
    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        if (web == null) {
            super.onBackPressed();
            return;
        }
        web.evaluateJavascript("(function(){try{return !!(window.benchBack&&window.benchBack())}catch(e){return false}})()",
                result -> {
                    if ("true".equals(result)) return;
                    if (web != null && web.canGoBack()) web.goBack();
                    else moveTaskToBack(true);
                });
    }

    private boolean isOurs(Uri u) {
        if (u == null || u.getHost() == null) return false;
        String gameHost = Uri.parse(startUrl()).getHost();
        return u.getHost().equalsIgnoreCase(gameHost);
    }

    private void toast(String msg) {
        ui.post(() -> Toast.makeText(this, msg, Toast.LENGTH_SHORT).show());
    }

    // ------------------------------------------------------------------ web view clients

    private class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
            Uri u = req.getUrl();
            String scheme = u.getScheme() == null ? "" : u.getScheme();
            if (isOurs(u) || scheme.equals("about") || scheme.equals("blob") || scheme.equals("data")) return false;
            if (u.toString().startsWith("file:///android_asset/")) return false;
            // everything else (Instagram, links in profiles, mail…) opens outside the app
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, u));
            } catch (ActivityNotFoundException e) {
                toast("No app can open that link");
            }
            return true;
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
            if (!BuildConfig.OFFLINE) return null;
            Uri u = req.getUrl();
            if (u.getHost() == null || !OFF_HOST.equalsIgnoreCase(u.getHost())) return null;
            String path = u.getPath();
            if (path == null || path.isEmpty() || path.equals("/")) path = "/index.html";
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-cache");
            headers.put("Access-Control-Allow-Origin", "*");
            try {
                String mime = mimeOf(path);
                boolean text = mime.startsWith("text/") || mime.equals("application/json") || mime.equals("image/svg+xml");
                WebResourceResponse r = new WebResourceResponse(mime, text ? "utf-8" : null, getAssets().open("game" + path));
                r.setResponseHeaders(headers);
                return r;
            } catch (IOException e) {
                return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", headers, new ByteArrayInputStream(new byte[0]));
            }
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
            if (req.isForMainFrame()) view.loadUrl("file:///android_asset/offline.html");
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            // the graphics process crashed or was killed for memory: rebuild instead of closing the app
            if (web != null) {
                ((ViewGroup) web.getParent()).removeView(web);
                web.destroy();
                web = null;
            }
            recreate();
            return true;
        }
    }

    private class Chrome extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (fileCallback != null) fileCallback.onReceiveValue(null);
            fileCallback = callback;
            try {
                startActivityForResult(params.createIntent(), REQ_FILE);
            } catch (ActivityNotFoundException e) {
                fileCallback = null;
                toast("No file picker found");
                return false;
            }
            return true;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE) {
            if (fileCallback != null) {
                fileCallback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data));
                fileCallback = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode == REQ_STORAGE) {
            boolean ok = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
            toast(ok ? "Allowed — tap save again" : "Saving needs storage permission");
        }
    }

    // ------------------------------------------------------------------ JS bridge

    /** Available in the game as window.BenchApp */
    private class Bridge {
        @JavascriptInterface
        public String version() { return BuildConfig.VERSION_NAME; }

        @JavascriptInterface
        public int versionCode() { return BuildConfig.VERSION_CODE; }

        /** Manual "Check for app update" from the game's settings. */
        @JavascriptInterface
        public void checkUpdate() { ui.post(() -> checkForUpdate(true)); }

        /** Reload the game (used by the offline screen). */
        @JavascriptInterface
        public void retry() { ui.post(() -> { if (web != null) web.loadUrl(startUrl()); }); }

        /** Save a picture (data URL or plain base64) to the phone's gallery, in Pictures/The Bench. */
        @JavascriptInterface
        public boolean saveImage(String data, String name) {
            try {
                byte[] bytes = decode(data);
                String file = safeName(name, "png");
                String mime = mimeFor(file);
                if (Build.VERSION.SDK_INT >= 29) {
                    ContentValues v = new ContentValues();
                    v.put(MediaStore.Images.Media.DISPLAY_NAME, file);
                    v.put(MediaStore.Images.Media.MIME_TYPE, mime);
                    v.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/The Bench");
                    v.put(MediaStore.Images.Media.IS_PENDING, 1);
                    Uri uri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, v);
                    if (uri == null) throw new Exception("no gallery");
                    try (OutputStream o = getContentResolver().openOutputStream(uri)) {
                        if (o == null) throw new Exception("no stream");
                        o.write(bytes);
                    }
                    v.clear();
                    v.put(MediaStore.Images.Media.IS_PENDING, 0);
                    getContentResolver().update(uri, v, null, null);
                } else {
                    if (ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.WRITE_EXTERNAL_STORAGE)
                            != PackageManager.PERMISSION_GRANTED) {
                        ui.post(() -> ActivityCompat.requestPermissions(MainActivity.this,
                                new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQ_STORAGE));
                        return false;
                    }
                    File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "The Bench");
                    if (!dir.exists() && !dir.mkdirs()) throw new Exception("no folder");
                    File out = new File(dir, file);
                    try (FileOutputStream o = new FileOutputStream(out)) { o.write(bytes); }
                    MediaScannerConnection.scanFile(MainActivity.this, new String[]{out.getAbsolutePath()}, new String[]{mime}, null);
                }
                toast("Saved to Pictures › The Bench");
                return true;
            } catch (Exception e) {
                toast("Couldn't save: " + e.getMessage());
                return false;
            }
        }

        /** Open the Android share sheet with a picture (data URL / base64) and optional text. */
        @JavascriptInterface
        public boolean share(String data, String name, String text) {
            try {
                Intent send = new Intent(Intent.ACTION_SEND);
                if (data != null && !data.isEmpty()) {
                    byte[] bytes = decode(data);
                    File dir = new File(getCacheDir(), "shared");
                    if (!dir.exists() && !dir.mkdirs()) throw new Exception("no folder");
                    File out = new File(dir, safeName(name, "png"));
                    try (FileOutputStream o = new FileOutputStream(out)) { o.write(bytes); }
                    Uri uri = FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".files", out);
                    send.setType(mimeFor(out.getName()));
                    send.putExtra(Intent.EXTRA_STREAM, uri);
                    send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                } else {
                    send.setType("text/plain");
                }
                if (text != null && !text.isEmpty()) send.putExtra(Intent.EXTRA_TEXT, text);
                Intent chooser = Intent.createChooser(send, "Share");
                ui.post(() -> startActivity(chooser));
                return true;
            } catch (Exception e) {
                toast("Couldn't share: " + e.getMessage());
                return false;
            }
        }
    }

    private static String mimeOf(String path) {
        String p = path.toLowerCase();
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "text/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".json")) return "application/json";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".webp")) return "image/webp";
        if (p.endsWith(".woff2")) return "font/woff2";
        if (p.endsWith(".woff")) return "font/woff";
        if (p.endsWith(".glb")) return "model/gltf-binary";
        return "application/octet-stream";
    }

    private static byte[] decode(String data) {
        int comma = data.indexOf(',');
        if (data.startsWith("data:") && comma > 0) data = data.substring(comma + 1);
        return Base64.decode(data, Base64.DEFAULT);
    }

    private static String safeName(String name, String ext) {
        if (name == null || name.trim().isEmpty()) name = "the-bench-" + System.currentTimeMillis();
        name = name.replaceAll("[^A-Za-z0-9._ -]", "_").trim();
        if (!name.contains(".")) name = name + "." + ext;
        return name;
    }

    private static String mimeFor(String file) {
        String f = file.toLowerCase();
        if (f.endsWith(".jpg") || f.endsWith(".jpeg")) return "image/jpeg";
        if (f.endsWith(".webp")) return "image/webp";
        if (f.endsWith(".gif")) return "image/gif";
        return "image/png";
    }

    // ------------------------------------------------------------------ self update (GitHub Releases)

    /** v1.2.3 → 10203 (same formula as app/build.gradle). */
    static int codeFor(String tag) {
        String[] p = tag.replaceFirst("^[vV]", "").split("\\.");
        int[] n = new int[3];
        for (int i = 0; i < 3 && i < p.length; i++) {
            String d = p[i].replaceAll("[^0-9]", "");
            n[i] = d.isEmpty() ? 0 : Integer.parseInt(d);
        }
        return n[0] * 10000 + n[1] * 100 + n[2];
    }

    /** The newest release for this edition. The offline edition has its own releases, tagged offline-v1.2.3. */
    private static JSONObject latestRelease() throws Exception {
        String base = "https://api.github.com/repos/" + BuildConfig.UPDATE_REPO + "/releases";
        if (!BuildConfig.OFFLINE) return new JSONObject(httpGet(base + "/latest"));
        JSONArray all = new JSONArray(httpGet(base + "?per_page=30"));
        for (int i = 0; i < all.length(); i++) {
            JSONObject r = all.getJSONObject(i);
            if (r.optString("tag_name", "").startsWith(OFF_TAG) && !r.optBoolean("draft", false)) return r;
        }
        throw new Exception("no offline release yet");
    }

    private void checkForUpdate(boolean manual) {
        if (updateDialogOpen || downloading) return;
        lastCheck = System.currentTimeMillis();
        if (manual) toast("Checking for updates…");
        new Thread(() -> {
            try {
                JSONObject rel = latestRelease();
                String rawTag = rel.optString("tag_name", "");
                final String tag = rawTag.startsWith(OFF_TAG) ? "v" + rawTag.substring(OFF_TAG.length()) : rawTag;
                String notes = rel.optString("body", "").trim();
                String apkUrl = null;
                long size = 0;
                JSONArray assets = rel.optJSONArray("assets");
                if (assets != null) {
                    for (int i = 0; i < assets.length(); i++) {
                        JSONObject a = assets.getJSONObject(i);
                        if (a.optString("name", "").toLowerCase().endsWith(".apk")) {
                            apkUrl = a.optString("browser_download_url", null);
                            size = a.optLong("size", 0);
                            break;
                        }
                    }
                }
                boolean newer = !tag.isEmpty() && apkUrl != null && codeFor(tag) > BuildConfig.VERSION_CODE;
                final String fUrl = apkUrl;
                final long fSize = size;
                ui.post(() -> {
                    if (isFinishing()) return;
                    if (newer) showUpdateDialog(tag, notes, fUrl, fSize);
                    else if (manual) toast("You're on the latest version (" + BuildConfig.VERSION_NAME + ")");
                });
            } catch (Exception e) {
                if (manual) toast("Couldn't check for updates");
            }
        }).start();
    }

    private void showUpdateDialog(String tag, String notes, String url, long size) {
        updateDialogOpen = true;
        String mb = size > 0 ? String.format(" (%.1f MB)", size / 1048576.0) : "";
        String msg = "Version " + tag.replaceFirst("^[vV]", "") + " is ready" + mb + ".\nYou have " + BuildConfig.VERSION_NAME + ".";
        if (!notes.isEmpty()) msg += "\n\nWhat's new:\n" + (notes.length() > 900 ? notes.substring(0, 900) + "…" : notes);
        new AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
                .setTitle("App update available")
                .setMessage(msg)
                .setCancelable(false)
                .setPositiveButton("Update now", (d, w) -> {
                    updateDialogOpen = false;
                    download(url, tag);
                })
                .setNegativeButton("Later", (d, w) -> updateDialogOpen = false)
                .show();
    }

    private void download(String url, String tag) {
        downloading = true;
        int pad = (int) (20 * getResources().getDisplayMetrics().density);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(pad, pad, pad, pad / 2);
        TextView label = new TextView(this);
        label.setText("Downloading " + tag + "…");
        label.setTextColor(Color.WHITE);
        ProgressBar bar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        bar.setMax(100);
        box.addView(label);
        box.addView(bar);
        AlertDialog dlg = new AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
                .setTitle("Updating The Bench")
                .setView(box)
                .setCancelable(false)
                .show();

        new Thread(() -> {
            File dir = new File(getCacheDir(), "updates");
            File out = new File(dir, "the-bench.apk");
            try {
                if (!dir.exists() && !dir.mkdirs()) throw new Exception("no folder");
                HttpURLConnection c = open(url);
                long total = c.getContentLengthLong();
                try (InputStream in = c.getInputStream(); FileOutputStream o = new FileOutputStream(out)) {
                    byte[] buf = new byte[64 * 1024];
                    long got = 0;
                    int n, lastPct = -1;
                    while ((n = in.read(buf)) > 0) {
                        o.write(buf, 0, n);
                        got += n;
                        if (total > 0) {
                            int pct = (int) (got * 100 / total);
                            if (pct != lastPct) {
                                lastPct = pct;
                                ui.post(() -> {
                                    bar.setProgress(pct);
                                    label.setText("Downloading " + tag + "… " + pct + "%");
                                });
                            }
                        }
                    }
                } finally {
                    c.disconnect();
                }
                ui.post(() -> {
                    downloading = false;
                    dlg.dismiss();
                    install(out);
                });
            } catch (Exception e) {
                ui.post(() -> {
                    downloading = false;
                    dlg.dismiss();
                    new AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
                            .setTitle("Download failed")
                            .setMessage("The update couldn't download. Check your connection and try again.")
                            .setPositiveButton("Try again", (d, w) -> download(url, tag))
                            .setNegativeButton("Later", null)
                            .show();
                });
            }
        }).start();
    }

    private boolean canInstall() {
        return Build.VERSION.SDK_INT < 26 || getPackageManager().canRequestPackageInstalls();
    }

    private void install(File apk) {
        if (!canInstall()) {
            pendingApk = apk;
            new AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
                    .setTitle("One-time permission")
                    .setMessage("To update itself, The Bench needs permission to install apps.\n\nOn the next screen, turn on \"Allow from this source\", then press back.")
                    .setPositiveButton("Open settings", (d, w) -> {
                        try {
                            startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                    Uri.parse("package:" + getPackageName())));
                        } catch (ActivityNotFoundException e) {
                            startActivity(new Intent(Settings.ACTION_SECURITY_SETTINGS));
                        }
                    })
                    .setNegativeButton("Later", (d, w) -> pendingApk = null)
                    .show();
            return;
        }
        try {
            Uri uri = FileProvider.getUriForFile(this, getPackageName() + ".files", apk);
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(uri, "application/vnd.android.package-archive");
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
        } catch (Exception e) {
            toast("Couldn't open the installer");
        }
    }

    private static HttpURLConnection open(String url) throws Exception {
        // follow redirects by hand (GitHub sends release files to another host)
        for (int hop = 0; hop < 6; hop++) {
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(15000);
            c.setReadTimeout(30000);
            c.setInstanceFollowRedirects(false);
            c.setRequestProperty("User-Agent", "TheBenchApp/" + BuildConfig.VERSION_NAME);
            c.setRequestProperty("Accept", url.contains("api.github.com") ? "application/vnd.github+json" : "*/*");
            int code = c.getResponseCode();
            if (code >= 300 && code < 400) {
                String loc = c.getHeaderField("Location");
                c.disconnect();
                if (loc == null) throw new Exception("bad redirect");
                url = new URL(new URL(url), loc).toString();
                continue;
            }
            if (code != 200) {
                c.disconnect();
                throw new Exception("HTTP " + code);
            }
            return c;
        }
        throw new Exception("too many redirects");
    }

    private static String httpGet(String url) throws Exception {
        HttpURLConnection c = open(url);
        try (InputStream in = c.getInputStream(); ByteArrayOutputStream b = new ByteArrayOutputStream()) {
            byte[] buf = new byte[16 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) b.write(buf, 0, n);
            return b.toString("UTF-8");
        } finally {
            c.disconnect();
        }
    }
}
