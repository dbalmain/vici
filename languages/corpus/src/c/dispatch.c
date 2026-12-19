#include <stddef.h>

enum FrameKind {
    FRAME_DATA = 1,
    FRAME_ACK = 2,
    FRAME_BAD = 0,
};

typedef struct Frame {
    enum FrameKind kind;
    unsigned char seq;
    const unsigned char *payload;
    size_t length;
} Frame;

int parse_frame(const unsigned char *p, size_t n, Frame *out) {
    if (p == 0 || out == 0 || n < 2) {
        goto fail;
    }
    out->seq = p[1];
    out->payload = p + 2;
    out->length = n - 2;
    switch (p[0]) {
    case 0x01:
        out->kind = FRAME_DATA;
        break;
    case 0x02:
        out->kind = FRAME_ACK;
        out->payload = 0;
        out->length = 0;
        break;
    default:
        goto fail;
    }
    return 0;
fail:
    if (out != 0) {
        out->kind = FRAME_BAD;
    }
    return -1;
}
