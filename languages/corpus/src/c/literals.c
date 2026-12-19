char newline = '\n';
char quote = '\'';
char letter = 'a';
char wide_char = L'x';
char utf8_char = u8'z';

const char *message = "line\n\tquote:\" slash:\\ hex:\x21";
const char *joined = "hello" " " "world";
const char *cafe = "caf\u00e9 \U0001F600";

char8_t *utf8 = u8"hi\n";
char16_t *utf16 = u"hi";
char32_t *utf32 = U"hi";
wchar_t *wide = L"wide";
