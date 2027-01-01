#!/usr/bin/env python3
"""Hardened, stateless scientific Python computation sidecar for Folio.

Listens on a Unix domain socket (default in Docker Compose with network_mode: none)
or a local TCP address, executes each Python script in a fresh isolated subprocess
with read-only inputs and bounded outputs, and returns stdout, stderr, optional
structured JSON, and validated PNG/JPEG plots or CSV/TSV/JSON/TXT data files.
"""

from __future__ import annotations

import base64
import binascii
import ctypes
import errno
import http.client
import http.server
import json
import os
import pathlib
import posixpath
import select
import shutil
import signal
import socket
import socketserver
import stat
import subprocess
import sys
import tempfile
import threading
import time
from typing import Any, Callable

MAX_REQUEST_BYTES = 32 * 1024 * 1024
MAX_CODE_BYTES = 64 * 1024
MAX_INPUT_FILES = 16
MAX_INPUT_TOTAL_BYTES = 16 * 1024 * 1024
MAX_STREAM_READ_BYTES = 64 * 1024
MAX_STREAM_RETURN_BYTES = 16 * 1024
MAX_RESULT_JSON_BYTES = 32 * 1024
MAX_RESULT_JSON_DEPTH = 1000
MAX_IMAGE_OUTPUTS = 4
MAX_IMAGE_BYTES = 8 * 1024 * 1024
MAX_DATA_OUTPUTS = 4
MAX_DATA_BYTES = 4 * 1024 * 1024
MAX_OMITTED = 20
MAX_FILE_WRITE_BYTES = 32 * 1024 * 1024
MAX_OPEN_FILES = 128
MAX_THREADS = 2  # as many as compose.sandbox.yaml gives the container CPUs
DEFAULT_TIMEOUT_SEC = 30.0
MIN_TIMEOUT_SEC = 1.0
MAX_TIMEOUT_SEC = 120.0

IMAGE_EXTS = {
    ".png": ("image/png", b"\x89PNG\r\n\x1a\n"),
    ".jpg": ("image/jpeg", b"\xff\xd8\xff"),
    ".jpeg": ("image/jpeg", b"\xff\xd8\xff"),
}

DATA_EXTS = {
    ".csv": "text/csv",
    ".tsv": "text/tab-separated-values",
    ".json": "application/json",
    ".txt": "text/plain",
}

EXEC_LOCK = threading.Lock()
POLL_SEC = 0.1
LEFTOVERS_SEC = 5.0
PR_SET_CHILD_SUBREAPER = 36  # linux/prctl.h

# Sets the limits of a script in its own process, and becomes the script. preexec_fn would do it
# in a copy of this server, which can hang because the server has threads.
LAUNCH = """
import os, resource, sys
def limit(kind, soft, hard):
    most = resource.getrlimit(kind)[1]
    if most != resource.RLIM_INFINITY:
        soft, hard = min(soft, most), min(hard, most)
    resource.setrlimit(kind, (soft, hard))
cpu, size, files = map(int, sys.argv[1:])
limit(resource.RLIMIT_CPU, cpu, cpu + 1)  # the hard limit kills without a reason, so SIGXCPU comes first
limit(resource.RLIMIT_FSIZE, size, size)
limit(resource.RLIMIT_NOFILE, files, files)
os.execv(sys.executable, [sys.executable, "-I", "-B", "-u", "script.py"])
"""


class ClientGone(Exception):
    """Nobody waits for the result any more, for example because the owner stopped the answer."""


def hung_up(conn: socket.socket) -> bool:
    """Tells whether the other side of a connection is closed. It sends nothing after its request."""
    try:
        readable, _, _ = select.select([conn], [], [], 0)
        return bool(readable) and conn.recv(1, socket.MSG_PEEK) == b""
    except OSError:
        return True


def clamp_timeout(raw_ms: Any, default_sec: float) -> float:
    if raw_ms is None:
        return default_sec
    if isinstance(raw_ms, bool) or not isinstance(raw_ms, (int, float)):
        raise ValueError("timeoutMs must be a number")
    sec = float(raw_ms) / 1000.0
    return max(MIN_TIMEOUT_SEC, min(MAX_TIMEOUT_SEC, sec))


def validate_rel_path(raw: str) -> str:
    if not isinstance(raw, str) or not raw or "\x00" in raw or "\\" in raw:
        raise ValueError("invalid file path")
    if raw.startswith("/") or raw.endswith("/"):
        raise ValueError("file path must be relative")
    parts = raw.split("/")
    for part in parts:
        if part in ("", ".", ".."):
            raise ValueError("file path contains invalid segment")
    cleaned = posixpath.normpath(raw)
    if cleaned != raw or cleaned.startswith("/") or cleaned.startswith(".."):
        raise ValueError("file path must be normalized")
    return cleaned


def utf8_truncate(data: bytes, limit: int, keep_end: bool) -> tuple[str, bool]:
    if len(data) <= limit:
        return data.decode("utf-8", errors="replace"), False
    # The cut can go through a character, which leaves a replacement character there.
    if keep_end:
        return data[-limit:].decode("utf-8", errors="replace").lstrip("\ufffd"), True
    return data[:limit].decode("utf-8", errors="replace").rstrip("\ufffd"), True


def force_rmtree(root: pathlib.Path) -> None:
    if not root.exists():
        return
    os.chmod(root, 0o700)  # A script can lock its folder, and the walk would leave that out.
    for dirpath, dirnames, filenames in os.walk(root, topdown=True, followlinks=False):
        p = pathlib.Path(dirpath)
        try:
            os.chmod(p, 0o700)
        except OSError:
            pass
        for name in dirnames:
            dp = p / name
            if not dp.is_symlink():
                try:
                    os.chmod(dp, 0o700)
                except OSError:
                    pass
        for name in filenames:
            fp = p / name
            if not fp.is_symlink():
                try:
                    os.chmod(fp, 0o600)
                except OSError:
                    pass
    shutil.rmtree(root, ignore_errors=True)


def clear_directory(root: pathlib.Path) -> None:
    root.mkdir(parents=True, exist_ok=True)
    os.chmod(root, 0o700)
    for child in list(root.iterdir()):
        if child.is_dir() and not child.is_symlink():
            force_rmtree(child)
        else:
            child.unlink(missing_ok=True)


def clear_shared(root: pathlib.Path, keep: pathlib.Path | None) -> None:
    """Clears a folder that belongs to the system, where every script can write."""
    for child in list(root.iterdir()) if root.is_dir() else []:
        if child == keep:
            continue
        try:
            if child.is_dir() and not child.is_symlink():
                force_rmtree(child)
            else:
                child.unlink(missing_ok=True)
        except PermissionError:
            pass  # It is not from a script, which has the same user as this server.


def make_readonly_tree(root: pathlib.Path) -> None:
    for dirpath, _, filenames in os.walk(root, topdown=False, followlinks=False):
        for name in filenames:
            fp = os.path.join(dirpath, name)
            if not os.path.islink(fp):
                os.chmod(fp, 0o444)
        os.chmod(dirpath, 0o555)


def read_regular_nofollow(path: pathlib.Path, max_bytes: int) -> tuple[bytes | None, str | None]:
    # Opening a named pipe would wait for somebody who writes into it.
    flags = os.O_RDONLY | os.O_NONBLOCK | getattr(os, "O_NOFOLLOW", 0)
    try:
        fd = os.open(path, flags)
    except OSError as exc:
        if exc.errno == errno.ELOOP:
            return None, "symlink"
        return None, "unreadable"
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            return None, "not a regular file"
        if st.st_size > max_bytes:
            return None, "too large"
        chunks: list[bytes] = []
        total = 0
        while True:
            chunk = os.read(fd, 65536)
            if not chunk:
                break
            total += len(chunk)
            if total > max_bytes:
                return None, "too large"
            chunks.append(chunk)
        return b"".join(chunks), None
    finally:
        os.close(fd)


class Captured:
    """What a script writes to stdout or stderr: the start, or the end, where a traceback is."""

    def __init__(self, pipe: Any, keep_end: bool) -> None:
        self.pipe = pipe
        self.keep_end = keep_end
        self.data = b""
        self.cut = False
        self.thread = threading.Thread(target=self._drain, daemon=True)
        self.thread.start()

    def _drain(self) -> None:
        with self.pipe:
            # Not read(), which waits for more: a process that got away can keep the pipe open.
            while chunk := self.pipe.read1(8192):
                data = self.data + chunk
                if len(data) > MAX_STREAM_READ_BYTES:
                    self.cut = True
                    data = data[-MAX_STREAM_READ_BYTES:] if self.keep_end else data[:MAX_STREAM_READ_BYTES]
                self.data = data

    def text(self) -> tuple[str, bool]:
        self.thread.join(timeout=2)
        text, cut = utf8_truncate(self.data, MAX_STREAM_RETURN_BYTES, self.keep_end)
        return text, cut or self.cut


def too_deep(value: Any) -> bool:
    """Whether lists and objects are nested deeper than Folio reads. How deep Python reads depends on its version."""
    level = [value]
    for _ in range(MAX_RESULT_JSON_DEPTH):
        level = [
            child
            for item in level
            if isinstance(item, (dict, list))
            for child in (item.values() if isinstance(item, dict) else item)
        ]
        if not level:
            return False
    return True


def parse_result(raw: bytes) -> tuple[Any, str | None]:
    """Reads result.json. Python takes NaN, Infinity and half characters for JSON, and Folio doesn't."""
    try:
        value = json.loads(raw.decode("utf-8"))
        if too_deep(value):
            return None, "invalid JSON (nested too deeply)"
        json.dumps(value, ensure_ascii=False, allow_nan=False).encode("utf-8")
    except (ValueError, RecursionError):
        return None, "invalid JSON (use null for NaN and Infinity)"
    return value, None


def collect_outputs(outputs_dir: pathlib.Path) -> tuple[Any, list[dict[str, Any]], list[str]]:
    result_obj: Any = None
    artifacts: list[dict[str, Any]] = []
    omitted: list[str] = []
    image_count = 0
    data_count = 0

    if not outputs_dir.exists() or outputs_dir.is_symlink():
        return None, [], []

    entries = sorted(outputs_dir.iterdir(), key=lambda p: p.name)
    for entry in entries:
        name = entry.name
        if name.startswith("."):
            continue
        if entry.is_symlink():
            omitted.append(f"{name}: symlinks are not allowed")
            continue
        if entry.is_dir():
            omitted.append(f"{name}: subdirectories in outputs/ are not collected")
            continue

        ext = pathlib.Path(name).suffix.lower()
        if name == "result.json":
            raw, reason = read_regular_nofollow(entry, MAX_RESULT_JSON_BYTES)
            if raw is not None:
                result_obj, reason = parse_result(raw)
            if reason is not None:
                omitted.append(f"{name}: {reason}")
            continue

        if ext in IMAGE_EXTS:
            if image_count >= MAX_IMAGE_OUTPUTS:
                omitted.append(f"{name}: at most {MAX_IMAGE_OUTPUTS} image outputs per run")
                continue
            mime_type, magic = IMAGE_EXTS[ext]
            raw, reason = read_regular_nofollow(entry, MAX_IMAGE_BYTES)
            if reason is not None or raw is None:
                omitted.append(f"{name}: {reason}")
                continue
            if not raw.startswith(magic):
                omitted.append(f"{name}: file content does not match {ext}")
                continue
            image_count += 1
            artifacts.append(
                {
                    "name": name,
                    "mimeType": mime_type,
                    "data": base64.b64encode(raw).decode("ascii"),
                    "size": len(raw),
                }
            )
            continue

        if ext in DATA_EXTS:
            if data_count >= MAX_DATA_OUTPUTS:
                omitted.append(f"{name}: at most {MAX_DATA_OUTPUTS} data outputs per run")
                continue
            raw, reason = read_regular_nofollow(entry, MAX_DATA_BYTES)
            if reason is not None or raw is None:
                omitted.append(f"{name}: {reason}")
                continue
            if b"\x00" in raw:
                omitted.append(f"{name}: binary content is not allowed for {ext}")
                continue
            try:
                raw.decode("utf-8")
            except UnicodeDecodeError:
                omitted.append(f"{name}: must be valid UTF-8")
                continue
            data_count += 1
            artifacts.append(
                {
                    "name": name,
                    "mimeType": DATA_EXTS[ext],
                    "data": base64.b64encode(raw).decode("ascii"),
                    "size": len(raw),
                }
            )
            continue

        omitted.append(f"{name}: unsupported output type ({ext or 'no extension'})")

    if len(omitted) > MAX_OMITTED:
        # The model reads this list.
        omitted[MAX_OMITTED:] = [f"and {len(omitted) - MAX_OMITTED} more"]
    return result_obj, artifacts, omitted


def adopt_orphans() -> None:
    """Makes a process whose parent ended a child of this server, so that end_leftovers finds it."""
    if sys.platform == "linux":
        ctypes.CDLL(None).prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0)


def running_processes() -> dict[int, int]:
    """All processes that can be seen, with their parents. Only Linux tells them."""
    parents: dict[int, int] = {}
    for entry in pathlib.Path("/proc").glob("[0-9]*/stat"):
        try:
            # The name before these fields can have any characters.
            fields = entry.read_bytes().rpartition(b")")[2].split()
        except OSError:
            continue  # it just ended
        parents[int(entry.parent.name)] = int(fields[1])
    return parents


def descendants(root: int, parents: dict[int, int]) -> list[int]:
    found = [root]
    for pid in found:
        found += [child for child, parent in parents.items() if parent == pid]
    return found[1:]


def end_leftovers() -> None:
    """Ends what a script started in a session of its own, so that it can't touch the next script."""
    give_up = time.monotonic() + LEFTOVERS_SEC
    while pids := descendants(os.getpid(), running_processes()):
        if time.monotonic() > give_up:
            os._exit(1)  # the container starts again without them
        for pid in pids:
            try:
                os.kill(pid, signal.SIGKILL)
                os.waitpid(pid, os.WNOHANG)
            except (ProcessLookupError, ChildProcessError):
                pass
        time.sleep(0.01)


class SandboxRunner:
    def __init__(
        self,
        work_dir: pathlib.Path | None,
        mpl_cache_dir: pathlib.Path | None,
        default_timeout: float,
        shared_dirs: tuple[pathlib.Path, ...] = (),
        socket_path: pathlib.Path | None = None,
    ) -> None:
        self.work_dir = work_dir
        self.shared_dirs = shared_dirs
        self.socket_path = socket_path
        self.mpl_cache_dir = mpl_cache_dir
        self.default_timeout = max(MIN_TIMEOUT_SEC, min(MAX_TIMEOUT_SEC, default_timeout))
        adopt_orphans()

    def execute(self, payload: dict[str, Any], gone: Callable[[], bool] = lambda: False) -> dict[str, Any]:
        if not isinstance(payload, dict):
            raise ValueError("request body must be a JSON object")
        code = payload.get("code")
        if not isinstance(code, str) or not code.strip():
            raise ValueError("code must be a non-empty string")
        if "\x00" in code or len(code.encode("utf-8")) > MAX_CODE_BYTES:
            raise ValueError(f"code must be valid text up to {MAX_CODE_BYTES} bytes")

        timeout_sec = clamp_timeout(payload.get("timeoutMs"), self.default_timeout)

        raw_files = payload.get("files") or []
        if not isinstance(raw_files, list) or len(raw_files) > MAX_INPUT_FILES:
            raise ValueError(f"files must be a list of at most {MAX_INPUT_FILES} items")

        parsed_files: list[tuple[str, bytes]] = []
        seen_paths: set[str] = set()
        total_bytes = 0
        for item in raw_files:
            if not isinstance(item, dict):
                raise ValueError("each file must be an object")
            rel = validate_rel_path(item.get("path", ""))
            if rel in seen_paths:
                raise ValueError(f"duplicate input path: {rel}")
            seen_paths.add(rel)
            encoded = item.get("data", "")
            if not isinstance(encoded, str):
                raise ValueError(f"file {rel} data must be base64 string")
            try:
                raw = base64.b64decode(encoded.encode("ascii"), validate=True)
            except (UnicodeEncodeError, binascii.Error) as exc:
                raise ValueError(f"file {rel} has invalid base64") from exc
            total_bytes += len(raw)
            if total_bytes > MAX_INPUT_TOTAL_BYTES:
                raise ValueError(f"input files exceed {MAX_INPUT_TOTAL_BYTES} bytes")
            parsed_files.append((rel, raw))

        while not EXEC_LOCK.acquire(timeout=POLL_SEC):
            if gone():
                raise ClientGone
        try:
            if gone():
                raise ClientGone
            return self._run_locked(code, parsed_files, timeout_sec, gone)
        finally:
            EXEC_LOCK.release()

    def _clear_shared_dirs(self) -> None:
        for shared in self.shared_dirs:
            clear_shared(shared, keep=self.socket_path)

    def _run_locked(
        self, code: str, files: list[tuple[str, bytes]], timeout_sec: float, gone: Callable[[], bool]
    ) -> dict[str, Any]:
        self._clear_shared_dirs()
        ephemeral = self.work_dir is None
        run_root = pathlib.Path(tempfile.mkdtemp(prefix="folio-sandbox-")) if ephemeral else self.work_dir
        assert run_root is not None
        try:
            clear_directory(run_root)
            inputs_dir = run_root / "inputs"
            outputs_dir = run_root / "outputs"
            tmp_dir = run_root / "tmp"
            mpl_dir = run_root / "mpl"
            inputs_dir.mkdir(mode=0o700)
            outputs_dir.mkdir(mode=0o700)
            tmp_dir.mkdir(mode=0o700)
            mpl_dir.mkdir(mode=0o700)

            if self.mpl_cache_dir and self.mpl_cache_dir.is_dir():
                for cache_file in self.mpl_cache_dir.iterdir():
                    if cache_file.is_file() and not cache_file.is_symlink():
                        shutil.copy2(cache_file, mpl_dir / cache_file.name)

            for rel, raw in files:
                dest = inputs_dir / rel
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(raw)
            make_readonly_tree(inputs_dir)

            script_path = run_root / "script.py"
            script_path.write_text(code, encoding="utf-8")
            os.chmod(script_path, 0o444)

            env = {
                "PATH": "/usr/local/bin:/usr/bin:/bin",
                "HOME": str(tmp_dir),
                "TMPDIR": str(tmp_dir),
                "TEMP": str(tmp_dir),
                "TMP": str(tmp_dir),
                "MPLBACKEND": "Agg",
                "MPLCONFIGDIR": str(mpl_dir),
                "XDG_CACHE_HOME": str(tmp_dir),
                "PYTHONDONTWRITEBYTECODE": "1",
                "PYTHONUNBUFFERED": "1",
                "PYTHONIOENCODING": "utf-8",
                "PYTHONNOUSERSITE": "1",
                "OPENBLAS_NUM_THREADS": str(MAX_THREADS),
                "OMP_NUM_THREADS": str(MAX_THREADS),
                "MKL_NUM_THREADS": str(MAX_THREADS),
                "NUMEXPR_NUM_THREADS": str(MAX_THREADS),
                "FOLIO_INPUTS": str(inputs_dir),
                "FOLIO_OUTPUTS": str(outputs_dir),
            }

            # The time of all threads together, for a script that got away from the timeout.
            cpu_limit = MAX_THREADS * int(timeout_sec) + 2
            started = time.monotonic()
            proc = subprocess.Popen(
                [sys.executable, "-I", "-S", "-c", LAUNCH, *map(str, (cpu_limit, MAX_FILE_WRITE_BYTES, MAX_OPEN_FILES))],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                cwd=str(run_root),
                env=env,
                close_fds=True,
                start_new_session=True,
            )

            stdout, stderr = Captured(proc.stdout, keep_end=False), Captured(proc.stderr, keep_end=True)

            timed_out = left = False
            try:
                while proc.poll() is None and not timed_out and not left:
                    try:
                        proc.wait(timeout=POLL_SEC)
                    except subprocess.TimeoutExpired:
                        timed_out = time.monotonic() - started >= timeout_sec
                        left = gone()
            finally:
                # Ends the script, or what it left running in its process group.
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            exit_code = proc.wait(timeout=5)
            end_leftovers()
            if left:
                raise ClientGone
            timed_out = timed_out or exit_code == -signal.SIGXCPU

            stdout_text, stdout_cut = stdout.text()
            stderr_text, stderr_cut = stderr.text()
            duration_ms = max(1, int((time.monotonic() - started) * 1000))

            result_obj, outputs, omitted = collect_outputs(outputs_dir)

            resp: dict[str, Any] = {
                "ok": (not timed_out) and exit_code == 0,
                "exitCode": exit_code,
                "timedOut": timed_out,
                "durationMs": duration_ms,
                "stdout": stdout_text,
                "stderr": stderr_text,
                "stdoutTruncated": stdout_cut,
                "stderrTruncated": stderr_cut,
            }
            if result_obj is not None:
                resp["result"] = result_obj
            if outputs:
                resp["outputs"] = outputs
            if omitted:
                resp["omittedOutputs"] = omitted
            return resp
        finally:
            if ephemeral:
                force_rmtree(run_root)
            else:
                clear_directory(run_root)
            self._clear_shared_dirs()


def make_handler(runner: SandboxRunner) -> type[http.server.BaseHTTPRequestHandler]:
    class SandboxHandler(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: Any) -> None:
            # Never log code, inputs, or stdout.
            return

        def _send_json(self, status: int, body: dict[str, Any]) -> None:
            raw = json.dumps(body, separators=(",", ":")).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self) -> None:
            if self.path == "/healthz":
                self._send_json(200, {"ok": True})
                return
            self._send_json(404, {"error": "not found"})

        def do_POST(self) -> None:
            if self.path != "/execute":
                self._send_json(404, {"error": "not found"})
                return
            # A web page in a browser on the same computer can send a request here, but not as JSON
            # without asking first, and its request names the page.
            if self.headers.get("Origin") is not None or self.headers.get_content_type() != "application/json":
                self._send_json(403, {"error": "only Folio may run scripts"})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                self._send_json(400, {"error": "invalid Content-Length"})
                return
            if length <= 0 or length > MAX_REQUEST_BYTES:
                self._send_json(413 if length > MAX_REQUEST_BYTES else 400, {"error": "invalid request size"})
                return
            raw = self.rfile.read(length)
            try:
                payload = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                self._send_json(400, {"error": "invalid JSON body"})
                return
            try:
                result = runner.execute(payload, gone=lambda: hung_up(self.connection))
            except ClientGone:
                self.close_connection = True
                return
            except ValueError as exc:
                self._send_json(400, {"error": str(exc)})
                return
            except Exception:
                self._send_json(500, {"error": "sandbox execution error"})
                return
            self._send_json(200, result)

    return SandboxHandler


class ThreadingUnixHTTPServer(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True
    allow_reuse_address = True


class ThreadingTCPHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


class UnixHTTPConnection(http.client.HTTPConnection):
    def __init__(self, socket_path: str, timeout: float = 5.0) -> None:
        super().__init__("sandbox", timeout=timeout)
        self._socket_path = socket_path

    def connect(self) -> None:
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.settimeout(self.timeout)
        sock.connect(self._socket_path)
        self.sock = sock


def run_healthcheck(socket_path: str, listen_addr: str) -> int:
    try:
        if socket_path:
            conn: http.client.HTTPConnection = UnixHTTPConnection(socket_path, timeout=3.0)
        else:
            host, _, port_str = listen_addr.rpartition(":")
            host = host or "127.0.0.1"
            port = int(port_str or "8090")
            conn = http.client.HTTPConnection(host, port, timeout=3.0)
        conn.request("GET", "/healthz")
        resp = conn.getresponse()
        body = resp.read(4096)
        conn.close()
        if resp.status == 200 and json.loads(body).get("ok") is True:
            return 0
    except Exception:
        pass
    return 1


def create_server(socket_path: str, listen_addr: str, runner: SandboxRunner) -> socketserver.BaseServer:
    handler = make_handler(runner)
    if socket_path:
        sock_file = pathlib.Path(socket_path)
        sock_file.parent.mkdir(parents=True, exist_ok=True)
        try:
            sock_file.unlink()
        except FileNotFoundError:
            pass
        old_umask = os.umask(0o117)
        try:
            srv = ThreadingUnixHTTPServer(socket_path, handler)
        finally:
            os.umask(old_umask)
        os.chmod(socket_path, 0o660)
        return srv
    host, _, port_str = listen_addr.rpartition(":")
    host = host or "127.0.0.1"
    port = int(port_str or "8090")
    return ThreadingTCPHTTPServer((host, port), handler)


def main() -> int:
    socket_path = os.environ.get("SANDBOX_SOCKET", "").strip()
    listen_addr = os.environ.get("SANDBOX_LISTEN", "127.0.0.1:8090").strip()

    if len(sys.argv) > 1 and sys.argv[1] == "--healthcheck":
        return run_healthcheck(socket_path, listen_addr)

    work_dir_raw = os.environ.get("SANDBOX_WORK_DIR", "").strip()
    work_dir = pathlib.Path(work_dir_raw) if work_dir_raw else None
    mpl_cache_raw = os.environ.get("SANDBOX_MPL_CACHE", "/opt/sandbox/mplcache").strip()
    mpl_cache = pathlib.Path(mpl_cache_raw) if mpl_cache_raw else None

    # Only the image sets this, because on a computer these folders have files of other programs.
    shared = os.environ.get("SANDBOX_SHARED_DIRS", "").split(":")

    runner = SandboxRunner(
        work_dir=work_dir,
        mpl_cache_dir=mpl_cache,
        default_timeout=DEFAULT_TIMEOUT_SEC,
        shared_dirs=tuple(pathlib.Path(one) for one in shared if one),
        socket_path=pathlib.Path(socket_path) if socket_path else None,
    )
    srv = create_server(socket_path, listen_addr, runner)

    def handle_signal(_signum: int, _frame: Any) -> None:
        threading.Thread(target=srv.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, handle_signal)
    signal.signal(signal.SIGINT, handle_signal)

    try:
        srv.serve_forever(poll_interval=0.2)
    finally:
        srv.server_close()
        if socket_path:
            try:
                os.unlink(socket_path)
            except FileNotFoundError:
                pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
