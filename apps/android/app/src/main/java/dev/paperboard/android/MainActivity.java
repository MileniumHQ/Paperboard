package dev.paperboard.android;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.PowerManager;
import android.provider.Settings;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

/** The window: the same page that a browser gets from Papercrane, in a view of the system's. */
public final class MainActivity extends Activity implements DaemonService.Watcher {
    private static final int NOTIFICATIONS = 1;
    private static final int FILES = 2;
    private static final int ALL_FILES = 3;

    private FrameLayout root;
    private WebView web;
    private String shown;
    private ValueCallback<Uri[]> choosing;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        root = new FrameLayout(this);
        // The window reaches under the system's bars and the keyboard, and the page mustn't
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            Insets taken = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            view.setPadding(taken.left, taken.top, taken.right, taken.bottom);
            return WindowInsets.CONSUMED;
        });
        setContentView(root);
        wait(new ProgressBar(this));
        // Android 13 shows no notification, and so no way to quit, until it's allowed
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, NOTIFICATIONS);
        } else askForFiles();
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        if (request == NOTIFICATIONS) askForFiles();
    }

    /** Asks once whether Drive may see the phone's files. Without that it has a folder of the app's own. */
    private void askForFiles() {
        SharedPreferences asked = getPreferences(MODE_PRIVATE);
        if (Environment.isExternalStorageManager() || asked.getBoolean("files", false)) {
            begin();
            return;
        }
        asked.edit().putBoolean("files", true).apply();
        Intent settings = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:" + getPackageName()));
        new AlertDialog.Builder(this)
            .setTitle(R.string.files_title)
            .setMessage(R.string.files_text)
            .setPositiveButton(R.string.open_settings, (dialog, which) -> {
                try {
                    startActivityForResult(settings, ALL_FILES);
                } catch (ActivityNotFoundException missing) {
                    Toast.makeText(this, R.string.cant_open, Toast.LENGTH_LONG).show();
                    begin();
                }
            })
            .setNegativeButton(R.string.not_now, (dialog, which) -> begin())
            .setOnCancelListener(dialog -> begin())
            .show();
    }

    private void begin() {
        DaemonService.start(this);
        DaemonService.watch(this);
        allowBackground();
    }

    @Override
    protected void onDestroy() {
        DaemonService.watch(null);
        if (web != null) web.destroy();
        super.onDestroy();
    }

    @Override
    @SuppressLint("SetJavaScriptEnabled")
    public void ready(String address) {
        if (address.equals(shown)) return;
        shown = address;
        if (web != null) web.destroy();
        web = new WebView(this);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.setBackgroundColor(Color.TRANSPARENT);
        web.setWebViewClient(new Page(Uri.parse(address)));
        web.setWebChromeClient(new Choosing());
        root.removeAllViews();
        root.addView(web);
        web.loadUrl(address);
    }

    @Override
    public void failed(String why) {
        shown = null;
        TextView text = new TextView(this);
        text.setText(getString(R.string.failed, why));
        text.setTextIsSelectable(true);
        int space = Math.round(24 * getResources().getDisplayMetrics().density);
        text.setPadding(space, space, space, space);
        wait(text);
    }

    @Override
    public void stopped() {
        finishAndRemoveTask();
    }

    private void wait(View view) {
        root.removeAllViews();
        root.addView(view, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER));
    }

    /**
     * Asks once for each of the two things that keep servers running: not being put to sleep to save the
     * battery, and, since Android 12, not having the programs that the app started ended.
     */
    private void allowBackground() {
        SharedPreferences asked = getPreferences(MODE_PRIVATE);
        if (!getSystemService(PowerManager.class).isIgnoringBatteryOptimizations(getPackageName()) && !asked.getBoolean("battery", false)) {
            asked.edit().putBoolean("battery", true).apply();
            open(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName())));
        }
        // The switch in Developer options writes this
        boolean restricted = Build.VERSION.SDK_INT >= 31 && !"false".equals(Settings.Global.getString(getContentResolver(), "settings_enable_monitor_phantom_procs"));
        if (restricted && !asked.getBoolean("processes", false)) {
            asked.edit().putBoolean("processes", true).apply();
            new AlertDialog.Builder(this)
                .setTitle(R.string.processes_title)
                .setMessage(R.string.processes_text)
                .setPositiveButton(R.string.open_settings, (dialog, which) -> open(new Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS)))
                .setNegativeButton(R.string.not_now, null)
                .show();
        }
    }

    private void open(Intent intent) {
        try {
            startActivity(intent);
        } catch (ActivityNotFoundException missing) {
            Toast.makeText(this, R.string.cant_open, Toast.LENGTH_LONG).show();
        }
    }

    /**
     * PaperUI is asked, as by any app that holds it, to close what's on top: a popup, or a place someone is
     * in. The page's history isn't gone by, since a WebView passes over entries that were added without a tap.
     */
    @Override
    public void onBackPressed() {
        if (web == null) {
            moveTaskToBack(true);
            return;
        }
        web.evaluateJavascript("!window.dispatchEvent(new Event('paperboard:back', { cancelable: true }))", closed -> {
            // Back never quits: what runs goes on
            if (!"true".equals(closed)) moveTaskToBack(true);
        });
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        if (request == ALL_FILES) begin();
        if (request == FILES && choosing != null) {
            choosing.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
            choosing = null;
        }
    }

    private final class Page extends WebViewClient {
        private final Uri own;

        Page(Uri own) {
            this.own = own;
        }

        /** Only Paperboard's page is ever shown here: everything else opens in the browser. */
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri to = request.getUrl();
            if (own.getAuthority().equals(to.getAuthority()) && "http".equals(to.getScheme())) return false;
            if ("https".equals(to.getScheme()) || "http".equals(to.getScheme())) open(new Intent(Intent.ACTION_VIEW, to));
            return true;
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            // Android took the page's memory. The daemon goes on, so the page only has to be loaded again
            recreate();
            return true;
        }
    }

    private final class Choosing extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> chosen, FileChooserParams params) {
            if (choosing != null) choosing.onReceiveValue(null);
            choosing = chosen;
            Intent intent = params.createIntent().putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
            try {
                startActivityForResult(intent, FILES);
            } catch (ActivityNotFoundException missing) {
                choosing = null;
                Toast.makeText(MainActivity.this, R.string.cant_open, Toast.LENGTH_LONG).show();
                return false;
            }
            return true;
        }
    }
}
