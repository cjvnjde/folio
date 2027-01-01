#!/usr/bin/env python3
"""Unit and security tests for sandbox/server.py."""

from __future__ import annotations

import base64
import http.client
import json
import os
import pathlib
import sys
import tempfile
import threading
import time
import unittest

import server


PNG_1X1 = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)


class SandboxServerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.tmp_path = pathlib.Path(self.tmp.name)
        self.work_dir = self.tmp_path / "work"
        self.runner = server.SandboxRunner(work_dir=self.work_dir, mpl_cache_dir=None, default_timeout=5.0)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_basic_math_and_result_json(self) -> None:
        resp = self.runner.execute(
            {
                "code": (
                    "import json, math\n"
                    "print('hello', round(math.pi, 4))\n"
                    "with open('outputs/result.json', 'w') as f:\n"
                    "    json.dump({'sum': 2 + 2}, f)\n"
                )
            }
        )
        self.assertTrue(resp["ok"])
        self.assertEqual(resp["exitCode"], 0)
        self.assertFalse(resp["timedOut"])
        self.assertEqual(resp["stdout"].strip(), "hello 3.1416")
        self.assertEqual(resp["result"], {"sum": 4})

    def test_a_result_that_is_no_json_keeps_the_rest(self) -> None:
        for bad in ('{"p": NaN}', '{"p": 1e999}', '{"t": "a\\ud800b"}', "[" * 16000 + "]" * 16000, "{"):
            with self.subTest(bad[:20]):
                resp = self.runner.execute({"code": f"open('outputs/result.json', 'w').write({bad!r})\nprint('p-values')"})
                self.assertTrue(resp["ok"])
                self.assertEqual(resp["stdout"], "p-values\n")
                self.assertNotIn("result", resp)
                self.assertIn("result.json: invalid JSON", resp["omittedOutputs"][0])

    def test_nesting_has_the_same_limit_in_every_python(self) -> None:
        self.addCleanup(sys.setrecursionlimit, sys.getrecursionlimit())
        sys.setrecursionlimit(10_000)  # newer versions read deep nesting without that
        value, reason = server.parse_result(b'{"a": ' + b"[" * 1500 + b"]" * 1500 + b"}")
        self.assertIsNone(value)
        self.assertIn("invalid JSON", reason or "")
        value, reason = server.parse_result(b"[" * 200 + b"]" * 200)
        self.assertIsNotNone(value)
        self.assertIsNone(reason)

    def test_readonly_inputs_and_outputs(self) -> None:
        csv_bytes = b"x,y\n1,10\n2,20\n"
        resp = self.runner.execute(
            {
                "files": [
                    {
                        "path": "Lab/data.csv",
                        "data": base64.b64encode(csv_bytes).decode("ascii"),
                    }
                ],
                "code": (
                    "import csv\n"
                    "with open('inputs/Lab/data.csv') as f:\n"
                    "    rows = list(csv.DictReader(f))\n"
                    "total = sum(int(r['y']) for r in rows)\n"
                    "print('total=', total)\n"
                    "# Verify inputs are read-only.\n"
                    "try:\n"
                    "    open('inputs/Lab/data.csv', 'w').write('hacked')\n"
                    "    raise SystemExit(99)\n"
                    "except PermissionError:\n"
                    "    print('readonly-ok')\n"
                    "with open('outputs/summary.csv', 'w') as f:\n"
                    "    f.write(f'total\\n{total}\\n')\n"
                    f"open('outputs/plot.png', 'wb').write({PNG_1X1!r})\n"
                ),
            }
        )
        self.assertTrue(resp["ok"], resp)
        self.assertIn("total= 30", resp["stdout"])
        self.assertIn("readonly-ok", resp["stdout"])
        names = [o["name"] for o in resp["outputs"]]
        self.assertEqual(names, ["plot.png", "summary.csv"])
        by_name = {o["name"]: o for o in resp["outputs"]}
        self.assertEqual(by_name["plot.png"]["mimeType"], "image/png")
        self.assertEqual(base64.b64decode(by_name["plot.png"]["data"]), PNG_1X1)
        self.assertEqual(by_name["summary.csv"]["mimeType"], "text/csv")
        self.assertEqual(base64.b64decode(by_name["summary.csv"]["data"]), b"total\n30\n")
        # Work dir must be wiped clean after execution.
        self.assertEqual(list(self.work_dir.iterdir()), [])

    def test_rejects_path_traversal_and_invalid_inputs(self) -> None:
        for bad in ("../etc/passwd", "/etc/passwd", "a/../b.csv", "a\\b.csv", "a//b.csv", ""):
            with self.assertRaises(ValueError):
                self.runner.execute({"code": "print(1)", "files": [{"path": bad, "data": ""}]})

    def test_blocks_symlink_escape_and_forged_png_in_outputs(self) -> None:
        secret = self.tmp_path / "secret.txt"
        secret.write_text("TOP_SECRET", encoding="utf-8")
        resp = self.runner.execute(
            {
                "code": (
                    "import os\n"
                    f"os.symlink({str(secret)!r}, 'outputs/leak.txt')\n"
                    "open('outputs/fake.png', 'wb').write(b'not a png')\n"
                    "open('outputs/evil.sh', 'w').write('echo hi')\n"
                )
            }
        )
        self.assertTrue(resp["ok"])
        self.assertNotIn("outputs", resp)
        omitted = "\n".join(resp.get("omittedOutputs", []))
        self.assertIn("leak.txt", omitted)
        self.assertIn("fake.png", omitted)
        self.assertIn("evil.sh", omitted)

    def test_names_only_some_of_many_omitted_outputs(self) -> None:
        resp = self.runner.execute({"code": "for i in range(60): open(f'outputs/{i:03}.npy', 'w').close()"})
        omitted = resp["omittedOutputs"]
        self.assertEqual(len(omitted), server.MAX_OMITTED + 1)
        self.assertEqual(omitted[-1], f"and {60 - server.MAX_OMITTED} more")

    def test_a_named_pipe_in_outputs_does_not_block(self) -> None:
        # In a thread, because the lock would be held forever.
        done: list[dict] = []
        code = "import os\nos.mkfifo('outputs/data.csv')\nos.mkfifo('outputs/result.json')"
        run = threading.Thread(target=lambda: done.append(self.runner.execute({"code": code})), daemon=True)
        run.start()
        run.join(timeout=10)
        self.assertEqual(
            [resp["omittedOutputs"] for resp in done],
            [["data.csv: not a regular file", "result.json: not a regular file"]],
        )

    def test_timeout_kills_process_group(self) -> None:
        resp = self.runner.execute(
            {
                "timeoutMs": 1000,
                "code": (
                    "import subprocess, sys, time\n"
                    "subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n"
                    "while True:\n"
                    "    time.sleep(0.1)\n"
                ),
            }
        )
        self.assertFalse(resp["ok"])
        self.assertTrue(resp["timedOut"])

    def test_busy_threads_run_into_the_time_limit(self) -> None:
        resp = self.runner.execute(
            {
                "timeoutMs": 2000,
                "code": (
                    "import hashlib, threading\n"
                    "data = bytes(1 << 26)\n"
                    "def work():\n"
                    "    while True:\n"
                    "        hashlib.sha256(data).digest()\n"
                    "for _ in range(4):\n"
                    "    threading.Thread(target=work).start()\n"
                ),
            }
        )
        self.assertFalse(resp["ok"])
        self.assertTrue(resp["timedOut"], resp)

    def test_a_client_that_hangs_up_ends_its_script(self) -> None:
        srv = server.create_server("", "127.0.0.1:0", self.runner)
        threading.Thread(target=srv.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()
        started, waited = self.tmp_path / "started", self.tmp_path / "waited"

        def send(code: str) -> http.client.HTTPConnection:
            conn = http.client.HTTPConnection("127.0.0.1", srv.server_address[1], timeout=10.0)
            body = json.dumps({"code": code, "timeoutMs": 60_000}).encode("utf-8")
            conn.request("POST", "/execute", body=body, headers={"Content-Type": "application/json"})
            return conn

        try:
            first = send(f"import time\nopen({str(started)!r}, 'w').close()\ntime.sleep(60)")
            while not started.exists():
                time.sleep(0.01)
            second = send(f"open({str(waited)!r}, 'w').close()")
            second.close()
            first.close()
            third = send("print('next')")
            self.assertEqual(json.loads(third.getresponse().read())["stdout"], "next\n")
            third.close()
            self.assertFalse(waited.exists())
        finally:
            srv.shutdown()
            srv.server_close()

    def test_runtime_exception_returns_stderr(self) -> None:
        resp = self.runner.execute({"code": "1 / 0"})
        self.assertFalse(resp["ok"])
        self.assertFalse(resp["timedOut"])
        self.assertNotEqual(resp["exitCode"], 0)
        self.assertIn("ZeroDivisionError", resp["stderr"])

    def test_stdout_truncation(self) -> None:
        resp = self.runner.execute({"code": "print('a' * 100000)"})
        self.assertTrue(resp["ok"])
        self.assertTrue(resp["stdoutTruncated"])
        self.assertLessEqual(len(resp["stdout"].encode("utf-8")), server.MAX_STREAM_RETURN_BYTES)

    def test_a_script_can_not_lock_the_next_one_out(self) -> None:
        for code in (
            "import os; os.chmod('outputs', 0)",
            "import os; os.makedirs('outputs/a/b'); os.chmod('outputs/a', 0)",
            "import os; os.chmod('.', 0)",
            "import os; os.rmdir('outputs'); os.mkfifo('outputs')",
        ):
            with self.subTest(code=code):
                try:
                    self.runner.execute({"code": code})
                except OSError:
                    pass  # Only what the script left behind counts here.
                self.assertEqual(list(self.work_dir.iterdir()), [])
                after = self.runner.execute({"code": "open('outputs/a.txt', 'w').write('ok')"})
                self.assertEqual([one["name"] for one in after["outputs"]], ["a.txt"])

    def test_a_script_leaves_nothing_for_the_next_one(self) -> None:
        shared, others = self.tmp_path / "shared", self.tmp_path / "others"
        shared.mkdir()
        others.mkdir()
        (others / "kept.txt").write_text("not from a script")
        socket_path = shared / "sandbox.sock"
        socket_path.touch()
        runner = server.SandboxRunner(
            work_dir=self.work_dir,
            mpl_cache_dir=None,
            default_timeout=5.0,
            shared_dirs=(shared, self.tmp_path / "missing"),
            socket_path=socket_path,
        )
        runner.execute(
            {
                "code": (
                    "import os\n"
                    f"os.chdir({str(shared)!r})\n"
                    "open('note.txt', 'w').write('left behind')\n"
                    "os.makedirs('a/b')\n"
                    "open('a/b/more.txt', 'w').close()\n"
                    f"os.symlink({str(others)!r}, 'link')\n"
                    "os.chmod('a', 0)\n"
                )
            }
        )
        self.assertEqual(list(shared.iterdir()), [socket_path])
        self.assertTrue((others / "kept.txt").exists())

    def test_a_process_that_got_away_keeps_no_output(self) -> None:
        resp = self.runner.execute(
            {
                "code": (
                    "import subprocess, sys\n"
                    "print('important', flush=True)\n"
                    "print('a warning', file=sys.stderr, flush=True)\n"
                    "subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(6)'], start_new_session=True)\n"
                )
            }
        )
        self.assertTrue(resp["ok"])
        self.assertEqual((resp["stdout"], resp["stderr"]), ("important\n", "a warning\n"))

    @unittest.skipUnless(sys.platform == "linux", "only Linux tells which process started which")
    def test_a_process_that_got_away_ends_with_its_script(self) -> None:
        resp = self.runner.execute(
            {
                "code": (
                    "import subprocess, sys\n"
                    "child = 'import subprocess, sys, time; '\\\n"
                    "    'print(subprocess.Popen(sys.argv[1:], start_new_session=True).pid, flush=True); time.sleep(60)'\n"
                    "sleep = [sys.executable, '-c', 'import time; time.sleep(60)']\n"
                    "first = subprocess.Popen([sys.executable, '-c', child, *sleep], start_new_session=True, stdout=subprocess.PIPE)\n"
                    "print(first.pid, first.stdout.readline().decode())\n"
                )
            }
        )
        pids = [int(pid) for pid in resp["stdout"].split()]
        self.assertEqual(len(pids), 2, resp)
        for pid in pids:
            with self.assertRaises(ProcessLookupError):
                os.kill(pid, 0)

    def test_finds_the_whole_family_of_a_process(self) -> None:
        parents = {1: 0, 5: 1, 9: 1, 12: 5, 13: 12, 14: 13, 20: 9, 7: 5}
        self.assertEqual(sorted(server.descendants(5, parents)), [7, 12, 13, 14])
        self.assertEqual(server.descendants(14, parents), [])

    def test_a_script_has_its_limits(self) -> None:
        resp = self.runner.execute(
            {
                "timeoutMs": 3000,
                "code": (
                    "import os, resource as r\n"
                    "print(*[r.getrlimit(k)[0] for k in (r.RLIMIT_CPU, r.RLIMIT_FSIZE, r.RLIMIT_NOFILE)])\n"
                    "print(os.getsid(0) == os.getpid())\n"
                ),
            }
        )
        cpu = server.MAX_THREADS * 3 + 2
        self.assertEqual(resp["stdout"], f"{cpu} {server.MAX_FILE_WRITE_BYTES} {server.MAX_OPEN_FILES}\nTrue\n")

    def test_a_long_stderr_keeps_the_traceback(self) -> None:
        for lines in (400, 4000):  # over what is returned, and over what is read
            with self.subTest(lines):
                resp = self.runner.execute(
                    {
                        "code": (
                            "import sys\n"
                            f"for i in range({lines}):\n"
                            "    print('DeprecationWarning: “mean” is old, call', i, file=sys.stderr)\n"
                            "raise ValueError('the reason')\n"
                        )
                    }
                )
                self.assertTrue(resp["stderrTruncated"])
                self.assertTrue(resp["stderr"].endswith("ValueError: the reason\n"), resp["stderr"][-200:])
                self.assertLessEqual(len(resp["stderr"].encode("utf-8")), server.MAX_STREAM_RETURN_BYTES)

    def test_unix_socket_http_and_healthcheck(self) -> None:
        # Use short path for AF_UNIX sun_path limit on macOS.
        with tempfile.TemporaryDirectory(prefix="fsb") as sock_dir:
            sock_path = os.path.join(sock_dir, "s.sock")
            srv = server.create_server(sock_path, "", self.runner)
            thread = threading.Thread(target=srv.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
            thread.start()
            try:
                self.assertEqual(server.run_healthcheck(sock_path, ""), 0)
                conn = server.UnixHTTPConnection(sock_path, timeout=5.0)
                body = json.dumps({"code": "print(6 * 7)"}).encode("utf-8")
                conn.request("POST", "/execute", body=body, headers={"Content-Type": "application/json"})
                resp = conn.getresponse()
                self.assertEqual(resp.status, 200)
                data = json.loads(resp.read())
                conn.close()
                self.assertTrue(data["ok"])
                self.assertEqual(data["stdout"].strip(), "42")
            finally:
                srv.shutdown()
                srv.server_close()

    def test_tcp_http_server(self) -> None:
        srv = server.create_server("", "127.0.0.1:0", self.runner)
        port = srv.server_address[1]
        thread = threading.Thread(target=srv.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        thread.start()
        try:
            self.assertEqual(server.run_healthcheck("", f"127.0.0.1:{port}"), 0)
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5.0)
            body = json.dumps({"code": "print('tcp-ok')"}).encode("utf-8")
            conn.request("POST", "/execute", body=body, headers={"Content-Type": "application/json"})
            resp = conn.getresponse()
            self.assertEqual(resp.status, 200)
            data = json.loads(resp.read())
            conn.close()
            self.assertEqual(data["stdout"].strip(), "tcp-ok")
            for headers in (
                {"Content-Type": "application/json", "Origin": "https://example.org"},
                {"Content-Type": "application/json", "Origin": "null"},
                {"Content-Type": "text/plain"},
                {},
            ):
                with self.subTest(headers):
                    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5.0)
                    conn.request("POST", "/execute", body=body, headers=headers)
                    self.assertEqual(conn.getresponse().status, 403)
                    conn.close()
        finally:
            srv.shutdown()
            srv.server_close()


if __name__ == "__main__":
    unittest.main()
