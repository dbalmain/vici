// Overloaded operators, a conversion, and the call operators C++20/23 added.

struct Vec {
    int x;
    int y;

    Vec operator+(const Vec& other) const { return Vec{x + other.x, y + other.y}; }

    explicit operator bool() const { return x != 0; }

    int operator[](int i, int j) { return x * i + y * j; }

    auto operator<=>(const Vec&) const = default;

    int get() & { return x; }
    int get() && { return y; }
};

struct Adder {
    static int operator()(int n) { return n + 1; }
};

struct Flag {
    explicit(true) operator bool() const { return true; }
};

constexpr auto operator""_km(long double value) { return value; }

unsigned long long operator""_len(const char* text, unsigned long length) {
    return length;
}
