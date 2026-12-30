#!/bin/sh -
# Starts the drawing pad's server on Linux and macOS; start-app.bat does the same on Windows.
# The program lies where this file does, also when it was started through a link to it.
# The "-" above ends the options of sh: the path of this file, which follows, may begin with one.
# The path begins with "/" or "./" from here on: so no command takes it for an option, cd does
# not look for it along CDPATH, and there is always a "/" to cut the folder off at.
case $0 in
  /*) script=$0 ;;
  *) script=./$0 ;;
esac
while [ -L "$script" ]; do
  # $(...) drops the line breaks at the end, which may belong to the name: the dot keeps them.
  target=$(readlink -n "$script" && echo .) || exit
  target=${target%.}
  case $target in
    /*) script=$target ;;
    *) script=${script%/*}/$target ;;
  esac
done
# The folder as it really lies: a ".." after a link is not the folder the link stands in.
cd -P "${script%/*}/" && exec python3 server.py
