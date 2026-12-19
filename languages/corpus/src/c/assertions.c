#include <assert.h>
#include <stdio.h>

_Static_assert(sizeof(int) >= 4, "int must be at least 32 bits");
static_assert(sizeof(long) >= sizeof(int), "long is at least int");

static int thread_id;

#ifdef DEBUG
#define LOG(msg) fprintf(stderr, "%d: %s\n", thread_id, msg)
#else
#define LOG(msg) ((void)0)
#endif

#if defined(VERSION) && !defined(NDEBUG)
static const char *version = VERSION;
#endif

int main(void) {
    thread_id = 1;
    LOG("start");
    return 0;
}
