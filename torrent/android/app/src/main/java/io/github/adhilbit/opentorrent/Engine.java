package io.github.adhilbit.opentorrent;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.util.Base64;
import android.webkit.MimeTypeMap;

import androidx.core.content.FileProvider;

import org.json.JSONArray;
import org.json.JSONObject;
import org.libtorrent4j.FileStorage;
import org.libtorrent4j.Priority;
import org.libtorrent4j.SessionHandle;
import org.libtorrent4j.SessionManager;
import org.libtorrent4j.Sha1Hash;
import org.libtorrent4j.TorrentFlags;
import org.libtorrent4j.TorrentHandle;
import org.libtorrent4j.TorrentInfo;
import org.libtorrent4j.TorrentStatus;
import org.libtorrent4j.swig.torrent_flags_t;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The download engine: one libtorrent session for the whole app.
 * Each download is known by its info hash (40 hex characters). The list of downloads is kept in
 * SharedPreferences, and the .torrent data in the app's private folder, so everything comes back
 * after the app or phone restarts. Finished files go to Download/OpenPlayer Torrent.
 */
public final class Engine {
    static final String OPEN_PLAYER = "io.github.adhilbit.openplayer";
    private static Engine instance;

    static synchronized Engine get(Context c) {
        if (instance == null) instance = new Engine(c.getApplicationContext());
        return instance;
    }

    private static final class Entry {
        String hash, magnet, name = "";
        boolean paused, done, scanned, applied, held;
        String error;
        final java.util.Set<Integer> skip = new java.util.TreeSet<>(), allow = new java.util.TreeSet<>();
    }

    private final Context ctx;
    private final SessionManager s = new SessionManager();
    private final Map<String, Entry> entries = new LinkedHashMap<>();
    private final Map<String, String> fakeCache = new java.util.HashMap<>();   // "hash:index" → reason ("" = real)
    private final File saveDir, store;
    private final SharedPreferences prefs;

    private Engine(Context ctx) {
        this.ctx = ctx;
        saveDir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "OpenPlayer Torrent");
        store = new File(ctx.getFilesDir(), "torrents");
        store.mkdirs();
        prefs = ctx.getSharedPreferences("downloads", Context.MODE_PRIVATE);
        startSession();
        android.util.Log.i("OpenTorrent", "disk I/O: " + diskIo);
        load();
    }

    /**
     * Starts libtorrent with plain file reads/writes ("posix" disk I/O) instead of its default
     * memory-mapped files. Memory-mapped files on Android's shared storage (the Download folder)
     * can crash the app while downloading; LibreTorrent makes the same choice.
     * Done by name so it also builds against libtorrent4j versions without these methods.
     */
    private void startSession() {
        try {
            Class<?> pc = Class.forName("org.libtorrent4j.SessionParams");
            Object params = pc.getConstructor().newInstance();
            pc.getMethod("setPosixDiskIO").invoke(params);
            SessionManager.class.getMethod("start", pc).invoke(s, params);
            diskIo = "posix";
            return;
        } catch (Throwable t) { diskIo = "default (" + t.getClass().getSimpleName() + ")"; }
        s.start();
    }
    static String diskIo = "?";

    String where() { return "Download › OpenPlayer Torrent"; }

    /* ---------- adding ---------- */

    synchronized JSONObject addLink(String text) {
        String link = text == null ? "" : text.trim();
        if (!link.regionMatches(true, 0, "magnet:", 0, 7)) return fail("That isn’t a magnet link. It should start with “magnet:”.");
        String hash = magnetHash(link);
        if (hash == null) return fail("This magnet link has no valid info hash.");
        if (entries.containsKey(hash)) return fail("That download is already in the list.");
        if (!saveDir.exists() && !saveDir.mkdirs()) return fail("Can’t write to the Download folder. Allow storage access and try again.");
        Entry e = new Entry();
        e.hash = hash; e.magnet = link; e.name = magnetName(link);
        entries.put(hash, e);
        start(e);
        save();
        TorrentService.kick(ctx);
        return ok();
    }

    synchronized JSONObject addTorrent(byte[] data) {
        String hash = infoHash(data);
        if (hash == null) return fail("That file isn’t a valid .torrent file.");
        if (entries.containsKey(hash)) return fail("That download is already in the list.");
        if (!saveDir.exists() && !saveDir.mkdirs()) return fail("Can’t write to the Download folder. Allow storage access and try again.");
        try {
            new TorrentInfo(data);   // checks the file can be read
            try (FileOutputStream o = new FileOutputStream(new File(store, hash + ".torrent"))) { o.write(data); }
        } catch (Throwable t) { return fail("That file isn’t a valid .torrent file."); }
        Entry e = new Entry();
        e.hash = hash;
        entries.put(hash, e);
        start(e);
        save();
        TorrentService.kick(ctx);
        return ok();
    }

    JSONObject addTorrentBase64(String b64) {
        try { return addTorrent(Base64.decode(b64, Base64.DEFAULT)); } catch (Throwable t) { return fail("That file isn’t a valid .torrent file."); }
    }

    private void start(Entry e) {
        try {
            File tf = new File(store, e.hash + ".torrent");
            if (tf.exists()) s.download(new TorrentInfo(tf), saveDir);
            else s.download(e.magnet, saveDir, new torrent_flags_t());
            e.error = null;
        } catch (Throwable t) { e.error = "Couldn’t start: " + t.getMessage(); }
    }

    private TorrentHandle handle(String hash) {
        try {
            TorrentHandle th = s.find(sha1(hash));
            return th != null && th.isValid() ? th : null;
        } catch (Throwable t) { return null; }
    }

    private static java.lang.reflect.Method parseHex;
    /** The info hash as libtorrent's type (the factory method's name differs between versions). */
    private static Sha1Hash sha1(String hex) throws Exception {
        if (parseHex == null) {
            try { parseHex = Sha1Hash.class.getMethod("parseHex", String.class); }
            catch (NoSuchMethodException e) { parseHex = null; }
        }
        if (parseHex != null) return (Sha1Hash) parseHex.invoke(null, hex);
        byte[] b = new byte[20];
        for (int i = 0; i < 20; i++) b[i] = (byte) Integer.parseInt(hex.substring(i * 2, i * 2 + 2), 16);
        return Sha1Hash.class.getConstructor(byte[].class).newInstance((Object) b);
    }

    /** The .torrent file contents of a download whose details came from a magnet link. */
    private static byte[] torrentBytes(TorrentInfo ti) {
        try {
            Object entry = ti.getClass().getMethod("toEntry").invoke(ti);
            return (byte[]) entry.getClass().getMethod("bencode").invoke(entry);
        } catch (Throwable t) { return null; }
    }

    /* ---------- controls ---------- */

    synchronized void pause(String id) {
        Entry e = entries.get(id); if (e == null) return;
        e.paused = true; save();
        TorrentHandle th = handle(id);
        if (th != null) { th.unsetFlags(TorrentFlags.AUTO_MANAGED); th.pause(); }
    }

    synchronized void resume(String id) {
        Entry e = entries.get(id); if (e == null) return;
        e.paused = false; e.held = false; save();
        TorrentHandle th = handle(id);
        if (th != null) { th.setFlags(TorrentFlags.AUTO_MANAGED); th.resume(); }
        else start(e);
        TorrentService.kick(ctx);
    }

    /** Don't download these files (the screen asks this for programs hidden in video downloads). */
    synchronized void skip(String id, String json) {
        Entry e = entries.get(id); if (e == null) return;
        try { JSONArray a = new JSONArray(json); for (int k = 0; k < a.length(); k++) e.skip.add(a.getInt(k)); } catch (Throwable ignored) { }
        e.applied = false; save();
    }

    /** "Download anyway". */
    synchronized void unskip(String id, int i) {
        Entry e = entries.get(id); if (e == null) return;
        e.skip.remove(i); e.allow.add(i);
        if (e.done) { e.done = false; e.paused = false; e.held = false; TorrentHandle th = handle(id); if (th != null) { th.setFlags(TorrentFlags.AUTO_MANAGED); th.resume(); } }
        e.applied = false; save();
        TorrentService.kick(ctx);
    }

    private void applySkips(Entry e, TorrentHandle th, TorrentInfo ti) {
        if (e.applied || ti == null) return;
        int n = ti.files().numFiles();
        for (int i = 0; i < n; i++) th.filePriority(i, e.skip.contains(i) ? Priority.IGNORE : Priority.DEFAULT);
        e.applied = true;
    }

    synchronized void remove(String id, boolean deleteFiles) {
        Entry e = entries.remove(id); if (e == null) return;
        TorrentHandle th = handle(id);
        if (th != null) {
            if (deleteFiles) s.remove(th, SessionHandle.DELETE_FILES); else s.remove(th);
        }
        new File(store, id + ".torrent").delete();
        save();
    }

    /* ---------- the list shown on screen ---------- */

    /** Also keeps each download in the state the person chose, and handles finished ones. */
    synchronized JSONArray list() {
        JSONArray out = new JSONArray();
        for (Entry e : entries.values()) {
            JSONObject o = new JSONObject();
            try {
                o.put("id", e.hash);
                TorrentHandle th = handle(e.hash);
                if (th == null) {
                    o.put("name", e.name).put("state", e.error != null ? "error" : e.paused ? "paused" : "meta").put("progress", e.done ? 1 : 0);
                    if (e.error != null) o.put("error", e.error);
                    if (e.done) o.put("state", "done");
                    o.put("files", new JSONArray());
                    out.put(o);
                    continue;
                }
                if ((e.paused || e.done) && !e.held) { th.unsetFlags(TorrentFlags.AUTO_MANAGED); th.pause(); e.held = true; }
                TorrentStatus st = th.status();
                TorrentInfo ti = th.torrentFile();
                String name = st.name();
                if (name != null && !name.isEmpty()) e.name = name;
                // Keep the file details so a magnet download doesn't need the network to restart.
                File tf = new File(store, e.hash + ".torrent");
                if (ti != null && !tf.exists()) {
                    byte[] raw = torrentBytes(ti);
                    if (raw != null) try (FileOutputStream os = new FileOutputStream(tf)) { os.write(raw); } catch (Throwable ignored) { }
                }
                applySkips(e, th, ti);
                TorrentStatus.State state = st.state();
                boolean finished = state == TorrentStatus.State.FINISHED || state == TorrentStatus.State.SEEDING;
                if (finished && !e.done) { e.done = true; save(); finished(e, th, ti); }

                long total = st.totalWanted(), have = st.totalWantedDone();
                int rate = st.downloadPayloadRate();
                String ui;
                if (e.done) ui = "done";
                else if (e.paused) ui = "paused";
                else if (state == TorrentStatus.State.DOWNLOADING_METADATA) ui = "meta";
                else if (state == TorrentStatus.State.CHECKING_FILES || state == TorrentStatus.State.CHECKING_RESUME_DATA) ui = "checking";
                else ui = "downloading";
                o.put("name", e.name).put("state", ui)
                    .put("progress", e.done ? 1.0 : (double) st.progress())
                    .put("down", e.done || e.paused ? 0 : rate).put("up", st.uploadPayloadRate())
                    .put("peers", st.numPeers()).put("size", total)
                    .put("eta", rate > 0 ? (total - have) / rate : 0);
                o.put("files", files(e, th, ti));
            } catch (Throwable t) {
                try { o.put("name", e.name).put("state", "error").put("error", String.valueOf(t.getMessage())).put("files", new JSONArray()); } catch (Throwable ignored) { }
            }
            out.put(o);
        }
        int n = 0; double sum = 0;
        for (int k = 0; k < out.length(); k++) {
            JSONObject o = out.optJSONObject(k);
            String st = o == null ? "" : o.optString("state");
            if (st.equals("downloading") || st.equals("meta") || st.equals("checking")) { n++; sum += o.optDouble("progress", 0); }
        }
        lastCounts = new int[]{n, n == 0 ? 100 : (int) (sum * 100 / n)};
        lastList = System.currentTimeMillis();
        return out;
    }

    private JSONArray files(Entry e, TorrentHandle th, TorrentInfo ti) throws Exception {
        JSONArray a = new JSONArray();
        if (ti == null) return a;
        FileStorage fs = ti.files();
        long[] prog = th.fileProgress(TorrentHandle.PIECE_GRANULARITY);
        for (int i = 0; i < fs.numFiles(); i++) {
            long size = fs.fileSize(i);
            String name = fs.fileName(i);
            double p = size == 0 ? 1 : prog != null && i < prog.length ? (double) prog[i] / size : 0;
            JSONObject f = new JSONObject().put("i", i).put("name", name).put("size", size).put("progress", p).put("video", isMedia(name));
            if (e.skip.contains(i)) f.put("skipped", true);
            if (e.allow.contains(i)) f.put("allowed", true);
            if (p >= 1 && isMedia(name)) {
                String key = e.hash + ":" + i, why = fakeCache.get(key);
                if (why == null) { why = Safety.notMedia(new File(th.savePath(), fs.filePath(i)), name); fakeCache.put(key, why); }
                if (!why.isEmpty()) f.put("fake", why);
            }
            a.put(f);
        }
        return a;
    }

    // Kept up to date in save(), so the main thread can ask without waiting for the engine lock
    // (which a busy download can hold for seconds).
    private volatile boolean active;
    private volatile long lastList;
    private volatile int[] lastCounts = {0, 100};

    /** Is anything downloading (not paused, not finished)? Never blocks. */
    boolean hasActive() { return active; }

    /** Counts for the notification: [active downloads, average percent]. While the screen is open it
     *  refreshes the list every second anyway, so the service reuses that instead of a second pass. */
    int[] activity() {
        if (System.currentTimeMillis() - lastList > 3000) list();
        return lastCounts;
    }

    /* ---------- finished downloads ---------- */

    private void finished(Entry e, TorrentHandle th, TorrentInfo ti) {
        // Stop sharing once finished: saves battery and mobile data.
        th.unsetFlags(TorrentFlags.AUTO_MANAGED);
        th.pause();
        if (ti == null) return;
        FileStorage fs = ti.files();
        List<String> paths = new ArrayList<>();
        for (int i = 0; i < fs.numFiles(); i++) paths.add(new File(th.savePath(), fs.filePath(i)).getAbsolutePath());
        // Let the gallery, Open Player and file managers see the new files.
        MediaScannerConnection.scanFile(ctx, paths.toArray(new String[0]), null, null);
        TorrentService.finished(ctx, e.name);
    }

    /** Opens a finished file: videos and music in Open Player when installed, anything else in a suitable app. */
    synchronized JSONObject open(String id, int index) {
        TorrentHandle th = handle(id);
        if (th == null) return fail("This download isn’t ready yet.");
        TorrentInfo ti = th.torrentFile();
        if (ti == null) return fail("This download isn’t ready yet.");
        FileStorage fs = ti.files();
        if (index < 0) {   // "Play": the biggest video or music file
            long best = -1;
            for (int i = 0; i < fs.numFiles(); i++) {
                if (!isMedia(fs.fileName(i)) || fs.fileSize(i) <= best) continue;
                String why = fakeCache.get(id + ":" + i);
                if (why != null && !why.isEmpty()) continue;
                best = fs.fileSize(i); index = i;
            }
            if (index < 0) return fail("There’s no video or music file in this download.");
        }
        File f = new File(th.savePath(), fs.filePath(index));
        if (!f.exists()) return fail("The file isn’t there any more. It may have been moved or deleted.");
        String mime = mime(f.getName());
        final int idx = index;
        MediaScannerConnection.scanFile(ctx, new String[]{f.getAbsolutePath()}, new String[]{mime}, (path, uri) -> launch(f, uri, mime));
        return ok();
    }

    private void launch(File f, Uri scanned, String mime) {
        Uri uri = scanned;
        if (uri == null) {
            try { uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".files", f); } catch (Throwable t) { uri = Uri.fromFile(f); }
        }
        Intent i = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        boolean media = mime.startsWith("video/") || mime.startsWith("audio/");
        if (media && installed(OPEN_PLAYER)) i.setPackage(OPEN_PLAYER);
        try { ctx.startActivity(i); }
        catch (Throwable t) {
            try { ctx.startActivity(Intent.createChooser(i.setPackage(null), "Open with").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); } catch (Throwable ignored) { }
        }
    }

    private boolean installed(String pkg) {
        try { ctx.getPackageManager().getPackageInfo(pkg, 0); return true; } catch (PackageManager.NameNotFoundException e) { return false; }
    }

    /* ---------- saving the list ---------- */

    private void save() {
        boolean any = false;
        for (Entry x : entries.values()) if (!x.done && !x.paused) { any = true; break; }
        active = any;
        JSONArray a = new JSONArray();
        for (Entry e : entries.values()) {
            try {
                a.put(new JSONObject().put("hash", e.hash).put("magnet", e.magnet == null ? "" : e.magnet)
                    .put("name", e.name).put("paused", e.paused).put("done", e.done)
                    .put("skip", new JSONArray(e.skip)).put("allow", new JSONArray(e.allow)));
            } catch (Throwable ignored) { }
        }
        prefs.edit().putString("list", a.toString()).apply();
    }

    private void load() {
        try {
            JSONArray a = new JSONArray(prefs.getString("list", "[]"));
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.getJSONObject(i);
                Entry e = new Entry();
                e.hash = o.getString("hash");
                e.magnet = o.optString("magnet", "");
                if (e.magnet.isEmpty()) e.magnet = "magnet:?xt=urn:btih:" + e.hash;
                e.name = o.optString("name", "");
                e.paused = o.optBoolean("paused");
                e.done = o.optBoolean("done");
                JSONArray sk = o.optJSONArray("skip"), al = o.optJSONArray("allow");
                if (sk != null) for (int k = 0; k < sk.length(); k++) e.skip.add(sk.getInt(k));
                if (al != null) for (int k = 0; k < al.length(); k++) e.allow.add(al.getInt(k));
                entries.put(e.hash, e);
                start(e);
            }
        } catch (Throwable ignored) { }
        for (Entry x : entries.values()) if (!x.done && !x.paused) { active = true; break; }
    }

    /* ---------- helpers ---------- */

    static boolean isMedia(String name) {
        String m = mime(name);
        return m.startsWith("video/") || m.startsWith("audio/");
    }

    static String mime(String name) {
        String ext = name.contains(".") ? name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT) : "";
        switch (ext) {   // types Android often doesn't know
            case "mkv": return "video/x-matroska";
            case "ts": case "m2ts": case "mts": return "video/mp2t";
            case "avi": return "video/x-msvideo";
            case "flac": return "audio/flac";
            case "opus": return "audio/opus";
        }
        String m = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
        return m != null ? m : "application/octet-stream";
    }

    private static final Pattern BTIH = Pattern.compile("xt=urn:btih:([a-zA-Z0-9]+)", Pattern.CASE_INSENSITIVE);
    private static final Pattern DN = Pattern.compile("[?&]dn=([^&]+)");

    /** The info hash in a magnet link, as 40 lowercase hex characters (hex or base32 form). */
    static String magnetHash(String link) {
        Matcher m = BTIH.matcher(link);
        if (!m.find()) return null;
        String h = m.group(1);
        if (h.length() == 40 && h.matches("[0-9a-fA-F]+")) return h.toLowerCase(Locale.ROOT);
        if (h.length() == 32) {
            String alpha = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
            byte[] out = new byte[20];
            int buf = 0, bits = 0, k = 0;
            for (char c : h.toUpperCase(Locale.ROOT).toCharArray()) {
                int v = alpha.indexOf(c);
                if (v < 0) return null;
                buf = (buf << 5) | v; bits += 5;
                if (bits >= 8) { out[k++] = (byte) (buf >> (bits - 8)); bits -= 8; }
            }
            return hex(out);
        }
        return null;
    }

    static String magnetName(String link) {
        Matcher m = DN.matcher(link);
        if (!m.find()) return "";
        try { return Uri.decode(m.group(1).replace('+', ' ')); } catch (Throwable t) { return ""; }
    }

    /** SHA-1 of the bencoded "info" dictionary: the torrent's info hash. */
    static String infoHash(byte[] d) {
        try {
            int[] pos = {0};
            if (d.length == 0 || d[0] != 'd') return null;
            pos[0] = 1;
            while (pos[0] < d.length && d[pos[0]] != 'e') {
                String key = new String(readString(d, pos), "UTF-8");
                int start = pos[0];
                skip(d, pos);
                if (key.equals("info")) {
                    MessageDigest md = MessageDigest.getInstance("SHA-1");
                    md.update(d, start, pos[0] - start);
                    return hex(md.digest());
                }
            }
        } catch (Throwable ignored) { }
        return null;
    }

    private static byte[] readString(byte[] d, int[] p) {
        int colon = p[0];
        while (d[colon] != ':') colon++;
        int len = Integer.parseInt(new String(d, p[0], colon - p[0]));
        byte[] s = new byte[len];
        System.arraycopy(d, colon + 1, s, 0, len);
        p[0] = colon + 1 + len;
        return s;
    }

    private static void skip(byte[] d, int[] p) {
        byte c = d[p[0]];
        if (c == 'i') { while (d[p[0]] != 'e') p[0]++; p[0]++; }
        else if (c == 'l' || c == 'd') {
            p[0]++;
            while (d[p[0]] != 'e') { if (c == 'd') readString(d, p); skip(d, p); }
            p[0]++;
        } else readString(d, p);
    }

    static String hex(byte[] b) {
        StringBuilder sb = new StringBuilder();
        for (byte x : b) sb.append(String.format(Locale.ROOT, "%02x", x));
        return sb.toString();
    }

    static JSONObject ok() { try { return new JSONObject().put("ok", true); } catch (Throwable t) { return new JSONObject(); } }
    static JSONObject fail(String why) { try { return new JSONObject().put("ok", false).put("error", why); } catch (Throwable t) { return new JSONObject(); } }
}
