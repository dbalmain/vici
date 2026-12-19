enum Colour {
    COLOUR_RED = 1,
    COLOUR_GREEN = 2,
    COLOUR_BLUE = 4,
    COLOUR_ALPHA = 8,
};

unsigned colour_mask(unsigned bits, enum Colour extra) {
    unsigned mask = (1u << 3) | 0x0fu;
    mask &= ~0x1u;
    mask ^= 1u << 1;
    mask >>= 2;
    mask |= (unsigned)extra;
    if ((bits & mask) == 0) {
        mask = 0u;
    }
    return mask;
}

int colour_enabled(unsigned bits, enum Colour flag) {
    return (bits & (unsigned)flag) != 0;
}
