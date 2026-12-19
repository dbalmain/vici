#include <stdarg.h>
#include <stdio.h>

typedef int (*Cmp)(const void *left, const void *right);

struct File {
    int (*write)(struct File *self, const char *bytes, int n);
    void *data;
};

int apply(int (*fn)(int x), int value) {
    return fn(value);
}

int emit(struct File *file, const char *bytes, int n) {
    if (file == 0 || file->write == 0) {
        return -1;
    }
    return file->write(file, bytes, n);
}

int cmp_int(const void *left, const void *right) {
    const int *a = left;
    const int *b = right;
    return (*a > *b) - (*a < *b);
}

void log_msg(const char *fmt, ...) {
    va_list args;
    va_start(args, fmt);
    vfprintf(stderr, fmt, args);
    va_end(args);
}
