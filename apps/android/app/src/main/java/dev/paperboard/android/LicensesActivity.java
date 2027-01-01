package dev.paperboard.android;

import android.content.Intent;
import android.graphics.Color;
import android.os.Bundle;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/** Whose the libraries are that the app came with, and their licenses: a page that `licenses.ts` wrote. */
public final class LicensesActivity extends Screen {
    private WebView web;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        web = new WebView(this);
        web.getSettings().setAllowFileAccess(false);
        web.setBackgroundColor(Color.TRANSPARENT);
        web.setWebViewClient(new WebViewClient() {
            /** Only links to source code are followed, and the browser has those. */
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                open(new Intent(Intent.ACTION_VIEW, request.getUrl()));
                return true;
            }
        });
        root.addView(web);
        web.loadUrl("file:///android_asset/licenses/" + getString(R.string.licenses_page));
    }

    @Override
    protected void onDestroy() {
        web.destroy();
        super.onDestroy();
    }
}
