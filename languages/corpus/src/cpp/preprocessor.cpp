#include <vector>
#include "local.hpp"

#define MAX(a, b) ((a) > (b) ? (a) : (b))
#define FLAG 1

#ifdef FLAG
int trace = FLAG;
#elifdef NOISY
int noisy = 1;
#elif defined(EXTRA)
int trace = 2;
#else
int trace = 0;
#endif

#ifndef QUIET
#pragma once
#endif

#warning "kept for the old toolchain"
#error "not really fatal to the parser"
