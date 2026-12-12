"""Run a packaged Latent helper against a disposable library and no external Bun install."""

import json
import plistlib
import select
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

root = Path(sys.argv[1]).resolve() / "Contents"
with (root / "Info.plist").open("rb") as plist:
    info = plistlib.load(plist)
surface = info["LatentSurface"]
dist = root / "Resources" / "dist"
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

with tempfile.TemporaryDirectory() as home:
    proc = subprocess.Popen(
        [root / "MacOS" / "LatentRunner", dist, "--ephemeral-port"],
        cwd=root / "Resources",
        env={"HOME": home, "PATH": "/usr/bin:/bin", "TMPDIR": home},
        stdout=subprocess.PIPE,
        text=True,
    )
    try:
        if not select.select([proc.stdout], [], [], 12)[0]:
            raise RuntimeError("Runner did not start")
        line = proc.stdout.readline().strip()
        if not line.startswith("Latent Runner on http://127.0.0.1:"):
            raise RuntimeError(f"Unexpected runner startup: {line!r}, exit {proc.poll()}")
        origin = line.split()[3]
        key = (Path(home) / ".latent" / "runner.key").read_text().strip()
        with opener.open(origin + "/health", timeout=4) as response:
            assert json.load(response)["runner"] == "latent"
        with opener.open(origin + "/" + surface, timeout=4) as response:
            assert response.read() == (dist / "index.html").read_bytes()
        req = urllib.request.Request(
            origin + "/api/ticket", data=b"{}",
            headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"},
        )
        with opener.open(req, timeout=4) as response:
            assert len(json.load(response)["key"]) == 64
        print(info["CFBundleName"], info["CFBundleShortVersionString"], "passed")
    finally:
        proc.terminate()
        proc.wait(timeout=5)
