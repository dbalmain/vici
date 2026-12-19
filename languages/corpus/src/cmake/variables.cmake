set(root "${CMAKE_CURRENT_SOURCE_DIR}")
set(nested "${${PROJECT_NAME}_SOURCE_DIR}/include")
set(home $ENV{HOME})
set(cached $CACHE{WIDGETS_PREFIX})
set(escaped "tab\there \"quoted\" \${not_a_ref} line\
continued")
set(semi a;b;c)
set(path ${root}/src/${name}.cpp)
target_compile_options(widgets PRIVATE
  "$<$<CXX_COMPILER_ID:GNU,Clang>:-Wall;-Wextra>"
  $<$<CONFIG:Debug>:-O0>)
target_include_directories(widgets PUBLIC
  $<BUILD_INTERFACE:${root}/include>
  $<INSTALL_INTERFACE:include>)
set(list "a\;b" x\;y)
message("line\nbreak\rret")
set(prefixed "${PREFIX_${NAME}}" $ENV{${K}_DIR})
string(REPLACE ";" "," joined "${items}")
set(pair "a;b" "cost $5" "$<CONFIG:Debug>")
