typedef struct Point {
    int x;
    int y;
} Point;

typedef struct Config {
    const char *host;
    int port;
    int retries;
    Point origin;
} Config;

static const Config defaults = {
    .host = "localhost",
    .port = 8080,
    .retries = 3,
    .origin = { .x = 0, .y = 0 },
};

int ports[] = { [0] = 80, [1] = 443, [3] = 8080 };

Config make_config(const char *host, int port) {
    Config cfg = (Config){
        .host = host,
        .port = port,
        .retries = defaults.retries,
        .origin = (Point){ .x = 1, .y = 2 },
    };
    return cfg;
}
