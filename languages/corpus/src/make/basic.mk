# A small C project.
CC ?= cc
CFLAGS := -O2 -Wall
LDLIBS += -lm

SRCS := $(wildcard src/*.c)
OBJS := $(SRCS:.c=.o)

.PHONY: all clean

all: app

app: $(OBJS)
	$(CC) $(LDFLAGS) -o $@ $^ $(LDLIBS)

%.o: %.c include/app.h
	$(CC) $(CFLAGS) -c -o $@ $<

clean:
	rm -f app $(OBJS)
