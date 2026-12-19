constexpr int port_count = 4;

_Alignas(8) char cache[32];

int align_of_int(void) {
    return (int)alignof(int);
}

int width_of_int(void) {
    return (int)sizeof(int);
}

int tag_of(int value) {
    return _Generic(value, int: 1, double: 2);
}

bool ready = true;
bool failed = false;
_Bool bit = 1;
int *cursor = nullptr;
int *legacy = NULL;
nullptr_t empty = nullptr;

typeof(port_count) copy_of_count = port_count;
typeof_unqual(port_count) bare_count = port_count;
