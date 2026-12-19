cmake_minimum_required(VERSION 3.20)
project(Widgets VERSION 1.4.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(WIDGETS_SOURCES
  src/main.cpp
  src/widget.cpp
  src/layout.cpp
)

option(WIDGETS_BUILD_TESTS "Build the test suite" OFF)
set(WIDGETS_PREFIX "/opt/widgets" CACHE PATH "Install prefix")

add_library(widgets STATIC ${WIDGETS_SOURCES})
target_include_directories(widgets PUBLIC include PRIVATE src)
target_compile_definitions(widgets PRIVATE WIDGETS_VERSION="${PROJECT_VERSION}")
target_link_libraries(widgets PUBLIC Threads::Threads)

add_executable(widgets-demo demo/main.cpp)
target_link_libraries(widgets-demo PRIVATE widgets)

install(TARGETS widgets widgets-demo
  RUNTIME DESTINATION bin
  ARCHIVE DESTINATION lib)
