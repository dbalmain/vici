VERSION = 1.2.3
PREFIX ?= /usr/local
BIN := $(PREFIX)/bin
NOW != date +%s
LAZY = $(shell git rev-parse --short HEAD)
IMMEDIATE ::= value
override DEBUG = 0
export PATH := $(PWD)/bin:$(PATH)
unexport SECRET
private LOCAL = 1
undefine OLD
NAME := $(strip  spaced  )
EMPTY :=
SPACE := $(EMPTY) $(EMPTY)
REF := ${VERSION}
