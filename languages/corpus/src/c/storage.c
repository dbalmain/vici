extern int counter;
static int cached;
auto int legacy;
register int fast;
thread_local int scratch;
volatile int flag;
_Atomic int seq;
const int limit = 3;
int *restrict dest;

__attribute__((unused)) static int quiet;

[[maybe_unused]] static int quieter;

_Noreturn void die(void);

noreturn void die_too(void);

inline int answer(void) {
    return 42;
}
