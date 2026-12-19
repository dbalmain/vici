// The three coroutine keywords. The return type is whatever the caller names.

task<int> fetch() {
    int value = co_await read();
    co_yield value;
    co_return value;
}
