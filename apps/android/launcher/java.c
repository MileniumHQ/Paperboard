// Stands at the names of a Java's programs, `bin/java` and `lib/jspawnhelper`. That Java is built for Linux and
// was downloaded into the app's data, where Android runs nothing. So this, which is among the app's libraries,
// has the loader of Linux's C library run the real one, which is beside where this stands, as `<name>.real`.
#include <limits.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

// What Java 8 calls the kind of processor, in the folders that its libraries are in
#ifdef __aarch64__
#define PROCESSOR "aarch64"
#else
#define PROCESSOR "amd64"
#endif

static void fail(const char *why, const char *what) {
    fprintf(stderr, "java: %s: %s\n", why, what);
    exit(127);
}

__attribute__((format(printf, 2, 3))) static void say(char into[static PATH_MAX], const char *format, ...) {
    va_list words;
    va_start(words, format);
    int length = vsnprintf(into, PATH_MAX, format, words);
    va_end(words);
    if (length < 0 || length >= PATH_MAX) fail("a path is too long", format);
}

// Removes the last part of a path
static void up(char *path) {
    char *slash = strrchr(path, '/');
    if (!slash) fail("start it by its path", path);
    *slash = 0;
}

int main(int argc, char **argv) {
    const char *program = argv[0];
    const char *glibc = getenv("GLIBC_LIBRARIES");
    if (!glibc) fail("Paperboard didn't say where Linux's C library is", "GLIBC_LIBRARIES");

    // `<home>/bin/java`, also for `<home>/lib/jspawnhelper`
    char home[PATH_MAX], exe[PATH_MAX], real[PATH_MAX];
    say(home, "%s", program);
    up(home);
    up(home);
    say(exe, "%s", program);
    say(real, "%s/jre/bin/java.real", home);
    // Java 8's JDK starts the Java that's in it
    const char *name = strrchr(program, '/');
    if (name && !strcmp(name, "/java") && !access(real, F_OK)) {
        strncat(home, "/jre", sizeof home - strlen(home) - 1);
        say(exe, "%s/bin/java", home);
    }
    say(real, "%s.real", exe);
    // Java asks the system where it is, which would be the loader. The preload answers with this
    if (setenv("JAVA_EXE", exe, 1)) fail("can't set", "JAVA_EXE");
    // Android says nothing of a language to Linux's library, which then knows only English's letters
    char locales[PATH_MAX];
    say(locales, "%s/locale", glibc);
    if (setenv("LOCPATH", locales, 1) || setenv("LANG", "C.UTF-8", 0)) fail("can't set", "LOCPATH");

    char libraries[PATH_MAX], loader[PATH_MAX], preload[PATH_MAX], own[PATH_MAX];
    ssize_t length = readlink("/proc/self/exe", own, sizeof own - 1);
    if (length < 0) fail("can't tell where this program is", "/proc/self/exe");
    own[length] = 0;
    up(own);
    say(loader, "%s/libld.so", own);
    say(preload, "%s/libwhereami.so", own);
    say(libraries, "%s:%s/lib:%s/lib/" PROCESSOR ":%s/lib/" PROCESSOR "/jli", glibc, home, home, home);

    // Told to the loader alone, so that Android's programs that Java starts don't get Linux's libraries
    char *const before[] = {loader, "--library-path", libraries, "--preload", preload, "--argv0", (char *)program, real};
    size_t count = sizeof before / sizeof *before;
    char **words = calloc(count + (size_t)argc, sizeof *words);
    if (!words) fail("no memory", program);
    memcpy(words, before, sizeof before);
    memcpy(words + count, argv + 1, (size_t)(argc - 1) * sizeof *words);
    execv(loader, words);
    perror(loader);
    return 127;
}
