// Raw-string delimiter edges for the scanner oracle.
const char *a = R"delim(a)delx)delim";
const char *b = R"delim(a)d)delim";
const char *c = R"delim(a)delim)delim";
const char *d = R"(plain)";
const char *e = R"x()x";
const char *f = R"abcdefghijklmnop(too long)abcdefghijklmnop";
const char *g = R"a b(space)a b";
const char *h = R"a\(slash)a\";
const char *i = R"é(wide)é";
const char *j = R"(unterminated at end of file
