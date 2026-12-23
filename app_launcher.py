"""Cool Homura Windows desktop application launcher.

Serves the built frontend via FastAPI (:8001), auto-starts the local
post-trained Qwen3-8B QLoRA inference server (:8000) in the background, opens
a standalone frameless desktop window pointing at http://127.0.0.1:8001/, and
cleans up owned child processes (releasing GPU VRAM) when the window closes.
"""

from __future__ import annotations

import argparse
import ctypes
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Optional

ROOT_DIR = Path(__file__).resolve().parent
DIST_INDEX = ROOT_DIR / "frontend" / "dist" / "index.html"
API_PYTHON = ROOT_DIR / ".venv" / "Scripts" / "python.exe"
MODEL_PYTHON = Path(os.getenv("HOMURA_MODEL_PYTHON", str(ROOT_DIR / ".model-venv" / "Scripts" / "python.exe")))
QWEN_SERVER = ROOT_DIR / "backend" / "qwen_server.py"
ADAPTER_DIR = ROOT_DIR / "local" / "best_adapter"
LOGS_DIR = ROOT_DIR / "logs"
PROFILE_DIR = ROOT_DIR / ".app_profile"

API_URL = "http://127.0.0.1:8001"
MODEL_URL = "http://127.0.0.1:8000"
TTS_URL = "http://127.0.0.1:9880"

TTS_ROOT = Path(os.getenv("HOMURA_TTS_ROOT", str(ROOT_DIR / "local" / "GPT-SoVITS")))
TTS_PYTHON = TTS_ROOT / ".conda" / "python.exe"
TTS_API_SCRIPT = TTS_ROOT / "api_v2.py"
TTS_CONFIG = TTS_ROOT / "_deploy" / "tts_cool_homura_v2pro.yaml"

CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)


def find_app_browser() -> Optional[Path]:
    """Locate Microsoft Edge or Google Chrome for standalone --app windows."""
    candidates = [
        Path(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"))
        / "Microsoft" / "Edge" / "Application" / "msedge.exe",
        Path(os.environ.get("ProgramFiles", r"C:\Program Files"))
        / "Microsoft" / "Edge" / "Application" / "msedge.exe",
        Path(os.environ.get("LocalAppData", ""))
        / "Microsoft" / "Edge" / "Application" / "msedge.exe",
        Path(os.environ.get("ProgramFiles", r"C:\Program Files"))
        / "Google" / "Chrome" / "Application" / "chrome.exe",
        Path(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"))
        / "Google" / "Chrome" / "Application" / "chrome.exe",
    ]
    for path in candidates:
        if path and path.is_file():
            return path
    return None


def fetch_json(url: str, timeout: float = 1.5) -> Optional[dict[str, Any]]:
    """Return parsed JSON dict from url, or None if unreachable/invalid."""
    try:
        req = urllib.request.Request(url, method="GET")
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            if resp.status != 200:
                return None
            data = json.loads(resp.read().decode("utf-8"))
            return data if isinstance(data, dict) else None
    except (urllib.error.URLError, TimeoutError, ValueError, OSError):
        return None


def show_error_dialog(title: str, message: str) -> None:
    """Display a native Windows error dialog when running under pythonw."""
    sys.stderr.write(f"[{title}] {message}\n")
    try:
        ctypes.windll.user32.MessageBoxW(0, message, title, 0x10)
    except Exception:
        pass


def collect_check_report() -> dict[str, Any]:
    """Inspect all required executables, assets, adapters, and current port status."""
    browser = find_app_browser()
    checks = {
        "frontend_dist": DIST_INDEX.is_file(),
        "api_python": API_PYTHON.is_file(),
        "model_python": MODEL_PYTHON.is_file(),
        "qwen_server": QWEN_SERVER.is_file(),
        "adapter_dir": ADAPTER_DIR.is_dir(),
        "app_browser": browser is not None,
    }
    api_health = fetch_json(f"{API_URL}/api/health", timeout=0.8)
    model_health = fetch_json(f"{MODEL_URL}/health", timeout=0.8)
    tts_health = fetch_json(f"{TTS_URL}/openapi.json", timeout=0.8)
    tts_ready_files = TTS_PYTHON.is_file() and TTS_API_SCRIPT.is_file() and TTS_CONFIG.is_file()
    return {
        "ok": all(checks.values()),
        "checks": checks,
        "tts_available": tts_ready_files,
        "paths": {
            "root": str(ROOT_DIR),
            "frontend_dist": str(DIST_INDEX),
            "api_python": str(API_PYTHON),
            "model_python": str(MODEL_PYTHON),
            "qwen_server": str(QWEN_SERVER),
            "adapter_dir": str(ADAPTER_DIR),
            "tts_python": str(TTS_PYTHON) if tts_ready_files else None,
            "tts_config": str(TTS_CONFIG) if tts_ready_files else None,
            "app_browser": str(browser) if browser else None,
        },
        "ports": {
            "api_8001": api_health,
            "model_8000": model_health,
            "tts_9880": {"status": "ok"} if tts_health else None,
        },
    }


def terminate_process(proc: Optional[subprocess.Popen[bytes]]) -> None:
    """Gracefully terminate a child process and force-kill if it hangs."""
    if proc is None or proc.poll() is not None:
        return
    try:
        proc.terminate()
        proc.wait(timeout=5)
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass


def launch_app() -> int:
    """Ensure local LLM & API services are running, then open standalone app window."""
    report = collect_check_report()
    if not report["ok"]:
        missing = [k for k, ok in report["checks"].items() if not ok]
        show_error_dialog(
            "Cool Homura 启动检查失败",
            "缺少以下必要组件或构建产物：\n" + ", ".join(missing)
            + "\n\n请先完成 frontend 构建并确认本地后训练模型目录存在。",
        )
        return 1

    browser_exe = Path(report["paths"]["app_browser"])
    LOGS_DIR.mkdir(parents=True, exist_ok=True)
    PROFILE_DIR.mkdir(parents=True, exist_ok=True)

    owned_api: Optional[subprocess.Popen[bytes]] = None
    owned_model: Optional[subprocess.Popen[bytes]] = None
    owned_tts: Optional[subprocess.Popen[bytes]] = None
    log_handles: list[Any] = []

    try:
        # 1. Start or verify FastAPI (:8001) in real LLM mode (HOMURA_DEMO=0)
        existing_api = fetch_json(f"{API_URL}/api/health", timeout=1.0)
        if existing_api is not None:
            if existing_api.get("source") != "llm":
                show_error_dialog(
                    "Cool Homura 端口被占用",
                    f"端口 8001 当前运行在 {existing_api.get('source')!r} 模式，"
                    "请先关闭现有演示服务后重新打开 Cool Homura。",
                )
                return 1
        else:
            api_log = open(LOGS_DIR / "api_server.log", "ab")
            log_handles.append(api_log)
            api_env = os.environ.copy()
            api_env["HOMURA_DEMO"] = "0"
            api_env["HOMURA_ENABLE_TUNNEL_CONTROL"] = "0"
            api_env["PYTHONDONTWRITEBYTECODE"] = "1"
            owned_api = subprocess.Popen(
                [
                    str(API_PYTHON), "-m", "uvicorn", "backend.app:app",
                    "--host", "127.0.0.1", "--port", "8001",
                ],
                cwd=str(ROOT_DIR),
                env=api_env,
                stdout=api_log,
                stderr=subprocess.STDOUT,
                creationflags=CREATE_NO_WINDOW,
            )
            api_ready = False
            for _ in range(75):
                if owned_api.poll() is not None:
                    show_error_dialog(
                        "Cool Homura 后端启动失败",
                        f"API 服务意外退出（code={owned_api.returncode}），"
                        f"详情请查看 {LOGS_DIR / 'api_server.log'}",
                    )
                    return 1
                health = fetch_json(f"{API_URL}/api/health", timeout=1.0)
                if health and health.get("status") == "ok":
                    api_ready = True
                    break
                time.sleep(0.2)
            if not api_ready:
                show_error_dialog(
                    "Cool Homura 后端超时",
                    f"API 服务未能在 15 秒内就绪，请检查 {LOGS_DIR / 'api_server.log'}",
                )
                return 1

        # 2. Start local post-trained Qwen3-8B QLoRA server (:8000) in background
        #    if not already loaded, so the app window opens immediately while UI polls.
        existing_model = fetch_json(f"{MODEL_URL}/health", timeout=1.0)
        if not (existing_model and existing_model.get("status") == "ok"):
            model_log = open(LOGS_DIR / "qwen_server.log", "ab")
            log_handles.append(model_log)
            model_env = os.environ.copy()
            model_env["PYTHONDONTWRITEBYTECODE"] = "1"
            owned_model = subprocess.Popen(
                [
                    str(MODEL_PYTHON), str(QWEN_SERVER),
                    "--host", "127.0.0.1", "--port", "8000",
                ],
                cwd=str(ROOT_DIR),
                env=model_env,
                stdout=model_log,
                stderr=subprocess.STDOUT,
                creationflags=CREATE_NO_WINDOW,
            )

        # 2b. Start persistent local GPT-SoVITS v2Pro Japanese TTS server (:9880)
        #     in background if installed and not already running.
        if report.get("tts_available"):
            existing_tts = fetch_json(f"{TTS_URL}/openapi.json", timeout=0.8)
            if not existing_tts:
                tts_log = open(LOGS_DIR / "tts_server.log", "ab")
                log_handles.append(tts_log)
                tts_env = os.environ.copy()
                tts_env["PATH"] = os.pathsep.join([
                    str(TTS_ROOT),
                    str(TTS_ROOT / "runtime"),
                    str(TTS_ROOT / ".conda"),
                    str(TTS_ROOT / ".conda" / "Library" / "bin"),
                    str(TTS_ROOT / ".conda" / "Scripts"),
                    tts_env.get("PATH", ""),
                ])
                tts_env["PYTHONPATH"] = str(TTS_ROOT)
                tts_env["PYTHONUTF8"] = "1"
                tts_env["PYTHONIOENCODING"] = "utf-8"
                tts_env["PYTHONDONTWRITEBYTECODE"] = "1"
                tts_env["G2PW"] = "0"
                tts_env["NLTK_DATA"] = str(TTS_ROOT / "runtime" / "nltk_data")
                owned_tts = subprocess.Popen(
                    [
                        str(TTS_PYTHON), str(TTS_API_SCRIPT),
                        "-a", "127.0.0.1", "-p", "9880",
                        "-c", str(TTS_CONFIG),
                    ],
                    cwd=str(TTS_ROOT),
                    env=tts_env,
                    stdout=tts_log,
                    stderr=subprocess.STDOUT,
                    creationflags=CREATE_NO_WINDOW,
                )

        # 3. Open dedicated frameless desktop app window
        browser_proc = subprocess.Popen(
            [
                str(browser_exe),
                f"--app={API_URL}/",
                f"--user-data-dir={PROFILE_DIR}",
                "--window-size=1380,860",
                "--no-first-run",
                "--no-default-browser-check",
            ],
            cwd=str(ROOT_DIR),
        )
        return browser_proc.wait()
    finally:
        if owned_api is not None and owned_api.poll() is None:
            try:
                stop_req = urllib.request.Request(
                    f"{API_URL}/api/remote-support",
                    data=b'{"enabled": false}',
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(stop_req, timeout=2.0):
                    pass
            except Exception:
                pass
        terminate_process(owned_api)
        terminate_process(owned_model)
        terminate_process(owned_tts)
        for handle in log_handles:
            try:
                handle.close()
            except Exception:
                pass


def main() -> int:
    parser = argparse.ArgumentParser(description="Cool Homura desktop launcher")
    parser.add_argument(
        "--check",
        action="store_true",
        help="Verify required paths, assets, model adapter, and port state without opening a window.",
    )
    args = parser.parse_args()
    if args.check:
        report = collect_check_report()
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 0 if report["ok"] else 1
    return launch_app()


if __name__ == "__main__":
    raise SystemExit(main())
