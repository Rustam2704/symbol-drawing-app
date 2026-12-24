"""What one name in a folder stands for, without taking "cannot look" for "nothing there"."""

import os
import stat

FILE = "file"
OTHER = "other"
GONE = "gone"


def examine_entry(path):
    """Return FILE (an ordinary file, through links), OTHER (anything else or unreadable) or GONE.

    Raise ValueError when the folder of the entry cannot be entered: then nothing can be known
    about any of its entries. `lstat` needs nothing from an ordinary entry, only the right to
    enter the folders on the way, so its refusal is nearly always a refusal of the folder; the
    folder is asked itself, because some file systems refuse single entries. `stat` follows
    links, and its failure concerns this one entry.
    """
    try:
        os.lstat(path)
    except (FileNotFoundError, NotADirectoryError):
        return GONE
    except PermissionError:
        folder = os.path.dirname(path)
        try:
            # "." lies in the folder like any entry of it.
            os.lstat(os.path.join(folder, "."))
        except PermissionError:
            raise ValueError(f"No permission to look into the folder {folder}") from None
        except OSError:
            pass
        return OTHER
    except (OSError, ValueError):
        return OTHER
    try:
        is_file = stat.S_ISREG(os.stat(path).st_mode)
    except (OSError, ValueError):
        return OTHER
    return FILE if is_file else OTHER
