// Class templates, a function template, packs, and both kinds of specialisation.

template <typename T, int N>
class Buffer {
public:
    T data[N];

    T& at(int index) { return data[index]; }
};

template <typename T>
T id(T value) {
    return value;
}

template <typename... Ts>
void swallow(Ts... args) {}

template <typename T, typename... Rest>
struct Tuple {};

template <typename... Ts>
auto first(Ts... ts) {
    return ts...[0];
}

template <typename... Ts>
auto sum(Ts... ts) {
    return (ts + ...);
}

template <auto N>
struct Tag {
    static constexpr auto value = N;
};

template <template <typename> class Box>
struct Wrap {};

template <typename T>
struct Trait {
    static constexpr int value = 0;
};

template <>
struct Trait<int> {
    static constexpr int value = 1;
};

template <typename T>
struct Trait<T*> {
    static constexpr int value = 2;
};

template <typename T>
void Buffer<T, 4>::unused() {}
