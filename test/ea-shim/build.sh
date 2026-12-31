#!/bin/sh
# Turns each .mq5 file into C++ and compiles it against mql5.h.
set -e
cd "$(dirname "$0")"
mkdir -p build
for ea in PulseBridge PulseLead PulseFollower; do
  src=../../mt5/$ea.mq5
  {
    echo '#include "../mql5.h"'
    # MQL5 allows calling functions before they are defined, so collect prototypes first.
    sed -E -e '/^#property/d' -e 's/"([^"\\]|\\.)*"/string(&)/g' \
      -e 's/^input +([A-Za-z_]+) +([A-Za-z]+) *= *([^;]+);/\1 \2 = (\1)setting("\2", (SETTING_\1)(\3));/' \
      -e 's/const ([A-Za-z_]+) &([A-Za-z_]+)\[\]/const Array<\1> \&\2/g' \
      -e 's/([A-Za-z_]+) &([A-Za-z_]+)\[\]/Array<\1> \&\2/g' \
      -e 's/([A-Za-z_]+) +([A-Za-z_]+)\[\]/Array<\1> \2/g' "$src" > build/$ea.body
    echo 'typedef string SETTING_string; typedef double SETTING_double; typedef long SETTING_long; typedef int SETTING_int; typedef bool SETTING_bool; typedef int SETTING_ENUM_SIZING;'
    awk '/^(int|void|bool|string|double|long|uint|ENUM_ORDER_TYPE_FILLING) [A-Za-z]+\(.*\)$/ {print $0 ";"}' build/$ea.body
    echo 'extern string g_note;'
    cat build/$ea.body
    cat main.inc
  } > build/$ea.cpp
  c++ -std=c++17 -O1 -w -o build/$ea build/$ea.cpp &
done
wait
