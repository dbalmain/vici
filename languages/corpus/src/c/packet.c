#include <stddef.h>

typedef struct Header {
    unsigned version : 4;
    unsigned kind : 4;
    unsigned length : 24;
} Header;

typedef union Word {
    unsigned u;
    unsigned char bytes[4];
    float f;
} Word;

typedef struct Packet {
    Header header;
    Word body;
} Packet;

int header_size(void) {
    return (int)sizeof(Header);
}

int body_offset(void) {
    return (int)offsetof(Packet, body);
}

unsigned read_version(const Packet *packet) {
    return packet->header.version;
}
