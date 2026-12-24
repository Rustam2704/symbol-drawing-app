"""The log of the program: the only place of it that writes to stderr or stdout.

A terminal that was closed, a pipe whose reader has ended and a full disk take the log away
while the program goes on serving. No action may fail because it could not be told about.
"""

import sys

# What would drive the terminal that shows the log: the control characters of both halves but
# the line feed, and the marks that break a line or turn the order of the letters around.
ESCAPES = {
    code: f"\\x{code:02x}" if code < 0x100 else f"\\u{code:04x}"
    for code in (
        *range(0x0A), *range(0x0B, 0x20), *range(0x7F, 0xA0),
        0x061C, 0x200E, 0x200F, 0x2028, 0x2029, *range(0x202A, 0x202F), *range(0x2066, 0x206A),
    )
}
_escapes = str.maketrans(ESCAPES)


def say(message, stream=None):
    """Write one message to the log (stderr, or the stream given), as far as there is one.

    Most messages name a file or a folder, and whoever made a folder chose its name. So no
    control character of a message reaches the terminal, and the lines after the first one
    are indented: nothing in a message can pass for another line of the log.
    """
    try:
        stream = sys.stderr if stream is None else stream
        text = "\n    ".join(str(message).translate(_escapes).split("\n"))
        # A name that is no text cannot be written as it is.
        text = text.encode("utf-8", "backslashreplace").decode("utf-8")
        # One write: lines of requests answered at the same time do not get into each other.
        stream.write(f"{text}\n")
        stream.flush()
    except (OSError, ValueError, AttributeError):
        pass
