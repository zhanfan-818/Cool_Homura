"""Local-only SSH reverse tunnel controller for exposing local Qwen server to remote host.

Only active when HOMURA_ENABLE_TUNNEL_CONTROL=1 (set by desktop app_launcher.py).
Never enabled on the public cloud server.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import threading
import time
from pathlib import Path
from typing import Any, Callable, Optional

CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)


def _find_ssh_executable() -> Optional[str]:
    found = shutil.which("ssh")
    if found:
        return found
    for candidate in (
        r"C:\Windows\System32\OpenSSH\ssh.exe",
        r"C:\Program Files\Git\usr\bin\ssh.exe",
    ):
        if Path(candidate).is_file():
            return candidate
    return None


def _summarize_ssh_error(stderr_text: str, exit_code: int, remote_port: int = 28000) -> str:
    text = (stderr_text or "").strip()
    lower = text.lower()
    if "remote port forwarding failed" in lower:
        return f"服务器 {remote_port} 端口已被占用（请先关闭其他隧道脚本）"
    if "permission denied" in lower:
        return "SSH 密钥认证失败，请检查私钥配置"
    if "could not resolve hostname" in lower or "connection timed out" in lower or "network is unreachable" in lower:
        return "无法连接服务器，正在自动重试"
    if "connection refused" in lower:
        return "服务器拒绝 SSH 连接，正在自动重试"
    if text:
        last_line = [ln.strip() for ln in text.splitlines() if ln.strip()][-1]
        return last_line[:120]
    return f"隧道连接中断（退出码 {exit_code}），正在重连"


class RemoteTunnelManager:
    """Thread-safe lifecycle manager for the local -> cloud SSH reverse tunnel."""

    def __init__(
        self,
        *,
        enabled_by_config: Optional[bool] = None,
        server_host: Optional[str] = None,
        server_user: Optional[str] = None,
        ssh_key: Optional[str] = None,
        known_hosts: Optional[str] = None,
        local_port: Optional[int] = None,
        remote_port: Optional[int] = None,
        public_url: Optional[str] = None,
        log_dir: Optional[Path] = None,
        popen_factory: Optional[Callable[..., Any]] = None,
        connect_grace_sec: float = 2.0,
        reconnect_delay_sec: float = 3.0,
        err_log_name: str = "remote_tunnel.err.log",
    ) -> None:
        self._available = (
            os.getenv("HOMURA_ENABLE_TUNNEL_CONTROL", "0") == "1"
            if enabled_by_config is None
            else bool(enabled_by_config)
        )
        self.server_host = server_host or os.getenv("HOMURA_TUNNEL_HOST", "example.invalid")
        self.server_user = server_user or os.getenv("HOMURA_TUNNEL_USER", "root")
        self.ssh_key = Path(ssh_key or os.getenv("HOMURA_TUNNEL_KEY", str(Path.home() / ".ssh" / "id_ed25519")))
        self.known_hosts = Path(known_hosts or os.getenv("HOMURA_TUNNEL_KNOWN_HOSTS", str(Path.home() / ".ssh" / "known_hosts")))
        self.local_port = int(local_port if local_port is not None else os.getenv("HOMURA_TUNNEL_LOCAL_PORT", "8000"))
        self.remote_port = int(remote_port if remote_port is not None else os.getenv("HOMURA_TUNNEL_REMOTE_PORT", "28000"))
        self.public_url = public_url or os.getenv("HOMURA_TUNNEL_PUBLIC_URL", f"http://{self.server_host}/")
        self.log_dir = log_dir or (Path(__file__).resolve().parents[1] / "logs")
        self._popen_factory = popen_factory or subprocess.Popen
        self._connect_grace_sec = max(0.05, float(connect_grace_sec))
        self._reconnect_delay_sec = max(0.1, float(reconnect_delay_sec))
        self._err_log_name = err_log_name or "remote_tunnel.err.log"

        self._lock = threading.RLock()
        self._stop_event = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._proc: Optional[Any] = None
        self._enabled = False
        self._status = "off" if self._available else "unavailable"
        self._last_error: Optional[str] = None

    @property
    def available(self) -> bool:
        return self._available

    def status_dict(self) -> dict[str, Any]:
        with self._lock:
            if not self._available:
                return {
                    "available": False,
                    "enabled": False,
                    "status": "unavailable",
                    "public_url": "",
                    "last_error": None,
                }
            return {
                "available": True,
                "enabled": self._enabled,
                "status": self._status,
                "public_url": self.public_url,
                "last_error": self._last_error,
                "remote_port": self.remote_port,
            }

    def _preflight_error(self) -> Optional[str]:
        if self._popen_factory is subprocess.Popen:
            if not _find_ssh_executable():
                return "未找到 ssh.exe，请先安装 Windows OpenSSH 客户端"
            if not self.ssh_key.is_file():
                return f"未找到 SSH 私钥：{self.ssh_key}"
            if not self.known_hosts.is_file():
                return f"未找到 known_hosts：{self.known_hosts}"
        return None

    def _build_command(self) -> list[str]:
        ssh_bin = _find_ssh_executable() or "ssh"
        return [
            ssh_bin,
            "-i", str(self.ssh_key),
            "-o", "IdentitiesOnly=yes",
            "-o", f"UserKnownHostsFile={self.known_hosts}",
            "-o", "StrictHostKeyChecking=yes",
            "-o", "BatchMode=yes",
            "-o", "ServerAliveInterval=30",
            "-o", "ServerAliveCountMax=3",
            "-o", "ExitOnForwardFailure=yes",
            "-N",
            "-R", f"127.0.0.1:{self.remote_port}:127.0.0.1:{self.local_port}",
            f"{self.server_user}@{self.server_host}",
        ]

    @staticmethod
    def _terminate_proc(proc: Optional[Any]) -> None:
        if proc is None:
            return
        try:
            if proc.poll() is not None:
                return
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except Exception:
                proc.kill()
        except Exception:
            pass

    def start(self) -> dict[str, Any]:
        with self._lock:
            if not self._available:
                return self.status_dict()
            if self._enabled and self._thread and self._thread.is_alive():
                return self.status_dict()

            err = self._preflight_error()
            if err:
                self._enabled = False
                self._status = "error"
                self._last_error = err
                return self.status_dict()

            self._enabled = True
            self._status = "connecting"
            self._last_error = None
            self._stop_event.clear()
            self._thread = threading.Thread(
                target=self._supervise_loop,
                name="homura-remote-tunnel",
                daemon=True,
            )
            self._thread.start()
            return self.status_dict()

    def stop(self) -> dict[str, Any]:
        thread_to_join: Optional[threading.Thread] = None
        proc_to_stop: Optional[Any] = None
        with self._lock:
            if not self._available:
                return self.status_dict()
            self._enabled = False
            self._stop_event.set()
            proc_to_stop = self._proc
            self._proc = None
            thread_to_join = self._thread
            self._status = "off"
            self._last_error = None

        self._terminate_proc(proc_to_stop)
        if thread_to_join and thread_to_join.is_alive() and thread_to_join is not threading.current_thread():
            thread_to_join.join(timeout=4.0)
        return self.status_dict()

    def _supervise_loop(self) -> None:
        self.log_dir.mkdir(parents=True, exist_ok=True)
        err_log_path = self.log_dir / self._err_log_name

        while not self._stop_event.is_set():
            err_handle = None
            proc = None
            try:
                err_handle = open(err_log_path, "wb")
                kwargs: dict[str, Any] = {
                    "stdin": subprocess.DEVNULL,
                    "stdout": subprocess.DEVNULL,
                    "stderr": err_handle,
                }
                if os.name == "nt" and self._popen_factory is subprocess.Popen:
                    kwargs["creationflags"] = CREATE_NO_WINDOW

                proc = self._popen_factory(self._build_command(), **kwargs)
                with self._lock:
                    if self._stop_event.is_set() or not self._enabled:
                        self._proc = None
                    else:
                        self._proc = proc
                        if self._status != "reconnecting":
                            self._status = "connecting"

                if self._stop_event.is_set():
                    self._terminate_proc(proc)
                    break

                started_at = time.monotonic()
                marked_connected = False
                while not self._stop_event.is_set():
                    rc = proc.poll()
                    if rc is not None:
                        break
                    if not marked_connected and (time.monotonic() - started_at) >= self._connect_grace_sec:
                        with self._lock:
                            if self._enabled and not self._stop_event.is_set():
                                self._status = "connected"
                                self._last_error = None
                        marked_connected = True
                    self._stop_event.wait(0.2)

                if self._stop_event.is_set():
                    self._terminate_proc(proc)
                    break

                rc = proc.poll()
                if err_handle is not None:
                    try:
                        err_handle.flush()
                        err_handle.close()
                    except Exception:
                        pass
                    err_handle = None

                stderr_text = ""
                try:
                    stderr_text = err_log_path.read_text(encoding="utf-8", errors="replace")
                except OSError:
                    stderr_text = ""

                with self._lock:
                    if self._proc is proc:
                        self._proc = None
                    if not self._enabled or self._stop_event.is_set():
                        self._status = "off"
                        break
                    self._status = "reconnecting"
                    self._last_error = _summarize_ssh_error(
                        stderr_text, int(rc if rc is not None else -1), self.remote_port)

                self._stop_event.wait(self._reconnect_delay_sec)
            except Exception as exc:
                with self._lock:
                    self._proc = None
                    if not self._enabled or self._stop_event.is_set():
                        self._status = "off"
                        break
                    self._status = "error"
                    self._last_error = f"隧道启动异常：{exc}"
                self._stop_event.wait(self._reconnect_delay_sec)
            finally:
                if err_handle is not None:
                    try:
                        err_handle.close()
                    except Exception:
                        pass

        with self._lock:
            self._proc = None
            if not self._enabled:
                self._status = "off"
                self._last_error = None
