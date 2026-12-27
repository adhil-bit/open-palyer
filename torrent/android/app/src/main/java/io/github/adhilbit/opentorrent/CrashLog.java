package io.github.adhilbit.opentorrent;

import android.content.Context;
import android.os.Build;

import java.io.File;
import java.io.FileOutputStream;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.nio.charset.StandardCharsets;

/**
 * Saves the details of a crash to a small file, so the next time the app opens it can show them
 * (with buttons to copy or report them). Nothing is sent anywhere automatically.
 */
final class CrashLog {
    private static boolean installed;
    private CrashLog() { }

    static synchronized void install(Context c) {
        if (installed) return;
        installed = true;
        final File f = new File(c.getApplicationContext().getFilesDir(), "last-crash.txt");
        final Thread.UncaughtExceptionHandler previous = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((thread, e) -> {
            try (FileOutputStream o = new FileOutputStream(f)) {
                StringWriter sw = new StringWriter();
                PrintWriter pw = new PrintWriter(sw);
                pw.println("Open Player Torrent " + version(c) + " on Android " + Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + "), " + Build.MANUFACTURER + " " + Build.MODEL);
                pw.println("Thread: " + thread.getName());
                e.printStackTrace(pw);
                pw.flush();
                String text = sw.toString();
                o.write((text.length() > 12000 ? text.substring(0, 12000) : text).getBytes(StandardCharsets.UTF_8));
            } catch (Throwable ignored) { }
            if (previous != null) previous.uncaughtException(thread, e);
        });
    }

    /** The saved crash details (and forgets them), or "" if the app didn't crash. */
    static String take(Context c) {
        File f = new File(c.getFilesDir(), "last-crash.txt");
        if (!f.exists()) return exitInfo(c);
        try {
            byte[] b = java.nio.file.Files.readAllBytes(f.toPath());
            return new String(b, StandardCharsets.UTF_8);
        } catch (Throwable t) { return ""; }
        finally { f.delete(); }
    }

    /**
     * Crashes the handler above can't see (in the download engine's native code, or the app being
     * stopped as not responding): Android keeps a record of why the app last closed (Android 11+).
     */
    private static String exitInfo(Context c) {
        if (Build.VERSION.SDK_INT < 30) return "";
        try {
            android.content.SharedPreferences p = c.getSharedPreferences("crash", Context.MODE_PRIVATE);
            long seen = p.getLong("seen", 0);
            android.app.ActivityManager am = c.getSystemService(android.app.ActivityManager.class);
            java.util.List<android.app.ApplicationExitInfo> list = am.getHistoricalProcessExitReasons(c.getPackageName(), 0, 5);
            String out = "";
            long newest = seen;
            for (android.app.ApplicationExitInfo x : list) {
                if (x.getTimestamp() <= seen) continue;
                newest = Math.max(newest, x.getTimestamp());
                int r = x.getReason();
                if (r != android.app.ApplicationExitInfo.REASON_CRASH && r != android.app.ApplicationExitInfo.REASON_CRASH_NATIVE
                    && r != android.app.ApplicationExitInfo.REASON_ANR) continue;
                if (!out.isEmpty()) continue;   // report the newest one
                String why = r == android.app.ApplicationExitInfo.REASON_CRASH_NATIVE ? "native crash (download engine)"
                    : r == android.app.ApplicationExitInfo.REASON_ANR ? "not responding" : r == android.app.ApplicationExitInfo.REASON_LOW_MEMORY ? "low memory" : "crash";
                StringBuilder sb = new StringBuilder();
                sb.append("Open Player Torrent ").append(version(c)).append(" on Android ").append(Build.VERSION.RELEASE)
                  .append(" (API ").append(Build.VERSION.SDK_INT).append("), ").append(Build.MANUFACTURER).append(' ').append(Build.MODEL).append('\n');
                sb.append("Closed: ").append(why).append(", ").append(new java.util.Date(x.getTimestamp())).append('\n');
                sb.append("Process: ").append(x.getProcessName()).append(", importance ").append(x.getImportance()).append(", status ").append(x.getStatus()).append('\n');
                if (x.getDescription() != null) sb.append("Description: ").append(x.getDescription()).append('\n');
                sb.append("Disk I/O: ").append(Engine.diskIo).append('\n');
                if (r != android.app.ApplicationExitInfo.REASON_LOW_MEMORY) {
                    try (java.io.InputStream in = x.getTraceInputStream()) {
                        if (in != null) {
                            byte[] buf = new byte[9000]; int n = 0, k;
                            while (n < buf.length && (k = in.read(buf, n, buf.length - n)) > 0) n += k;
                            sb.append(new String(buf, 0, n, StandardCharsets.UTF_8));
                        }
                    } catch (Throwable ignored) { }
                }
                out = sb.toString();
            }
            p.edit().putLong("seen", newest).apply();
            return out;
        } catch (Throwable t) { return ""; }
    }

    private static String version(Context c) {
        try { return c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionName; } catch (Throwable t) { return "?"; }
    }
}
