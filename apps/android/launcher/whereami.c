// Loaded into Java before it starts: says that the program is at $JAVA_EXE, not where the loader that runs it
// is, which is how Java finds the rest of itself. It uses no C library, as it's built for Android and loaded
// into a program of Linux's.
extern char **environ;
__attribute__((weak)) int *__errno_location(void);

static long read_link(const char *path, char *into, unsigned long size) {
#ifdef __aarch64__
    register long x8 __asm__("x8") = 78, x0 __asm__("x0") = -100;
    register const char *x1 __asm__("x1") = path;
    register char *x2 __asm__("x2") = into;
    register unsigned long x3 __asm__("x3") = size;
    __asm__ volatile("svc 0" : "+r"(x0) : "r"(x8), "r"(x1), "r"(x2), "r"(x3) : "memory");
    return x0;
#else
    register long r10 __asm__("r10") = size;
    long rax;
    __asm__ volatile("syscall" : "=a"(rax) : "a"(267L), "D"(-100L), "S"(path), "d"(into), "r"(r10) : "rcx", "r11", "memory");
    return rax;
#endif
}

static int starts(const char *text, const char *with) {
    for (; *with; text++, with++)
        if (*text != *with) return 0;
    return 1;
}

long readlink(const char *path, char *into, unsigned long size) {
    if (starts(path, "/proc/self/exe") && !path[14])
        for (char **one = environ; *one; one++)
            if (starts(*one, "JAVA_EXE=")) {
                unsigned long length = 0;
                for (const char *from = *one + 9; *from && length < size; from++) into[length++] = *from;
                return length;
            }
    long got = read_link(path, into, size);
    if (got >= 0) return got;
    if (__errno_location) *__errno_location() = -got;
    return -1;
}
