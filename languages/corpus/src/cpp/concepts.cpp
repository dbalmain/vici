// A concept, a constrained template, and an abbreviated function.

template <typename T>
concept Addable = requires(T a, T b) {
    a + b;
};

template <typename T>
concept Drawable = requires(T value) {
    value.draw();
};

template <Addable T>
T add(T a, T b) requires (sizeof(T) > 1) {
    return a + b;
}

template <typename T>
void paint(T shape) requires requires { shape.draw(); } {
    shape.draw();
}

void take_auto(auto value) {
    (void)value;
}

void take_addable(Addable auto value) {
    (void)value;
}
