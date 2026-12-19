// Captures, a trailing return, and a template lambda.

int total = 0;

auto accumulate = [n = 1, &total](int x) mutable -> int {
    total += x;
    return n + x;
};

auto identity = []<typename T>(T value) {
    return value;
};

auto call = [](int (*fn)(int), int value) {
    return fn(value);
};
