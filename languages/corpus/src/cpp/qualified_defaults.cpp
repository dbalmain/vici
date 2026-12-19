namespace app::defaults {
constexpr int value = 3;
int make();
}

void f(int x = app::defaults::value);
void g(int x = app::defaults::make());
int app::defaults::make() { return value; }
void sized(int a[app::defaults::size]);
void guarded() noexcept(app::defaults::flag);
auto declared() -> decltype(app::defaults::value);
