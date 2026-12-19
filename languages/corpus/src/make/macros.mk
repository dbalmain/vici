define compile_rule
$(1).o: $(1).c
	$$(CC) -c $$< -o $$@
endef

MODULES := alpha beta
$(foreach m,$(MODULES),$(eval $(call compile_rule,$(m))))

reverse = $(2) $(1)
SWAPPED := $(call reverse,a,b)

$(info building $(MODULES))
$(warning this is a warning)
ifeq ($(BAD),1)
$(error stop here)
endif
