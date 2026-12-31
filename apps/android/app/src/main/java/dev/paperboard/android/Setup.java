package dev.paperboard.android;

import android.content.Context;
import android.content.pm.PackageManager;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * Puts what the app came with where Papercrane looks for it: the page, the panels and Java. It's done
 * once for each version of the app.
 */
final class Setup {
    private Setup() {}

    static File web(Context context) {
        return new File(context.getFilesDir(), "app/web");
    }

    static File panels(Context context) {
        return new File(context.getFilesDir(), "app/panels");
    }

    static void run(Context context) throws IOException, PackageManager.NameNotFoundException {
        String version = Long.toString(context.getPackageManager().getPackageInfo(context.getPackageName(), 0).lastUpdateTime);
        File done = new File(context.getFilesDir(), "app/version");
        if (done.isFile() && new String(Files.readAllBytes(done.toPath()), StandardCharsets.UTF_8).equals(version)) return;
        // Papercrane's own packages are where Game Server looks for Java, so it never downloads it
        File packages = new File(context.getFilesDir(), "paperboard/packages");
        unpack(context, "web.zip", web(context));
        unpack(context, "panels.zip", panels(context));
        String[] all = context.getAssets().list("packages");
        if (all == null) throw new IOException("the app has no packages");
        for (String name : all) unpack(context, "packages/" + name, new File(packages, name.replaceFirst("\\.zip$", "")));
        Files.write(done.toPath(), version.getBytes(StandardCharsets.UTF_8));
    }

    /** Replaces a folder with what's in a zip, and only once all of it is there. */
    private static void unpack(Context context, String asset, File to) throws IOException {
        File part = new File(to.getParentFile(), "." + to.getName() + ".part");
        delete(part);
        if (!part.mkdirs()) throw new IOException("can't make " + part);
        try (InputStream raw = context.getAssets().open(asset); ZipInputStream zip = new ZipInputStream(new BufferedInputStream(raw))) {
            byte[] chunk = new byte[64 * 1024];
            for (ZipEntry entry; (entry = zip.getNextEntry()) != null; ) {
                File file = new File(part, entry.getName());
                if (!file.getCanonicalPath().startsWith(part.getCanonicalPath() + File.separator)) throw new IOException(asset + " leads outside");
                if (entry.isDirectory()) continue;
                File folder = file.getParentFile();
                if (!folder.isDirectory() && !folder.mkdirs()) throw new IOException("can't make " + folder);
                try (OutputStream out = new FileOutputStream(file)) {
                    for (int length; (length = zip.read(chunk)) > 0; ) out.write(chunk, 0, length);
                }
            }
        }
        delete(to);
        if (!part.renameTo(to)) throw new IOException("can't move " + part + " to " + to);
    }

    private static void delete(File file) throws IOException {
        if (!Files.isSymbolicLink(file.toPath())) {
            File[] inside = file.listFiles();
            if (inside != null) for (File own : inside) delete(own);
        }
        Files.deleteIfExists(file.toPath());
    }
}
