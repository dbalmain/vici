include config.mk
-include $(DEPS)
sinclude local.mk

vpath %.c src
vpath %.h include
VPATH = src:include
.RECIPEPREFIX = >
