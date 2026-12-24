#!/bin/sh
# Starts the drawing pad's server on Linux and macOS; start-app.bat does the same on Windows.
cd "$(dirname "$0")" && exec python3 server.py
