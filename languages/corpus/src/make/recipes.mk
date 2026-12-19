test:
	@for f in $(TESTS); do \
	  ./$$f || exit 1; \
	done
	-rm -f *.tmp
	+$(MAKE) -C sub
	echo "quoted $$HOME" 'single'

long: \
  dep1 \
  dep2
	@echo $^
