import errno
import os
import subprocess
import sys
import tempfile
import unittest
from io import StringIO
from pathlib import Path
from threading import Event, Thread
from types import SimpleNamespace
from unittest.mock import Mock, patch

import file_lock
from file_lock import hold, try_hold

needs_flock = unittest.skipIf(file_lock.fcntl is None, "the system has no flock")


class FileLockTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / ".lock"

    def hold_in_thread(self):
        """Take the lock in another thread; "taken" is set once it has it."""
        taken = Event()

        def run():
            with hold(self.path):
                taken.set()

        thread = Thread(target=run, daemon=True)
        thread.start()
        self.addCleanup(thread.join, 5)
        self.helper = thread
        return taken

    def test_two_threads_exclude_each_other(self):
        with hold(self.path) as lock:
            self.assertTrue(lock.proves_death)
            taken = self.hold_in_thread()
            self.assertFalse(taken.wait(0.2))
        self.assertTrue(taken.wait(5))

    def test_try_hold_tells_that_somebody_has_the_lock(self):
        with hold(self.path):
            self.assertIsNone(try_hold(self.path))
            with try_hold(self.path.with_name(".other")) as other:
                self.assertTrue(other.proves_death)

    def test_lock_is_free_after_the_holder_and_its_file_is_gone(self):
        for _ in range(2):
            with try_hold(self.path):
                self.assertTrue(self.path.exists())
            self.assertFalse(self.path.exists())
        with self.assertRaises(RuntimeError), hold(self.path):
            raise RuntimeError("broken")
        with try_hold(self.path) as lock:
            self.assertTrue(lock.proves_death)

    def test_error_at_the_release_is_logged_and_the_action_stands(self):
        close = os.close

        def close_and_complain(descriptor):
            close(descriptor)
            raise OSError(errno.EIO, "Input/output error")

        def act():
            with hold(self.path):
                return "done"

        with patch("file_lock.os.close", side_effect=close_and_complain) as closing:
            with patch("sys.stderr", new_callable=StringIO) as log:
                self.assertEqual(act(), "done")
                # The error of the action itself is not hidden by the one of the release.
                with self.assertRaisesRegex(RuntimeError, "broken"), hold(self.path):
                    raise RuntimeError("broken")
        self.assertEqual(closing.call_count, 2)
        lines = log.getvalue().splitlines()
        self.assertEqual(len(lines), 2)
        for line in lines:
            self.assertIn(str(self.path), line)
            self.assertIn("Input/output error", line)
        with try_hold(self.path) as lock:
            self.assertTrue(lock.proves_death)

    @unittest.skipUnless(hasattr(os, "mkfifo"), "the system has no pipes with names")
    def test_a_pipe_under_the_name_of_the_lock_is_an_error_and_keeps_nobody_waiting(self):
        os.mkfifo(self.path)
        answers = []

        def run():
            for take in (hold, try_hold):
                try:
                    with take(self.path):
                        answers.append("held")
                except OSError as error:
                    answers.append((error.errno, error.filename))

        thread = Thread(target=run, daemon=True)
        thread.start()
        thread.join(10)
        self.assertEqual(answers, [(errno.EINVAL, str(self.path))] * 2)
        # Removed by the user, the name is a lock like any other.
        self.path.unlink()
        with hold(self.path):
            self.assertIsNone(try_hold(self.path))

    @unittest.skipUnless(hasattr(os, "O_NOFOLLOW"), "this system follows every link")
    def test_a_link_under_the_name_of_the_lock_is_not_followed(self):
        elsewhere = self.path.with_name("elsewhere")
        os.symlink(elsewhere, self.path)
        answers = []

        def run():
            # To a file that is there, and to none: neither is locked, and none is made there.
            for content in (b"another program's file", None):
                if content is None:
                    elsewhere.unlink()
                else:
                    elsewhere.write_bytes(content)
                for take in (hold, try_hold):
                    try:
                        with take(self.path):
                            answers.append("held")
                    except OSError as error:
                        answers.append((error.errno in (errno.ELOOP, errno.EMLINK), elsewhere.exists()))

        thread = Thread(target=run, daemon=True)
        thread.start()
        thread.join(10)
        self.assertEqual(answers, [(True, True)] * 2 + [(True, False)] * 2)

    def test_missing_folder_is_an_error_and_leaves_nothing_locked(self):
        path = self.path.parent / "missing" / ".lock"
        with self.assertRaises(FileNotFoundError):
            hold(path)
        path.parent.mkdir()
        with try_hold(path) as lock:
            self.assertTrue(lock.proves_death)

    def test_lock_of_a_killed_program_is_free_although_its_file_stays(self):
        script = "import sys, file_lock\nwith file_lock.hold(sys.argv[1]):\n    print(flush=True)\n    sys.stdin.read()"
        program = subprocess.Popen(
            [sys.executable, "-B", "-c", script, str(self.path)],
            cwd=Path(file_lock.__file__).parent, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        )
        with program:
            try:
                program.stdout.readline()
                self.assertIsNone(try_hold(self.path))
            finally:
                program.kill()
        self.assertTrue(self.path.exists())
        with try_hold(self.path) as lock:
            self.assertTrue(lock.proves_death)

    @needs_flock
    def test_file_removed_by_the_former_holder_is_not_taken_for_the_lock(self):
        with open(self.path, "wb") as other_program:
            file_lock.fcntl.flock(other_program, file_lock.fcntl.LOCK_EX)
            self.assertIsNone(try_hold(self.path))
            waiting = Event()
            flock = file_lock.fcntl.flock

            def announced(*args):
                waiting.set()
                return flock(*args)

            named = []

            def run():
                with hold(self.path):
                    named.append(self.path.exists())

            with patch("file_lock.fcntl.flock", side_effect=announced):
                thread = Thread(target=run, daemon=True)
                thread.start()
                self.assertTrue(waiting.wait(5))
                self.path.unlink()
                other_program.close()
                thread.join(5)
        self.assertEqual(named, [True])

    @needs_flock
    def test_file_system_that_locks_only_files_opened_for_writing_still_proves_death(self):
        real_flock = file_lock.fcntl.flock

        def flock_of_nfs(descriptor, operation):
            access = file_lock.fcntl.fcntl(descriptor, file_lock.fcntl.F_GETFL) & os.O_ACCMODE
            if access == os.O_RDONLY:
                raise OSError(errno.EBADF, "Bad file descriptor")
            return real_flock(descriptor, operation)

        with patch.object(file_lock.fcntl, "flock", side_effect=flock_of_nfs):
            with hold(self.path) as lock:
                self.assertTrue(lock.proves_death)
                self.assertIsNone(try_hold(self.path))
        self.assertFalse(self.path.exists())

    @needs_flock
    def test_lock_file_of_another_user_on_such_a_file_system_gives_no_lock_and_no_error(self):
        self.path.write_bytes(b"")
        real_open = os.open

        def open_as_a_stranger(path, flags, *rest):
            if flags & os.O_ACCMODE != os.O_RDONLY:
                raise PermissionError(errno.EACCES, "Permission denied", str(path))
            return real_open(path, flags, *rest)

        refused = OSError(errno.EBADF, "Bad file descriptor")
        with patch("file_lock.fcntl.flock", side_effect=refused), \
                patch("file_lock.os.open", side_effect=open_as_a_stranger):
            with hold(self.path) as lock:
                self.assertFalse(lock.proves_death)
        # Not made by this call and not proven to be nobody's: it stays.
        self.assertTrue(self.path.exists())

    @needs_flock
    def test_disk_without_locks_that_complains_about_closing_a_written_file_does_not_fail(self):
        real_close = os.close

        def close_like_such_a_disk(descriptor):
            access = file_lock.fcntl.fcntl(descriptor, file_lock.fcntl.F_GETFL) & os.O_ACCMODE
            real_close(descriptor)
            if access != os.O_RDONLY:
                raise OSError(errno.EIO, "Input/output error")

        refused = OSError(errno.ENOLCK, "No locks available")
        errors = StringIO()
        with patch("file_lock.fcntl.flock", side_effect=refused), \
                patch("file_lock.os.close", side_effect=close_like_such_a_disk), \
                patch("sys.stderr", errors):
            with hold(self.path) as lock:
                self.assertFalse(lock.proves_death)
        self.assertIn("closed with an error", errors.getvalue())
        self.assertFalse(self.path.exists())

    @needs_flock
    def test_complaint_of_the_disk_with_the_log_closed_still_leaves_the_lock_free(self):
        real_close = os.close

        def close_like_such_a_disk(descriptor):
            real_close(descriptor)
            raise OSError(errno.EIO, "Input/output error")

        closed_log = StringIO()
        closed_log.close()
        with patch("file_lock.os.close", side_effect=close_like_such_a_disk), patch("sys.stderr", closed_log):
            with hold(self.path) as lock:
                self.assertTrue(lock.proves_death)
        # Nothing of the first holder is left: the lock is given at once.
        held = try_hold(self.path)
        self.assertIsNotNone(held)
        held.__exit__(None, None, None)

    @needs_flock
    def test_folder_gone_between_the_two_openings_is_told_to_the_caller(self):
        real_open = os.open

        def open_after_the_folder_went(path, flags, *rest):
            if flags & os.O_ACCMODE != os.O_RDONLY:
                raise FileNotFoundError(errno.ENOENT, "No such file or directory", str(path))
            return real_open(path, flags, *rest)

        refused = OSError(errno.EBADF, "Bad file descriptor")
        opened_before = len(os.listdir("/proc/self/fd")) if os.path.isdir("/proc/self/fd") else None
        with patch("file_lock.fcntl.flock", side_effect=refused), \
                patch("file_lock.os.open", side_effect=open_after_the_folder_went):
            with self.assertRaises(FileNotFoundError):
                hold(self.path)
        if opened_before is not None:
            self.assertEqual(len(os.listdir("/proc/self/fd")), opened_before)
        # The lock of the threads is free again.
        with hold(self.path):
            pass

    @needs_flock
    def test_file_system_without_locks_keeps_only_threads_out_and_says_so(self):
        refused = OSError(errno.ENOLCK, "No locks available")
        with patch("file_lock.fcntl.flock", side_effect=refused):
            with hold(self.path) as lock:
                self.assertFalse(lock.proves_death)
                self.assertIsNone(try_hold(self.path))
                taken = self.hold_in_thread()
                self.assertFalse(taken.wait(0.2))
            self.assertTrue(taken.wait(5))
            # The helper removes the file it has made when it lets go: only then is a file here
            # one that this test has put.
            self.helper.join(5)
            # The file may be in use by another program.
            self.path.write_bytes(b"")
            with hold(self.path):
                pass
            self.assertTrue(self.path.exists())

    def test_the_calls_of_windows(self):
        taken = OSError(errno.EACCES, "Permission denied")
        gave_up = OSError(errno.EDEADLK, "Resource deadlock avoided")
        refused = OSError(errno.EINVAL, "Invalid argument")
        windows = SimpleNamespace(LK_NBLCK="try", LK_LOCK="wait", LK_UNLCK="unlock", locking=Mock())
        with patch("file_lock.fcntl", None), patch("file_lock.msvcrt", windows):
            for answers, call, proves_death, modes in (
                ([None, None], hold, True, ["try", "unlock"]),
                ([taken, gave_up, None, None], hold, True, ["try", "wait", "wait", "unlock"]),
                # A refusal is believed only for a file opened for writing as well.
                ([refused, refused], hold, False, ["try", "try"]),
            ):
                with self.subTest(modes=modes):
                    windows.locking = Mock(side_effect=answers)
                    with call(self.path) as lock:
                        self.assertEqual(lock.proves_death, proves_death)
                    self.assertEqual([call.args[1] for call in windows.locking.mock_calls], modes)
                    self.assertFalse(self.path.exists())
            windows.locking = Mock(side_effect=[taken])
            self.assertIsNone(try_hold(self.path))

    @needs_flock
    def test_the_file_is_removed_while_it_is_still_locked(self):
        unlink = os.unlink
        free_at_removal = []

        def look_and_unlink(path):
            with open(path, "rb") as other_program:
                try:
                    file_lock.fcntl.flock(other_program, file_lock.fcntl.LOCK_EX | file_lock.fcntl.LOCK_NB)
                    free_at_removal.append(True)
                except BlockingIOError:
                    free_at_removal.append(False)
            unlink(path)

        with patch("file_lock.os.unlink", side_effect=look_and_unlink):
            with hold(self.path):
                pass
        self.assertEqual(free_at_removal, [False])

    @needs_flock
    def test_thread_that_waited_behind_a_refused_try_gets_the_lock(self):
        open_and_lock = file_lock._open_and_lock
        taken = Event()

        def run():
            with hold(self.path):
                taken.set()

        waiter = Thread(target=run, daemon=True)

        def waiter_arrives_meanwhile(path, wait):
            if not wait:
                waiter.start()
                waiter.join(0.2)
            return open_and_lock(path, wait)

        with open(self.path, "wb") as other_program:
            file_lock.fcntl.flock(other_program, file_lock.fcntl.LOCK_EX)
            with patch("file_lock._open_and_lock", side_effect=waiter_arrives_meanwhile):
                self.assertIsNone(try_hold(self.path))
        self.assertTrue(taken.wait(5))

    def test_lock_is_free_after_an_error_that_is_still_kept(self):
        path = self.path.parent / "missing" / ".lock"
        try:
            hold(path)
        except FileNotFoundError as error:
            # The traceback keeps the locals of the failed call alive.
            kept = error
        path.parent.mkdir()
        lock = try_hold(path)
        self.assertIsNotNone(lock, kept)
        with lock:
            pass

    @needs_flock
    def test_no_descriptor_stays_open_where_only_writable_files_are_locked(self):
        real_flock, real_open = file_lock.fcntl.flock, os.open
        opened = []

        def flock_of_nfs(descriptor, operation):
            if file_lock.fcntl.fcntl(descriptor, file_lock.fcntl.F_GETFL) & os.O_ACCMODE == os.O_RDONLY:
                raise OSError(errno.EBADF, "Bad file descriptor")
            return real_flock(descriptor, operation)

        def noted_open(*args):
            opened.append(real_open(*args))
            return opened[-1]

        with patch("file_lock.fcntl.flock", side_effect=flock_of_nfs), \
                patch("file_lock.os.open", side_effect=noted_open):
            with hold(self.path):
                pass
        self.assertEqual(len(opened), 2)
        for descriptor in opened:
            with self.assertRaises(OSError):
                os.fstat(descriptor)

    @needs_flock
    def test_waiter_lets_go_of_the_removed_file(self):
        flock = file_lock.fcntl.flock
        waiting = Event()

        def announced(*args):
            waiting.set()
            return flock(*args)

        def run():
            with hold(self.path):
                pass

        with open(self.path, "wb") as holder:
            flock(holder, file_lock.fcntl.LOCK_EX)
            # A second program that waits for the same file.
            with open(self.path, "rb") as second:
                with patch("file_lock.fcntl.flock", side_effect=announced):
                    thread = Thread(target=run, daemon=True)
                    thread.start()
                    self.assertTrue(waiting.wait(5))
                    self.path.unlink()
                    holder.close()
                    thread.join(5)
                # Raises if the waiter still has the lock of the removed file.
                flock(second, file_lock.fcntl.LOCK_EX | file_lock.fcntl.LOCK_NB)


if __name__ == "__main__":
    unittest.main()
