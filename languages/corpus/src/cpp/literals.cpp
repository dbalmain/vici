// Strings, escapes, raw strings, and a suffix that names a literal operator.

const char* greeting = "hello";
const char* broken = "a\nb\x41";
const char* joined = "ab" "cd";
char newline = '\n';
char letter = 'a';

const char* raw = R"(hello "world")";
const char* delimited = R"delim(a)b)delim";
const wchar_t* wide = LR"(wide)";

char8_t unit = u8'a';
const char8_t* utf = u8"hi";

auto distance = 12.5_km;
auto label = "hi"s;

int mask = 0xFFull;
double small = 1.5e-3;
int thousand = 1'000;

int* missing = nullptr;
bool yes = true;
bool no = false;
void* nil = NULL;

// A line comment, and a block.
/* still a comment */
/// Not a separate doc node.
/** Neither is this. */
