import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).resolve().parent.parent / "start-app.sh"


@unittest.skipIf(sys.platform == "win32", "start-app.bat starts the program on Windows")
class StartScriptTests(unittest.TestCase):
    """The script starts server.py of the folder it lies in, however it was reached."""

    def setUp(self):
        self.place = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.place)
        self.program = self.place / "pad of 龍"
        self.program.mkdir()
        shutil.copy(SCRIPT, self.program / "start-app.sh")
        # In place of the server: tells the folder it was started in.
        (self.program / "server.py").write_text("import os\nprint(os.getcwd())\n", encoding="utf-8")

    def started_in(self, command, folder):
        result = subprocess.run(
            command, cwd=folder, capture_output=True, text=True, timeout=30, check=True
        )
        return Path(result.stdout.removesuffix("\n"))

    def test_started_by_its_own_name_from_anywhere(self):
        script = str(self.program / "start-app.sh")
        self.assertEqual(self.started_in(["sh", script], self.place), self.program)
        self.assertEqual(self.started_in([script], "/"), self.program)
        self.assertEqual(self.started_in(["sh", "start-app.sh"], self.program), self.program)

    def test_started_through_links(self):
        links = self.place / "bin"
        links.mkdir()
        (links / "relative").symlink_to(Path("..") / self.program.name / "start-app.sh")
        (links / "absolute").symlink_to(self.program / "start-app.sh")
        (links / "link to a link").symlink_to("relative")
        for name in ("relative", "absolute", "link to a link"):
            with self.subTest(name):
                self.assertEqual(self.started_in(["sh", str(links / name)], "/"), self.program)
                self.assertEqual(self.started_in(["sh", f"./{name}"], links), self.program)

    def test_a_link_in_a_folder_that_is_reached_through_a_link(self):
        # bin -> settings/shell/bin, and in it pad -> ../../../<program>/start-app.sh.
        real = self.place / "settings" / "shell" / "bin"
        real.mkdir(parents=True)
        (real / "pad").symlink_to(Path("..") / ".." / ".." / self.program.name / "start-app.sh")
        (self.place / "bin").symlink_to(real)
        self.assertEqual(self.started_in(["sh", str(self.place / "bin" / "pad")], "/"), self.program)
        self.assertEqual(self.started_in(["sh", "bin/pad"], self.place), self.program)

    def test_names_that_begin_with_a_dash_are_no_options(self):
        program = self.program.rename(self.place / "-pad")
        (self.place / "-x").symlink_to(Path("-pad") / "start-app.sh")
        for command in (
            ["-pad/start-app.sh"],
            ["sh", "./-pad/start-app.sh"],
            ["sh", "--", "-pad/start-app.sh"],
            ["sh", "--", "-x"],
            ["sh", "./-x"],
        ):
            with self.subTest(command=command):
                self.assertEqual(self.started_in(command, self.place), program)

    def test_names_that_end_with_a_line_break_are_kept_whole(self):
        program = self.program.rename(self.place / "pad\n")
        (self.place / "to the program").symlink_to(Path(program.name) / "start-app.sh")
        (self.place / "link\n").symlink_to("to the program")
        (self.place / "to a link").symlink_to("link\n")
        for script in (program / "start-app.sh", self.place / "to the program", self.place / "to a link"):
            with self.subTest(script=script.name):
                self.assertEqual(self.started_in(["sh", str(script)], "/"), program)

    def test_names_with_signs_that_a_shell_reads_are_kept_as_they_are(self):
        # A link in a folder that begins with "-" leads to the program through a second link.
        (self.place / "-bin").mkdir()
        (self.place / "-bin" / "pad").symlink_to(Path("..") / "link")
        program = self.program
        for name in ("*", "[a]", "$HOME", "`id`", "q'\"", "back\\n", " lead ", "in\nside", "--", "-"):
            program = program.rename(self.place / name)
            (self.place / "link").unlink(missing_ok=True)
            (self.place / "link").symlink_to(Path(name) / "start-app.sh")
            with self.subTest(name=name):
                self.assertEqual(self.started_in(["sh", "--", f"{name}/start-app.sh"], self.place), program)
                self.assertEqual(self.started_in(["./start-app.sh"], program), program)
                self.assertEqual(self.started_in(["sh", "--", "-bin/pad"], self.place), program)

    def test_a_search_path_for_folders_does_not_lead_elsewhere(self):
        # Another folder of the program's name, found first by a shell that looks along CDPATH.
        elsewhere = self.place / "elsewhere"
        decoy = elsewhere / self.program.name
        decoy.mkdir(parents=True)
        (decoy / "server.py").write_text("print('the wrong program')\n", encoding="utf-8")
        result = subprocess.run(
            ["sh", f"{self.program.name}/start-app.sh"], cwd=self.place, capture_output=True, text=True,
            timeout=30, check=True, env={**os.environ, "CDPATH": str(elsewhere)},
        )
        self.assertEqual(result.stdout.strip(), str(self.program))

    def test_found_on_the_path(self):
        links = self.place / "bin"
        links.mkdir()
        (links / "pad").symlink_to(self.program / "start-app.sh")
        result = subprocess.run(
            ["pad"], cwd="/", capture_output=True, text=True, timeout=30, check=True,
            env={**os.environ, "PATH": f"{links}{os.pathsep}{os.environ['PATH']}"},
        )
        self.assertEqual(Path(result.stdout.strip()), self.program)


if __name__ == "__main__":
    unittest.main()
