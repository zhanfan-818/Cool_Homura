"""Launch the local prewritten demo without loading a model."""
import argparse
import hashlib
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import threading
import time
import webbrowser


def open_when_ready(port):
    for _ in range(150):
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.3):
                webbrowser.open(f"http://127.0.0.1:{port}/")
                return
        except OSError:
            time.sleep(0.2)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8001)
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--setup-only", action="store_true")
    args = parser.parse_args()
    os.chdir(Path(__file__).resolve().parent)
    python = Path(".venv/Scripts/python.exe" if os.name == "nt" else ".venv/bin/python")
    if not python.exists():
        subprocess.run([sys.executable, "-m", "venv", ".venv"], check=True)
    deps = Path("backend/requirements.txt")
    marker = Path(".venv/demo-deps")
    digest = hashlib.sha256(deps.read_bytes()).hexdigest()
    if not marker.exists() or marker.read_text() != digest:
        subprocess.run([python, "-m", "pip", "install", "-r", deps], check=True)
        marker.write_text(digest)
    if not Path("frontend/dist/index.html").exists():
        npm = shutil.which("npm.cmd" if os.name == "nt" else "npm")
        if not npm:
            sys.exit("Install Node.js 22+ or download Cool_Homura-demo.zip from Releases.")
        if not Path("frontend/node_modules").exists():
            subprocess.run([npm, "ci", "--no-audit", "--no-fund"], cwd="frontend", check=True)
        subprocess.run([npm, "run", "build"], cwd="frontend", check=True)
    if args.setup_only:
        return
    os.environ.update(HOMURA_DEMO="1", HOMURA_ENABLE_TUNNEL_CONTROL="0",
                      HOMURA_DEPLOYMENT="local", HOMURA_TTS_URL="http://127.0.0.1:1")
    with socket.socket() as check:
        check.bind(("127.0.0.1", args.port))
    if not args.no_browser:
        threading.Thread(target=open_when_ready, args=(args.port,), daemon=True).start()
    try:
        sys.exit(subprocess.call([python, "-m", "uvicorn", "backend.app:app",
                                  "--host", "127.0.0.1", "--port", str(args.port)]))
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
