package io.github.adhilbit.opentorrent;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

/**
 * Keeps downloads running while the app is in the background, with a notification showing
 * progress. It stops itself when nothing is downloading.
 */
public class TorrentService extends Service {
    private static final String CH_RUN = "downloading", CH_DONE = "finished";
    private static final int ID = 1;
    private final Handler main = new Handler(Looper.getMainLooper());
    private android.os.HandlerThread worker;
    private Handler h;                  // engine work runs here, never on the main thread
    private PowerManager.WakeLock lock;
    private volatile int lastStartId;

    /** Starts the service, but only when something is actually downloading. (Starting it with nothing
     *  to do made it stop itself while another start was still pending, and Android then closed the app.) */
    static void kick(Context c) {
        try {
            if (!Engine.get(c).hasActive()) return;
            Intent i = new Intent(c, TorrentService.class);
            if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i); else c.startService(i);
        } catch (Throwable ignored) { }   // e.g. not allowed from the background; the screen keeps it going
    }

    /** A separate notification for each finished download. */
    static void finished(Context c, String name) {
        channels(c);
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        Notification n = builder(c, CH_DONE).setContentTitle("Download finished")
            .setContentText(name == null || name.isEmpty() ? "Tap to open" : name)
            .setContentIntent(openApp(c)).setAutoCancel(true).build();
        try { nm.notify((name == null ? "" : name).hashCode() | 0x100, n); } catch (Throwable ignored) { }
    }

    @Override public void onCreate() {
        super.onCreate();
        CrashLog.install(this);
        channels(this);
        PowerManager pm = getSystemService(PowerManager.class);
        lock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "OpenPlayerTorrent:download");
        lock.setReferenceCounted(false);
        worker = new android.os.HandlerThread("torrent-service");
        worker.start();
        h = new Handler(worker.getLooper());
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        lastStartId = startId;
        // Every start must show the notification first, whatever happens next.
        Notification n = progress(0, 0);
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            else startForeground(ID, n);
        } catch (Throwable t) { stopSelfResult(startId); return START_NOT_STICKY; }
        lock.acquire(6 * 60 * 60 * 1000L);
        h.removeCallbacks(tick);
        h.post(tick);
        return START_STICKY;
    }

    private final Runnable tick = new Runnable() {
        @Override public void run() {
            int[] a;
            try { a = Engine.get(TorrentService.this).activity(); } catch (Throwable t) { a = new int[]{0, 100}; }
            if (a[0] == 0) { main.post(TorrentService.this::stop); return; }
            try { getSystemService(NotificationManager.class).notify(ID, progress(a[0], a[1])); } catch (Throwable ignored) { }
            h.postDelayed(this, 2000);
        }
    };

    private void stop() {
        h.removeCallbacks(tick);
        if (lock.isHeld()) lock.release();
        // Only stop if no newer start is waiting; that start will show its own notification.
        if (!stopSelfResult(lastStartId)) return;
        if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE); else stopForeground(true);
    }

    // Android 15 limits background data transfers to 6 hours a day.
    @Override public void onTimeout(int startId, int fgsType) {
        h.removeCallbacks(tick);
        if (lock.isHeld()) lock.release();
        if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE); else stopForeground(true);
        stopSelf();
    }

    @Override public void onDestroy() {
        if (h != null) h.removeCallbacks(tick);
        if (worker != null) worker.quitSafely();
        if (lock != null && lock.isHeld()) lock.release();
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    private Notification progress(int count, int pct) {
        String title = count == 0 ? "Starting downloads" : count == 1 ? "Downloading 1 file" : "Downloading " + count + " files";
        return builder(this, CH_RUN).setContentTitle(title).setContentText(count == 0 ? "" : pct + "%")
            .setProgress(100, pct, count == 0).setOngoing(true).setOnlyAlertOnce(true)
            .setContentIntent(openApp(this)).build();
    }

    private static Notification.Builder builder(Context c, String ch) {
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(c, ch) : new Notification.Builder(c);
        return b.setSmallIcon(R.drawable.ic_note).setColor(0xFFE11D48);
    }

    private static PendingIntent openApp(Context c) {
        Intent i = new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(c, 0, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private static void channels(Context c) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel(CH_RUN, "Downloading", NotificationManager.IMPORTANCE_LOW));
        nm.createNotificationChannel(new NotificationChannel(CH_DONE, "Finished downloads", NotificationManager.IMPORTANCE_DEFAULT));
    }
}
