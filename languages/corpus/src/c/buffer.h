#ifndef BUFFER_H
#define BUFFER_H

#include <stddef.h>

/* A growable byte buffer. The caller owns the struct; the buffer owns
   the allocation behind data. */

typedef struct Buf {
    unsigned char *data;
    size_t len;
    size_t cap;
} Buf;

#define BUF_MIN_CAP 16u

void buf_init(Buf *buf);
void buf_clear(Buf *buf);
int buf_push(Buf *buf, unsigned char byte);
int buf_append(Buf *buf, const unsigned char *bytes, size_t n);

#endif /* BUFFER_H */
