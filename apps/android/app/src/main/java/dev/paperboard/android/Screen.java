package dev.paperboard.android;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Insets;
import android.os.Bundle;
import android.view.WindowInsets;
import android.widget.FrameLayout;
import android.widget.Toast;

/** A window of the app's, whose content is put in {@link #root}. */
abstract class Screen extends Activity {
    FrameLayout root;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        root = new FrameLayout(this);
        // The window reaches under the system's bars and the keyboard, and what's in it mustn't
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            Insets taken = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            view.setPadding(taken.left, taken.top, taken.right, taken.bottom);
            return WindowInsets.CONSUMED;
        });
        setContentView(root);
    }

    final void open(Intent intent) {
        try {
            startActivity(intent);
        } catch (ActivityNotFoundException missing) {
            Toast.makeText(this, R.string.cant_open, Toast.LENGTH_LONG).show();
        }
    }
}
