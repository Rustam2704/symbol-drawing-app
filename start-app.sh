#!/bin/sh
# Starts the drawing pad's server on Linux and macOS; start-app.bat does the same on Windows.
# The program lies where this file does, also when it was started through a link to it.
script=$0
while [ -L "$script" ]; do
  target=$(readlink "$script")
  case $target in
    /*) script=$target ;;
    *) script=$(dirname "$script")/$target ;;
  esac
done
cd "$(dirname "$script")" && exec python3 server.py
