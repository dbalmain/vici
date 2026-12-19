// auto, bindings, the for/if init forms, and a designated initialiser.

auto n = 1;
decltype(n) m = n;
decltype(auto) p = (n);

struct Point {
    int x;
    int y;
};

Point origin{.x = 1, .y = 2};

auto [a, b] = Point{1, 2};
auto& [c, d] = origin;

void walk(const int* begin, const int* end) {
    for (const auto& label : {a, b}) {
        (void)label;
    }
    for (int i = 0; const int value : {1, 2, 3}) {
        i += value;
    }
    if (int count = n; count > 0) {
        (void)count;
    }
}

template <typename T>
int width(T value) {
    if constexpr (sizeof(T) == 1) {
        return 1;
    } else {
        return 2;
    }
}

void recover() {
    (void)m;
    goto done;
done:
    return;
}
