package dev.paperboard.android;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.wifi.WifiManager;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;
import java.io.IOException;
import java.util.ArrayDeque;
import java.util.Deque;

/**
 * Keeps Papercrane running while the app isn't looked at. A service in the foreground is the last
 * that Android ends, and its programs go with it: the daemon, its panels and the servers they keep.
 */
public final class DaemonService extends Service {
    private static final String STOP = "dev.paperboard.android.STOP";
    private static final String CHANNEL = "running";
    private static final String TAG = "Paperboard";
    /** More ends than this in a minute, and it isn't started again. */
    private static final int TRIES = 3;

    /** What a window is told: the page's address once there's one, or why there's none. */
    interface Watcher {
        void ready(String address);

        void failed(String why);

        void stopped();
    }

    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static Watcher watcher;
    private static String address;
    private static String failure;

    private Daemon daemon;
    private volatile boolean stopping;
    private Thread runner;
    private PowerManager.WakeLock awake;
    private WifiManager.WifiLock wifi;
    private WifiManager.MulticastLock multicast;
    private Names names;

    static void start(Context context) {
        context.startForegroundService(new Intent(context, DaemonService.class));
    }

    static void watch(Watcher next) {
        watcher = next;
        if (next == null) return;
        if (address != null) next.ready(address);
        else if (failure != null) next.failed(failure);
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        daemon = new Daemon(this);
        NotificationChannel channel = new NotificationChannel(CHANNEL, getString(R.string.running_channel), NotificationManager.IMPORTANCE_LOW);
        getSystemService(NotificationManager.class).createNotificationChannel(channel);
        try {
            names = new Names(this, this::fail);
            getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(names);
        } catch (IOException error) {
            fail(error);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int id) {
        if (intent != null && STOP.equals(intent.getAction())) {
            stop();
            return START_NOT_STICKY;
        }
        startForeground(1, notification());
        if (runner == null || !runner.isAlive()) {
            hold();
            failure = null;
            runner = new Thread(this::run, "papercrane");
            runner.start();
        }
        // Android ended it to get memory: its servers are started again
        return START_STICKY;
    }

    private void run() {
        Deque<Long> ends = new ArrayDeque<>();
        try {
            Setup.run(this);
            while (!stopping) {
                String found = daemon.start();
                MAIN.post(() -> {
                    address = found;
                    if (watcher != null) watcher.ready(found);
                });
                daemon.await();
                MAIN.post(() -> address = null);
                if (stopping) return;
                long now = System.currentTimeMillis();
                ends.add(now);
                while (ends.peek() < now - 60_000) ends.remove();
                if (ends.size() > TRIES) throw new IllegalStateException(daemon.lastLines());
                Log.w(TAG, "papercrane ended, and is started again");
            }
        } catch (InterruptedException interrupted) {
            // quiet: the service is being stopped
        } catch (Exception error) {
            fail(error);
        }
    }

    private void fail(Exception error) {
        Log.e(TAG, "papercrane can't run", error);
        MAIN.post(() -> {
            failure = String.valueOf(error.getMessage());
            if (watcher != null) watcher.failed(failure);
        });
    }

    private void stop() {
        stopping = true;
        new Thread(() -> {
            try {
                daemon.end();
            } catch (Exception error) {
                Log.e(TAG, "papercrane can't be asked to end", error);
            }
            MAIN.post(() -> {
                address = null;
                if (watcher != null) watcher.stopped();
                stopForeground(true);
                stopSelf();
            });
        }, "stop").start();
    }

    /** A server answers its players while the screen is off, and other computers find this one. */
    private void hold() {
        if (awake != null) return;
        awake = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "paperboard:running");
        awake.acquire();
        WifiManager network = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        wifi = network.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "paperboard:running");
        wifi.acquire();
        multicast = network.createMulticastLock("paperboard:nearby");
        multicast.acquire();
    }

    @Override
    public void onDestroy() {
        stopping = true;
        if (runner != null) runner.interrupt();
        if (names != null) getSystemService(ConnectivityManager.class).unregisterNetworkCallback(names);
        if (awake != null) {
            awake.release();
            wifi.release();
            multicast.release();
        }
        super.onDestroy();
    }

    private Notification notification() {
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, DaemonService.class).setAction(STOP), PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.notification)
            .setContentTitle(getString(R.string.running_title))
            .setContentText(getString(R.string.running_text))
            .setContentIntent(open)
            .setOngoing(true)
            .addAction(new Notification.Action.Builder(null, getString(R.string.quit), stop).build())
            .build();
    }
}
