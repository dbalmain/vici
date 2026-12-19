#include <stdio.h>
#include "local.h"

#define MAX(a, b) ((a) > (b) ? (a) : (b))
#define VERSION 3

#if defined(VERSION) && VERSION > 2
#pragma once
int build_new(void);
#elif VERSION == 1
int build_old(void);
#else
int build_unknown(void);
#endif

#ifdef DEBUG
int trace(const char *msg);
#endif

#ifndef NDEBUG
int assert_ok(int cond);
#endif

#if 0
#elifdef EXTRA
int extra(void);
#elifndef EXTRA
int plain(void);
#endif

#undef VERSION

int wider(int left, int right) {
    return MAX(left, right);
}

#error "version header consumed"
