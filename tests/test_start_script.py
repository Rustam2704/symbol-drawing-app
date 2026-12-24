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
        return Path(result.stdout.strip())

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
