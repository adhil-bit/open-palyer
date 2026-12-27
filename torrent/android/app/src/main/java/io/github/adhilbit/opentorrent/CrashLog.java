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
        if (!f.exists()) return "";
        try {
            byte[] b = java.nio.file.Files.readAllBytes(f.toPath());
            return new String(b, StandardCharsets.UTF_8);
        } catch (Throwable t) { return ""; }
        finally { f.delete(); }
    }

    private static String version(Context c) {
        try { return c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionName; } catch (Throwable t) { return "?"; }
    }
}
