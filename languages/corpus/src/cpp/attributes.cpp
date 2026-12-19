// Standard attributes on a declaration and on a statement.

[[nodiscard]] int compute();

[[nodiscard("checked by the caller")]] int explain();

void branch(bool ready) {
    [[likely]] if (ready) {
        (void)compute();
    }
}
