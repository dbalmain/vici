// class and template are ordinary names in C.
int class = 1;
int template = class + 2;
int namespace = template;

#define ATOMIC(T) _Atomic T

ATOMIC(int) slot = 0;
typeof(slot) mirrored = slot;

/* A block comment, with a star that is not a doc marker.
   The grammar still stores it as one comment node. */

/** This looks like a documentation comment. */
int documented = namespace;
