"""What one name in a folder stands for, without taking "cannot look" for "nothing there"."""

import os
import stat

FILE = "file"
OTHER = "other"
GONE = "gone"


def examine_entry(path):
    """Return FILE (an ordinary file, through links), OTHER (anything else or unreadable) or GONE.

    Raise ValueError when the folder of the entry cannot be entered: then nothing can be known
    about any of its entries. `lstat` needs nothing from the entry itself, only the right to
    enter the folders on the way, so a refusal of it is a refusal of the folder. `stat` follows
    links, and its failure concerns this one entry.
    """
    try:
        os.lstat(path)
    except (FileNotFoundError, NotADirectoryError):
        return GONE
    except PermissionError:
        raise ValueError(f"No permission to look into the folder {path.parent}") from None
    except (OSError, ValueError):
        return OTHER
    try:
        is_file = stat.S_ISREG(os.stat(path).st_mode)
    except (OSError, ValueError):
        return OTHER
    return FILE if is_file else OTHER
