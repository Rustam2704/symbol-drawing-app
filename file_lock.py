"""A lock between threads and programs that cannot stay behind a dead holder.

The operating system owns the lock and takes it back when the holder ends, however it ends.
The lock file is only the thing that is locked: a file left by a killed program is not a lock.
The holder removes the file when it is done.
"""

import errno
import os
import stat
import threading
import weakref
from contextlib import suppress

from program_log import say

try:
    import fcntl
except ImportError:
    fcntl = None
try:
    import msvcrt
except ImportError:
    msvcrt = None

# One lock of this process for every lock file, as long as anybody uses it. It is all there is
# where the file system refuses locks.
_thread_locks = weakref.WeakValueDictionary()
_thread_locks_access = threading.Lock()


def hold(path):
    """Take the lock of the file "path", made if missing, and wait while somebody has it.

    Use as "with hold(path) as lock". Where the file system refuses locks, only the threads of
    this process are kept out: lock.proves_death is false then, another program may be at work
    right now, and the caller must not remove anything it did not make itself.
    """
    return _take(path, wait=True)


def try_hold(path):
    """The same without waiting: None when somebody has the lock."""
    try:
        return _take(path, wait=False)
    except BlockingIOError:
        return None


class HeldLock:
    def __init__(self, path, descriptor, thread_lock, is_new, proves_death):
        self._path = path
        self._descriptor = descriptor
        self._thread_lock = thread_lock
        self._is_new = is_new
        # True: whoever had this lock before has released it or is dead.
        self.proves_death = proves_death

    def __enter__(self):
        return self

    def __exit__(self, *_error):
        try:
            if fcntl:
                # Removed while still locked: afterwards it could be the lock of the next holder.
                self._remove_file()
                self._close()
            else:
                # Windows removes no open file, so here the next holder's file is safe by itself.
                self._close()
                self._remove_file()
        finally:
            self._thread_lock.release()

    def _close(self):
        # Closing ends the lock whatever it answers. What was done under the lock is done:
        # a complaint of the disk about the lock file must not be taken for its failure.
        for release in (self._unlock_on_windows, lambda: os.close(self._descriptor)):
            try:
                release()
            except OSError as error:
                say(f"The lock file {self._path} was released with an error: {error}")

    def _unlock_on_windows(self):
        if not fcntl and self.proves_death:
            msvcrt.locking(self._descriptor, msvcrt.LK_UNLCK, 1)

    def _remove_file(self):
        if self.proves_death or self._is_new:
            # A file that has to stay does no harm: it is not a lock.
            with suppress(OSError):
                os.unlink(self._path)


def _take(path, wait):
    thread_lock = _thread_lock(path)
    if not thread_lock.acquire(blocking=wait):
        raise BlockingIOError(errno.EAGAIN, "The lock is taken", str(path))
    try:
        made = False
        while True:
            descriptor, is_new, is_locked = _open_and_lock(path, wait)
            made = made or is_new
            try:
                if not is_locked or _is_still_named(descriptor, path):
                    return HeldLock(path, descriptor, thread_lock, made, is_locked)
            except BaseException:
                _discard(descriptor, path)
                raise
            # The former holder removed the file while this one waited for it.
            _discard(descriptor, path)
    except BaseException:
        thread_lock.release()
        raise


def _thread_lock(path):
    # Found out before the common lock is taken: a disk that hangs must not stop the others.
    key = os.path.normcase(os.path.realpath(path))
    with _thread_locks_access:
        lock = _thread_locks.get(key)
        if lock is None:
            lock = _thread_locks[key] = threading.Lock()
        return lock


# What opening for writing answers when the file is another user's or the disk takes no writing.
_NOT_WRITABLE = {errno.EACCES, errno.EPERM, errno.EROFS}


def _open_and_lock(path, wait):
    """Return the descriptor of the lock file, whether this call has made the file, and whether
    the system holds the lock on it."""
    # Nothing is ever written to the file. Read-only first: a disk that cannot rewrite files in
    # place complains about a file opened for writing when it is closed.
    descriptor, is_new = _open(path, os.O_RDONLY)
    try:
        if _lock_descriptor(descriptor, wait):
            return descriptor, is_new, True
        # Some file systems (NFS) lock for a single holder only a file opened for writing.
        try:
            writable, is_made_now = _open(path, os.O_RDWR)
        except OSError as error:
            if error.errno not in _NOT_WRITABLE:
                # A folder that is gone, a disk that fails: the caller has to know.
                raise
            return descriptor, is_new, False
    except BaseException:
        _discard(descriptor, path)
        raise
    try:
        is_locked = _lock_descriptor(writable, wait)
    except BaseException:
        _discard(descriptor, path)
        _discard(writable, path)
        raise
    # Without a lock the read-only descriptor is the one to keep.
    kept, unused = (writable, descriptor) if is_locked else (descriptor, writable)
    _discard(unused, path)
    return kept, is_new or is_made_now, is_locked


def _discard(descriptor, path):
    """Close a descriptor that is not, or no longer, the lock: what the disk answers decides nothing."""
    try:
        os.close(descriptor)
    except OSError as error:
        say(f"The lock file {path} was closed with an error: {error}")


def _open(path, access):
    """Return the descriptor of the lock file and whether this call has made the file.

    OSError for anything but an ordinary file under its name: this program has made no such
    thing, and a pipe put there would keep whoever opens it waiting for its other end.
    """
    # Neither following a link, nor waiting for a pipe, nor taking a terminal for one's own.
    careful = (getattr(os, name, 0) for name in ("O_NOFOLLOW", "O_NONBLOCK", "O_NOCTTY"))
    flags = access | os.O_CREAT | sum(careful)
    try:
        return os.open(path, flags | os.O_EXCL, 0o666), True
    except FileExistsError:
        descriptor = os.open(path, flags, 0o666)
    try:
        is_ordinary = stat.S_ISREG(os.fstat(descriptor).st_mode)
    except BaseException:
        _discard(descriptor, path)
        raise
    if not is_ordinary:
        _discard(descriptor, path)
        raise OSError(errno.EINVAL, "The lock file is no ordinary file. Remove it", str(path))
    return descriptor, False


def _is_still_named(descriptor, path):
    if not fcntl:
        # Windows removes no open file.
        return True
    try:
        return os.path.samestat(os.fstat(descriptor), os.lstat(path))
    except FileNotFoundError:
        return False


def _lock_descriptor(descriptor, wait):
    """Return False when the file system refuses locks; BlockingIOError when the lock is taken."""
    if fcntl:
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX if wait else fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise
        except OSError:
            return False
        return True
    if msvcrt:
        return _lock_descriptor_on_windows(descriptor, wait)
    return False


def _lock_descriptor_on_windows(descriptor, wait):
    # The first try does not wait: only its error tells a taken lock from a refused one.
    mode = msvcrt.LK_NBLCK
    while True:
        try:
            msvcrt.locking(descriptor, mode, 1)
            return True
        except OSError as error:
            # EDEADLK: LK_LOCK, the call that waits, gives up after ten seconds.
            if error.errno not in {errno.EACCES, errno.EDEADLK}:
                return False
            if not wait:
                raise BlockingIOError(errno.EAGAIN, "The lock is taken") from error
        mode = msvcrt.LK_LOCK
