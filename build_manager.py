"""Build a reproducible, allowlisted portable trial. Never registers or publishes it."""
import argparse
import hashlib
import json
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PLUGIN = "plugins/chrome-live-cdp/"
VERSION = "1.3.0-manager.1"
BASE_SERVER = [
    "channel.mjs", "join.mjs", "shared-chrome.mjs", "chrome.mjs", "keyboard.mjs", "main.mjs", "page.mjs", "pointer.mjs",
    "terminal-canvas.mjs", "tools.mjs",
]
MANAGER = [
    "client.mjs", "coordinator.mjs", "dispatch.mjs", "journal.mjs", "monitor.mjs",
    "NativePipe.cs", "protocol.mjs", "transport.mjs", "wire.mjs",
]
TESTS = [
    "check.mjs", "fixture.mjs", "keyboard.test.mjs", "live.mjs", "pointer.test.mjs",
    "terminal-canvas.test.mjs",
]
MANAGER_TESTS = [
    "crash-worker.mjs", "fake.mjs", "foreground.mjs", "harness.mjs", "live.mjs",
    "manager.test.mjs", "scenarios.mjs", "site.mjs",
]
PORTABLE = [
    "Manager.cmd", "SelfCheck.cmd", "Show-Config.cmd", "manager.mjs", "managed-mcp.mjs",
    "self-check.mjs", "show-config.mjs", "integrity.mjs", "CDP-Manager.zh-CN.md",
    "CDP-Manager-Protocol.md",
]
PORTABLE += ["test/manager/" + s for s in MANAGER_TESTS]
SERVER = ["server/" + s for s in BASE_SERVER] + ["server/manager/" + s for s in MANAGER]


def build(dest):
    entries = PORTABLE + ["test/" + name for name in TESTS] + [
        PLUGIN + name for name in SERVER + ["assets/icon.svg", "skills/chrome-live-cdp/SKILL.md"]
    ]
    stored = {}
    for name in entries:
        path = ROOT / name
        if path.is_symlink() or path.resolve() != path or not path.is_file():
            raise ValueError("Invalid release source " + name)
        data = path.read_bytes()
        if name.endswith((".mjs", ".cs", ".cmd")) and name != "integrity.mjs":
            if any(x in data.lower() for x in (b"--headless", b"--user-data-dir", b"chrome.exe", b"--remote-debugging-port")):
                raise ValueError("Alternate browser path in " + name)
        stored["README.md" if name == "CDP-Manager.zh-CN.md" else name] = data
    assert len(stored) == len(entries)
    assert VERSION in stored[PLUGIN + "server/manager/protocol.mjs"].decode("utf8")
    hashes = {k: hashlib.sha256(v).hexdigest() for k, v in sorted(stored.items())}
    stored["SHA256.json"] = (json.dumps(hashes, ensure_ascii=False, indent=2) + "\n").encode()
    dest = Path(dest)
    dest.mkdir(parents=True, exist_ok=True)
    filename = dest / ("CDP-Manager-" + VERSION + "-Windows.zip")
    top = "CDP-Manager-" + VERSION + "/"
    with zipfile.ZipFile(filename, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, data in sorted(stored.items()):
            info = zipfile.ZipInfo(top + name, (2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.create_system = 0
            archive.writestr(info, data)
    with zipfile.ZipFile(filename) as archive:
        assert archive.testzip() is None
        assert len(archive.namelist()) == len(stored)
        for key, raw in stored.items():
            assert archive.read(top + key) == raw
    print(filename.name, len(stored), "files", hashlib.sha256(filename.read_bytes()).hexdigest())
    return filename


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default=str(ROOT / "dist"))
    build(parser.parse_args().out)
