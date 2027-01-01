package dev.paperboard.android;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import java.io.File;
import java.io.IOException;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.util.function.Consumer;

/**
 * What Linux's C library, which Java runs with, looks names up with. Android tells only Java code who to ask,
 * so it's written where that library was told to look (`build.ts`), again each time the phone's network changes.
 */
final class Names extends ConnectivityManager.NetworkCallback {
    private final File folder;
    private final Consumer<IOException> failed;

    Names(Context context, Consumer<IOException> failed) throws IOException {
        folder = context.getFilesDir();
        this.failed = failed;
        write("hosts", "127.0.0.1 localhost\n::1 localhost\n");
    }

    @Override
    public void onLinkPropertiesChanged(Network network, LinkProperties properties) {
        StringBuilder servers = new StringBuilder();
        for (InetAddress server : properties.getDnsServers()) servers.append("nameserver ").append(server.getHostAddress()).append('\n');
        try {
            write("resolv.conf", servers.toString());
        } catch (IOException error) {
            failed.accept(error);
        }
    }

    /** All at once, as a program may read it at any moment. */
    private void write(String name, String text) throws IOException {
        File part = new File(folder, name + ".part");
        Files.write(part.toPath(), text.getBytes(StandardCharsets.UTF_8));
        Files.move(part.toPath(), new File(folder, name).toPath(), StandardCopyOption.ATOMIC_MOVE);
    }
}
