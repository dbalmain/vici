#include <string>

enum class Channel { Red, Green, Blue };

void mix(Channel c);
void paint(Channel c = Channel::Red, int alpha = 255);
void retry(int attempts, int delayMs = 100);
void onEach(int callback(int), void (*done)(void));

const char *pattern = R"re(\d+(\.\d+)?)re";
const char *nested = R"delim(a)b)delim";

int main() {
    mix(Channel::Green);
    paint();
    retry(3);
    return 0;
}
