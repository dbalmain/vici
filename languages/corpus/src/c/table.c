typedef int (*Handler)(int value);

static int on_add(int value) {
    return value + 1;
}

static int on_nop(int value) {
    return value;
}

static const Handler table[] = {
    on_add,
    on_nop,
};

int dispatch(int op, int value) {
    if (op < 0 || op > 1) {
        return value;
    }
    return table[op](value);
}
