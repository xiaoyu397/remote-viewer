"""Exercise the manager without downloading dependencies or touching a real service."""
import json
import os
import runpy
import signal
from unittest.mock import patch
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import unittest

SOURCE = Path(__file__).resolve().parents[1] / "rv"


class ManagerTest(unittest.TestCase):
    def test_lifecycle(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            shutil.copy2(SOURCE, root / "rv")
            (root / "package.json").write_text("{}")
            (root / "package-lock.json").write_text("{}")
            (root / "uv.lock").write_text("")
            (root / ".gitignore").write_text(".rv/\n.venv/\nnode_modules/\ndist/\n")
            subprocess.run(["git", "init", "-q", str(root)], check=True)
            subprocess.run(["git", "-C", str(root), "add", "."], check=True)
            subprocess.run(["git", "-C", str(root), "-c", "user.name=Test", "-c",
                            "user.email=test@example.invalid", "commit", "-qm", "fixture"], check=True)
            bin_dir = root / ".venv/bin"
            bin_dir.mkdir(parents=True)
            uv = bin_dir / "uv"
            uv.write_text("#!/bin/sh\nexit 0\n")
            node = bin_dir / "node"
            node.write_text("""#!/usr/bin/env python3
import os, signal, sys
from http.server import HTTPServer, BaseHTTPRequestHandler
if '--version' in sys.argv:
    print('v24.0.0')
    sys.exit(0)
if '-p' in sys.argv:
    print(os.path.abspath(sys.argv[0]))
    sys.exit(0)
if os.environ.get('RV_TEST_STUBBORN') == '1':
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
class Handler(BaseHTTPRequestHandler):
    def do_HEAD(self):
        self.send_response(200)
        self.end_headers()
HTTPServer(('127.0.0.1',int(sys.argv[sys.argv.index('--port')+1])),Handler).serve_forever()
""")
            npm = bin_dir / "npm"
            npm.write_text("""#!/usr/bin/env python3
import sys
from pathlib import Path
if sys.argv[1]=='ci':
    Path('node_modules/.bin').mkdir(parents=True,exist_ok=True)
    Path('node_modules/.bin/vite').touch()
    Path('node_modules/express').mkdir(parents=True,exist_ok=True)
    Path('node_modules/express/package.json').touch()
else:
    p=Path(sys.argv[sys.argv.index('--outDir')+1])
    p.mkdir(parents=True,exist_ok=True)
    (p/'index.html').write_text('OK')
""")
            for p in (uv, node, npm):
                p.chmod(0o755)
            env = dict(os.environ, PATH=str(bin_dir)+os.pathsep+os.environ["PATH"])
            def rv(*args, ok=True):
                r = subprocess.run([str(root / "rv"), *args], cwd=root, env=env,
                                   text=True, capture_output=True, timeout=30)
                if ok:
                    self.assertEqual(r.returncode, 0, r.stdout+r.stderr)
                return r
            with socket.socket() as probe:
                probe.bind(("127.0.0.1", 0))
                port = str(probe.getsockname()[1])
                probe.listen()
                blocked = rv("start", "--port", port, ok=False)
                self.assertNotEqual(blocked.returncode, 0)
                self.assertIn("unmanaged", blocked.stderr)
            try:
                rv("start", "--root", str(root), "--port", port)
                config = json.loads((root / ".rv/config.json").read_text())
                self.assertEqual(config["port"], int(port))
                self.assertIn("ready", rv("status").stdout)
                pid = json.loads((root / ".rv/process.json").read_text())["pid"]
                rv("start")
                self.assertEqual(json.loads((root / ".rv/process.json").read_text())["pid"], pid)
                rv("restart")
                self.assertNotEqual(json.loads((root / ".rv/process.json").read_text())["pid"], pid)
                env["RV_TEST_STUBBORN"] = "1"
                rv("restart")
                stubborn = json.loads((root / ".rv/process.json").read_text())["pid"]
                env.pop("RV_TEST_STUBBORN")
                restarted = rv("restart")
                self.assertIn("Graceful stop timed out", restarted.stdout)
                self.assertNotEqual(json.loads((root / ".rv/process.json").read_text())["pid"], stubborn)
                rv("stop")
                self.assertFalse((root / ".rv/process.json").exists())
                self.assertNotEqual(rv("status", ok=False).returncode, 0)
            finally:
                rv("stop", ok=False)

    def test_orphan_session_and_identity_guards(self):
        manager = runpy.run_path(str(SOURCE))
        g = manager["stop"].__globals__
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp) / "process.json"
            token = "test-orphan"
            code = """import os, signal, time
if os.fork():
    time.sleep(.4)
    os._exit(0)
signal.signal(signal.SIGTERM, signal.SIG_IGN)
print(os.getpid(), flush=True)
while True:
    time.sleep(1)
"""
            parent = subprocess.Popen([os.sys.executable, "-c", code],
                                      env=dict(os.environ, RV_MANAGED_SESSION=token),
                                      start_new_session=True, stdout=subprocess.PIPE, text=True)
            try:
                child = int(parent.stdout.readline())
                info = manager["proc"](parent.pid)
                self.assertIsNotNone(info)
                record = {"pid": parent.pid, "start": info[3], "boot": manager["BOOT"],
                          "config": {"root": tmp, "port": 12345}, "token": token}
                parent.wait(timeout=5)
                self.assertFalse(manager["owns"](record))
                self.assertIn(child, manager["verified_group"](record))
                with self.assertRaises(RuntimeError):
                    manager["verified_group"]({**record, "token": "wrong-token"})
                self.assertFalse(manager["group_members"]({**record, "boot": "wrong-boot"}))
                state.write_text(json.dumps(record))
                with patch.dict(g, {"PID": state, "TERM_WAIT": .2, "KILL_WAIT": 2.0}):
                    manager["stop"]()
                self.assertFalse(state.exists())
                self.assertFalse(manager["group_alive"](record))
            finally:
                try:
                    os.killpg(parent.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                parent.wait(timeout=5)
                parent.stdout.close()

    def test_legacy_orphan_recovery_and_reused_leader(self):
        manager = runpy.run_path(str(SOURCE))
        g = manager["verified_group"].__globals__
        record = {"pid": 1234, "start": "10", "boot": manager["BOOT"],
                  "config": {"root": "/", "port": 3011}}
        with patch.dict(g, {"group_members": lambda r: {1235: "11"},
                            "legacy_node": lambda pid, r: pid == 1235}):
            self.assertEqual(manager["verified_group"](record), {1235: "11"})
        with patch.dict(g, {"proc": lambda pid: ("S", pid, pid, "99")}):
            self.assertFalse(manager["group_members"](record))


if __name__ == "__main__":
    unittest.main()
