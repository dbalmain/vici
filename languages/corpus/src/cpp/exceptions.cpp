// try, a rethrow, and a function-try-block on a constructor.

struct Parsed {
    int n;

    Parsed() try : n(0) {
    } catch (...) {
        throw;
    }
};

void parse() noexcept(false) {
    try {
        throw std::runtime_error("no");
    } catch (const std::exception& ex) {
        (void)ex;
        throw;
    }
}
