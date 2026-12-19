ifeq ($(OS),Windows_NT)
  EXE := .exe
else ifeq ($(shell uname),Darwin)
  EXE :=
  OPEN := open
else
  EXE :=
endif

ifdef DEBUG
CFLAGS += -g
endif

ifndef CC
CC = gcc
endif

ifneq ($(strip $(V)),1)
Q := @
endif

FAST := $(if $(RELEASE),-O3,-O0)
BOTH := $(and $(A),$(B))
EITHER := $(or $(A),$(B))
