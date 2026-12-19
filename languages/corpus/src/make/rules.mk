build/%.o: src/%.c | build
	@mkdir -p $(@D)
	$(CC) -c $< -o $@

build:
	mkdir -p $@

lib.a(%.o): %.o
	$(AR) rcs $@ $<

out1 out2 &: input
	generate $< $@

double:: first
	echo $(@F) $(<D)

target: ; @echo inline recipe

.SUFFIXES: .c .o
.c.o:
	$(CC) -c $<

BUILD := out
$(BUILD)/app: main.c
	$(CC) -o $@ $<
