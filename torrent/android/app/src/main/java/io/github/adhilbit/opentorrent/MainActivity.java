package io.github.adhilbit.opentorrent;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;

/** The app window: the shared download screen (assets/index.html) in a WebView, talking to Engine. */
public class MainActivity extends Activity {
    private WebView web;
    private Engine engine;
    private ValueCallback<Uri[]> picker;
    private static final int PICK = 7, PERMS = 8;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        CrashLog.install(this);
        engine = Engine.get(this);
        web = new WebView(this);
        web.setBackgroundColor(0xFF0F1115);
        WebSettings ws = web.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setAllowFileAccess(true);
        web.addJavascriptInterface(new Bridge(), "TNative");
        web.setWebViewClient(new WebViewClient() {
            @Override public void onPageFinished(WebView v, String url) { insets(); }
            // If Android stops the screen's renderer (low memory), rebuild the screen instead of crashing.
            @Override public boolean onRenderProcessGone(WebView v, android.webkit.RenderProcessGoneDetail d) {
                if (v == web) { web = null; ((android.view.ViewGroup) v.getParent()).removeView(v); v.destroy(); recreate(); }
                return true;
            }
            // Web links (like "Report on GitHub") open in the browser, not inside the app.
            @Override public boolean shouldOverrideUrlLoading(WebView v, android.webkit.WebResourceRequest r) {
                Uri u = r.getUrl();
                if ("http".equals(u.getScheme()) || "https".equals(u.getScheme())) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Throwable ignored) { }
                    return true;
                }
                return false;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            // The "Open a .torrent file" button
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (picker != null) picker.onReceiveValue(null);
                picker = cb;
                Intent i = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                    .putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"application/x-bittorrent", "application/octet-stream"});
                try { startActivityForResult(i, PICK); } catch (Throwable t) { picker = null; return false; }
                return true;
            }
        });
        web.setOnApplyWindowInsetsListener((v, in) -> { insets(); return in; });
        setContentView(web);
        web.loadUrl("file:///android_asset/index.html");
        askPermissions();
        handle(getIntent());
    }

    @Override protected void onNewIntent(Intent i) { super.onNewIntent(i); handle(i); }

    @Override protected void onResume() { super.onResume(); TorrentService.kick(this); }

    private final java.util.concurrent.ExecutorService bg = java.util.concurrent.Executors.newSingleThreadExecutor();

    /** Magnet links and .torrent files opened from other apps. The engine can be busy for a few
     *  seconds while writing, so this never runs on the main thread. */
    private void handle(Intent i) {
        if (i == null) return;
        setIntent(new Intent(this, MainActivity.class));
        bg.execute(() -> handleNow(i));
    }

    private void handleNow(Intent i) {
        JSONObject r = null;
        try {
            if (Intent.ACTION_SEND.equals(i.getAction())) {
                String t = i.getStringExtra(Intent.EXTRA_TEXT);
                if (t != null && t.contains("magnet:")) r = engine.addLink(t.substring(t.indexOf("magnet:")).split("\\s")[0]);
            } else if (Intent.ACTION_VIEW.equals(i.getAction()) && i.getData() != null) {
                Uri u = i.getData();
                if ("magnet".equalsIgnoreCase(u.getScheme())) r = engine.addLink(u.toString());
                else r = engine.addTorrent(read(u));
            }
        } catch (Throwable t) { r = Engine.fail("Couldn’t open that: " + t.getMessage()); }
        if (r == null) return;
        final boolean ok = r.optBoolean("ok");
        final String text = ok ? "Added. It starts as soon as peers are found." : r.optString("error");
        runOnUiThread(() -> { if (web != null) web.postDelayed(() -> { if (web != null) web.evaluateJavascript("window.onAdded && onAdded(" + ok + "," + JSONObject.quote(text) + ")", null); }, 600); });
    }

    private byte[] read(Uri u) throws Exception {
        try (InputStream in = getContentResolver().openInputStream(u); ByteArrayOutputStream o = new ByteArrayOutputStream()) {
            byte[] buf = new byte[16384]; int n;
            while ((n = in.read(buf)) > 0) { o.write(buf, 0, n); if (o.size() > 50_000_000) throw new Exception("file too big"); }
            return o.toByteArray();
        }
    }

    @Override protected void onActivityResult(int req, int res, Intent data) {
        if (req == PICK && picker != null) {
            picker.onReceiveValue(res == RESULT_OK && data != null && data.getData() != null ? new Uri[]{data.getData()} : null);
            picker = null;
        }
        super.onActivityResult(req, res, data);
    }

    private void askPermissions() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, PERMS);
        else if (Build.VERSION.SDK_INT <= 29 && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED)
            requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, PERMS);
    }

    /** Keeps the screen clear of the status bar and gesture bar (Android 15 draws edge to edge). */
    private void insets() {
        if (Build.VERSION.SDK_INT < 30 || web == null) return;
        WindowInsets in = web.getRootWindowInsets();
        if (in == null) return;
        android.graphics.Insets s = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime());
        float d = getResources().getDisplayMetrics().density;
        web.evaluateJavascript("document.documentElement.style.setProperty('--nav-t','" + (s.top / d) + "px');"
            + "document.documentElement.style.setProperty('--nav-b','" + (s.bottom / d) + "px')", null);
    }

    @Override public void onBackPressed() { moveTaskToBack(true); }   // keep downloading

    /** What the screen can call: window.TNative.* (see web/engine.js). */
    final class Bridge {
        @JavascriptInterface public String list() { return engine.list().toString(); }
        @JavascriptInterface public String addLink(String t) { return engine.addLink(t).toString(); }
        @JavascriptInterface public String addTorrent(String b64) { return engine.addTorrentBase64(b64).toString(); }
        @JavascriptInterface public void pause(String id) { engine.pause(id); }
        @JavascriptInterface public void resume(String id) { engine.resume(id); }
        @JavascriptInterface public void remove(String id, boolean files) { engine.remove(id, files); }
        @JavascriptInterface public void copy(String text) {
            android.content.ClipboardManager cm = getSystemService(android.content.ClipboardManager.class);
            if (cm != null) cm.setPrimaryClip(android.content.ClipData.newPlainText("Crash details", text));
        }
        @JavascriptInterface public String lastCrash() { return CrashLog.take(MainActivity.this); }
        @JavascriptInterface public void skip(String id, String json) { engine.skip(id, json); }
        @JavascriptInterface public void unskip(String id, int i) { engine.unskip(id, i); }
        @JavascriptInterface public String open(String id, int i) { return engine.open(id, i).toString(); }
        @JavascriptInterface public String info() {
            try { return new JSONObject().put("where", engine.where()).put("platform", "android").put("diskIo", Engine.diskIo).toString(); } catch (Throwable t) { return "{}"; }
        }
    }
}
