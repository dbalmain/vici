// Immediate functions and a constinit global.

constexpr int square(int n) { return n * n; }

consteval int immediate(int n) { return n + 1; }

constinit int global = square(2);

inline constexpr int kWidth = 4;

static_assert(sizeof(int) >= 2, "narrow int");

struct alignas(16) Vec4 {
    float x, y, z, w;
};

thread_local int counter = 0;
