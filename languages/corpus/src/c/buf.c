#include "buffer.h"

#include <stdlib.h>

static unsigned char *grow(unsigned char *data, size_t *cap, size_t need) {
    size_t next = *cap == 0 ? BUF_MIN_CAP : *cap;
    while (next < need) {
        if (next > (size_t)-1 / 2) {
            return 0;
        }
        next *= 2;
    }
    unsigned char *fresh = realloc(data, next);
    if (fresh == 0) {
        return 0;
    }
    *cap = next;
    return fresh;
}

void buf_init(Buf *buf) {
    buf->data = 0;
    buf->len = 0;
    buf->cap = 0;
}

void buf_clear(Buf *buf) {
    free(buf->data);
    buf->data = 0;
    buf->len = 0;
    buf->cap = 0;
}

int buf_push(Buf *buf, unsigned char byte) {
    if (buf->len == buf->cap) {
        unsigned char *fresh = grow(buf->data, &buf->cap, buf->len + 1);
        if (fresh == 0) {
            return -1;
        }
        buf->data = fresh;
    }
    buf->data[buf->len] = byte;
    buf->len += 1;
    return 0;
}

int buf_append(Buf *buf, const unsigned char *bytes, size_t n) {
    if (n > (size_t)-1 - buf->len) {
        return -1;
    }
    size_t need = buf->len + n;
    if (need > buf->cap) {
        unsigned char *fresh = grow(buf->data, &buf->cap, need);
        if (fresh == 0) {
            return -1;
        }
        buf->data = fresh;
    }
    for (size_t i = 0; i < n; i++) {
        buf->data[buf->len + i] = bytes[i];
    }
    buf->len = need;
    return 0;
}
