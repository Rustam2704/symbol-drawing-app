"""The log of the program: the only place of it that writes to stderr or stdout.

A terminal that was closed, a pipe whose reader has ended and a full disk take the log away
while the program goes on serving. No action may fail because it could not be told about.
"""

import sys


def say(message, stream=None):
    """Write one line to the log (stderr, or the stream given), as far as there is one."""
    try:
        stream = sys.stderr if stream is None else stream
        # One write: lines of requests answered at the same time do not get into each other.
        stream.write(f"{message}\n")
        stream.flush()
    except (OSError, ValueError, AttributeError):
        pass
