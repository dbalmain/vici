#include <algorithm>
#include <chrono>
#include <vector>

namespace outer::inner {
int val = 1;
void run();
}

void outer::inner::run() {}

int mix(int a) { return a; }

void apply(int callback(int) = nullptr, int arr[] = nullptr, int x = [] { int *p = nullptr; return 0; }());

int main() {
    std::vector<int> v{3, 1, 2};
    std::ranges::sort(v);
    auto t = std::chrono::steady_clock::now();
    outer::inner::run();
    return mix(outer::inner::val) + static_cast<int>(t.time_since_epoch().count() % 2);
}
