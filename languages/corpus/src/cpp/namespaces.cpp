// Nested, inline, and anonymous namespaces, plus the using forms.

namespace outer::inner {
inline namespace v1 {
int revision = 1;
}
}  // namespace outer::inner

namespace {
int hidden = 2;
}

namespace fs = outer::inner;

typedef int Integer;
using Number = double;

using outer::inner::revision;

template <typename T>
using Row = Buffer<T, 4>;

enum class Color { Red, Green, Blue };

using enum Color;

namespace outer::inner {
void run() {}
}
