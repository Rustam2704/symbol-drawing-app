import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Run from here, so that one command reports both suites even when the other one fails.
test("Python tests pass", () => {
  const python = process.platform === "win32" ? "python" : "python3";
  const result = spawnSync(python, ["-m", "unittest", "discover", "-s", "tests", "-p", "test_*.py"], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr || String(result.error));
});
