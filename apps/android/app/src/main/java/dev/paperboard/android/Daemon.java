package dev.paperboard.android;

import android.content.Context;
import android.os.Environment;
import android.provider.Settings;
import android.system.ErrnoException;
import android.system.Os;
import java.io.BufferedReader;
import java.io.File;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.List;
import java.util.Map;
import java.util.TimeZone;
import java.util.concurrent.TimeUnit;

/** Papercrane as this app runs it. It and the panels are programs in the app's own folder of libraries. */
final class Daemon {
    /** Named as a library, since that's all that Android runs of what was installed with an app. */
    private static final String PROGRAM = "libpapercrane.so";
    private static final long ANSWERS = 20_000;

    private final Context context;
    private final File home;
    private Process process;

    Daemon(Context context) {
        this.context = context;
        home = new File(context.getFilesDir(), "paperboard");
    }

    File log() {
        return new File(home, "logs/papercrane.log");
    }

    /** Starts it, and returns once it has said where its page is. */
    String start() throws IOException, ErrnoException, InterruptedException {
        linkPanels();
        if (!log().getParentFile().isDirectory() && !log().getParentFile().mkdirs()) throw new IOException("can't make " + log().getParent());
        ProcessBuilder serve = command("serve");
        serve.redirectErrorStream(true).redirectOutput(ProcessBuilder.Redirect.appendTo(log()));
        process = serve.start();
        long end = System.currentTimeMillis() + ANSWERS;
        while (true) {
            Process ask = command("web").start();
            String address;
            try (BufferedReader reader = new BufferedReader(new InputStreamReader(ask.getInputStream(), StandardCharsets.UTF_8))) {
                address = reader.readLine();
            }
            if (ask.waitFor() == 0 && address != null) return address;
            if (!process.isAlive() || System.currentTimeMillis() > end) {
                process.destroy();
                throw new IOException(lastLines());
            }
            Thread.sleep(100);
        }
    }

    /** Finishes once it has ended. */
    void await() throws InterruptedException {
        process.waitFor();
    }

    /** Ends it and everything it keeps running: a game server saves its world first. */
    void end() throws IOException, InterruptedException {
        Process close = command("closeall").redirectErrorStream(true).redirectOutput(ProcessBuilder.Redirect.appendTo(log())).start();
        if (!close.waitFor(60, TimeUnit.SECONDS)) close.destroyForcibly();
        if (process != null && !process.waitFor(10, TimeUnit.SECONDS)) process.destroyForcibly();
    }

    String lastLines() throws IOException {
        if (!log().isFile()) return "";
        List<String> lines = Files.readAllLines(log().toPath(), StandardCharsets.UTF_8);
        return String.join("\n", lines.subList(Math.max(0, lines.size() - 8), lines.size()));
    }

    private ProcessBuilder command(String what) {
        String libraries = context.getApplicationInfo().nativeLibraryDir;
        ProcessBuilder command = new ProcessBuilder(libraries + "/" + PROGRAM, what);
        Map<String, String> env = command.environment();
        env.put("HOME", userFolder().getPath());
        env.put("PAPERBOARD_DIR", home.getPath());
        env.put("PAPERBOARD_WEB", Setup.web(context).getPath());
        env.put("PAPERBOARD_PANELS", Setup.panels(context).getPath());
        env.put("PAPERBOARD_DEVICE_NAME", deviceName());
        env.put("TMPDIR", context.getCacheDir().getPath());
        env.put("XDG_RUNTIME_DIR", context.getCacheDir().getPath());
        env.put("SHELL", "/system/bin/sh");
        // Java is Linux's, which knows nothing of how Android says these. Java looks for /tmp, which there isn't, and
        // Java 8 knows only this way of being told
        env.put("GLIBC_LIBRARIES", Setup.glibc(context).getPath());
        env.put("TZ", TimeZone.getDefault().getID());
        env.put("JAVA_TOOL_OPTIONS", "-Djava.io.tmpdir=" + context.getCacheDir().getPath() + " -Duser.home=" + context.getFilesDir().getPath());
        command.directory(context.getFilesDir());
        return command;
    }

    /** What Drive and a new terminal start in: the phone's shared storage, once this app may see it. */
    private File userFolder() {
        if (Environment.isExternalStorageManager()) return Environment.getExternalStorageDirectory();
        File own = new File(context.getFilesDir(), "home");
        if (!own.isDirectory() && !own.mkdirs()) throw new IllegalStateException("can't make " + own);
        return own;
    }

    private String deviceName() {
        String name = Settings.Global.getString(context.getContentResolver(), "device_name");
        return name == null || name.isEmpty() ? android.os.Build.MODEL : name;
    }

    /** An update moves the libraries, so each program's place is pointed at it again. */
    private void linkPanels() throws IOException, ErrnoException {
        File[] panels = Setup.panels(context).listFiles(File::isDirectory);
        if (panels == null) throw new IOException("the panels aren't there");
        for (File panel : panels) {
            String name = panel.getName().substring(panel.getName().lastIndexOf('.') + 1);
            File at = new File(panel, name);
            if (Files.isSymbolicLink(at.toPath())) Files.delete(at.toPath());
            Os.symlink(context.getApplicationInfo().nativeLibraryDir + "/lib" + name + ".so", at.getPath());
        }
    }
}
