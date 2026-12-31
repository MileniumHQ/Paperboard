// `bin/java` of a Java that's kept in the app's data. Android only runs what was installed with an app,
// so this and Java's own programs are among the app's libraries, and the rest of Java is where it was
// unpacked. Java's program finds that by where its libraries come from.
#include <limits.h>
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

int main(int argc, char **argv) {
    (void)argc;
    // Whoever starts Java says where it is: `.../java-21/bin/java`
    char *slash = strrchr(argv[0], '/');
    if (!slash) {
        fprintf(stderr, "java: start it by its path\n");
        return 127;
    }
    char libraries[PATH_MAX], real[PATH_MAX];
    int length = (int)(slash - argv[0]);
    // Java 8's are a folder further down than the ones after it have theirs
    if (snprintf(libraries, sizeof libraries, "%.*s/../lib:%.*s/../lib/" PROCESSOR ":%.*s/../lib/" PROCESSOR "/jli",
                 length, argv[0], length, argv[0], length, argv[0]) >= (int)sizeof libraries
        || snprintf(real, sizeof real, "%.*s/java.real", length, argv[0]) >= (int)sizeof real) {
        fprintf(stderr, "java: its path is too long\n");
        return 127;
    }
    if (setenv("LD_LIBRARY_PATH", libraries, 1)) {
        perror("java: LD_LIBRARY_PATH");
        return 127;
    }
    execv(real, argv);
    perror(real);
    return 127;
}
