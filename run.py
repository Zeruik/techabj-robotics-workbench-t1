#!/usr/bin/env python3
"""Portable, localhost-only lifecycle controller for Vekiro Robotics Workbench."""
from __future__ import annotations

import argparse
import base64
import ctypes
from contextlib import contextmanager
import json
import os
import shutil
import signal
import socket
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
STATE = ROOT / ".urdf-workbench.json"
RUNTIME = ROOT / ".runtime"
LOG = RUNTIME / "server.log"
VITE = ROOT / "node_modules" / "vite" / "bin" / "vite.js"
NODE = shutil.which("node")
PORT = 5173
IS_WINDOWS = os.name == "nt"


class LocalRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, message, headers, newurl):
        if not local_url(newurl):
            raise urllib.error.URLError("Refusing non-local redirect")
        return super().redirect_request(request, fp, code, message, headers, newurl)


HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}), LocalRedirectHandler())


def canonical_path(value: str) -> str:
    return os.path.normcase(str(Path(value).resolve()))


def local_url(value: object, port: int | None = None) -> bool:
    """A state file must never cause an external request or browser navigation."""
    if not isinstance(value, str):
        return False
    try:
        url = urllib.parse.urlsplit(value)
        return (url.scheme == "http" and url.hostname == "127.0.0.1"
                and url.username is None and url.password is None
                and url.path in ("", "/") and not url.query and not url.fragment
                and url.port is not None and 1024 <= url.port <= 65535
                and (port is None or url.port == port))
    except ValueError:
        return False


def validate_state(data: object) -> dict | None:
    if not isinstance(data, dict) or data.get("schema") != 1:
        return None
    pid, port = data.get("pid"), data.get("port")
    if type(pid) is not int or pid <= 0 or type(port) is not int:
        return None
    if not local_url(data.get("url"), port):
        return None
    if not isinstance(data.get("creation_id"), str) or not data["creation_id"]:
        return None
    if not isinstance(data.get("vite"), str) or canonical_path(data["vite"]) != canonical_path(str(VITE)):
        return None
    return data


def read_state() -> dict | None:
    try:
        return validate_state(json.loads(STATE.read_text(encoding="utf-8")))
    except (OSError, ValueError, TypeError):
        return None


def write_state(data: dict) -> None:
    temporary = STATE.with_suffix(".tmp")
    temporary.write_text(json.dumps(data, indent=2), encoding="utf-8")
    temporary.replace(STATE)


def windows_argv(command_line: str) -> list[str]:
    argc = ctypes.c_int()
    parse = ctypes.windll.shell32.CommandLineToArgvW
    parse.argtypes = [ctypes.c_wchar_p, ctypes.POINTER(ctypes.c_int)]
    parse.restype = ctypes.POINTER(ctypes.c_wchar_p)
    pointer = parse(command_line, ctypes.byref(argc))
    if not pointer:
        return []
    try:
        return [pointer[index] for index in range(argc.value)]
    finally:
        free = ctypes.windll.kernel32.LocalFree
        free.argtypes = [ctypes.c_void_p]
        free.restype = ctypes.c_void_p
        free(pointer)


def windows_process_handle(pid: int, terminate: bool = False):
    kernel = ctypes.windll.kernel32
    kernel.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
    kernel.OpenProcess.restype = ctypes.c_void_p
    return kernel.OpenProcess(0x1000 | (1 if terminate else 0), False, pid)


def windows_creation_id(handle) -> str | None:
    kernel = ctypes.windll.kernel32
    created, exited, kernel_time, user_time = [ctypes.c_uint64() for _ in range(4)]
    kernel.GetProcessTimes.argtypes = [ctypes.c_void_p] + [ctypes.POINTER(ctypes.c_uint64)] * 4
    if not kernel.GetProcessTimes(handle, ctypes.byref(created), ctypes.byref(exited), ctypes.byref(kernel_time), ctypes.byref(user_time)):
        return None
    return str(created.value)


def close_windows_handle(handle) -> None:
    ctypes.windll.kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
    ctypes.windll.kernel32.CloseHandle(handle)


def process_has_exited(pid: int, state: dict) -> bool:
    if IS_WINDOWS:
        handle = windows_process_handle(pid)
        if not handle:
            # An invalid PID means exited; access denial is not proof of exit.
            return ctypes.windll.kernel32.GetLastError() == 87
        try:
            creation_id = windows_creation_id(handle)
            if creation_id is None:
                return False
            if creation_id != state["creation_id"]:
                return True
            code = ctypes.c_uint32()
            ctypes.windll.kernel32.GetExitCodeProcess.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint32)]
            return bool(ctypes.windll.kernel32.GetExitCodeProcess(handle, ctypes.byref(code))) and code.value != 259
        finally:
            close_windows_handle(handle)
    info = process_info(pid)
    return (not Path("/proc", str(pid)).exists()
            or bool(info and (info["creation_id"] != state["creation_id"] or info.get("zombie"))))


def terminate_verified_process(pid: int, state: dict) -> bool:
    if IS_WINDOWS:
        handle = windows_process_handle(pid, terminate=True)
        if not handle:
            return False
        try:
            if windows_creation_id(handle) != state["creation_id"]:
                return False
            ctypes.windll.kernel32.TerminateProcess.argtypes = [ctypes.c_void_p, ctypes.c_uint]
            return bool(ctypes.windll.kernel32.TerminateProcess(handle, 0))
        finally:
            close_windows_handle(handle)
    if hasattr(os, "pidfd_open") and hasattr(signal, "pidfd_send_signal"):
        descriptor = os.pidfd_open(pid)
        try:
            if not process_matches(pid, state):
                return False
            signal.pidfd_send_signal(descriptor, signal.SIGTERM)
            return True
        finally:
            os.close(descriptor)
    # Do not fall back to a racy PID-only kill on platforms without process handles.
    return False


def process_info(pid: int) -> dict | None:
    if type(pid) is not int or pid <= 0:
        return None
    try:
        if IS_WINDOWS:
            # Base64 preserves non-ASCII paths independently of console encoding.
            query = (f"$p=Get-CimInstance Win32_Process -Filter 'ProcessId = {pid}' -ErrorAction Stop; "
                     "if ($p) { $j=@{command=$p.CommandLine}|ConvertTo-Json -Compress; "
                     "[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($j)) }")
            result = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", query],
                                    capture_output=True, timeout=8, check=False,
                                    creationflags=subprocess.CREATE_NO_WINDOW)
            if result.returncode != 0 or not result.stdout.strip():
                return None
            data = json.loads(base64.b64decode(result.stdout.strip()).decode("utf-8"))
            handle = windows_process_handle(pid)
            if not handle:
                return None
            try:
                created = windows_creation_id(handle)
            finally:
                close_windows_handle(handle)
            return {"argv": windows_argv(data["command"]), "creation_id": created} if created else None
        process = Path("/proc") / str(pid)
        argv = [value.decode("utf-8", errors="strict") for value in (process / "cmdline").read_bytes().split(b"\0") if value]
        fields = (process / "stat").read_text().rsplit(")", 1)[1].split()
        return {"argv": argv, "creation_id": fields[19], "zombie": fields[0] == "Z"}
    except (OSError, ValueError, KeyError, TypeError, UnicodeError, subprocess.SubprocessError):
        return None


def process_matches(pid: int, state: dict | None = None) -> bool:
    state = state if state is not None else read_state()
    if not state or state.get("pid") != pid:
        return False
    info = process_info(pid)
    if not info or info["creation_id"] != state.get("creation_id"):
        return False
    argv = info["argv"]
    if len(argv) < 2 or canonical_path(argv[1]) != canonical_path(str(VITE)):
        return False
    return argv[2:] == ["--host", "127.0.0.1", "--port", str(state["port"]), "--strictPort"]


def probe(url: str) -> bool:
    if not local_url(url):
        return False
    try:
        with HTTP.open(url, timeout=1.2) as response:
            body = response.read(65536)
            return (response.status == 200 and local_url(response.geturl())
                    and b"ROBOTICS WORKBENCH" in body.upper())
    except (OSError, ValueError, urllib.error.URLError):
        return False


def port_available(port: int) -> bool:
    try:
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", port))
        return True
    except OSError:
        return False


def choose_port(requested: int | None) -> int | None:
    candidates = [requested] if requested is not None else range(PORT, PORT + 20)
    return next((port for port in candidates if port_available(port)), None)


def start(open_browser: bool, requested_port: int | None = None) -> int:
    if not VITE.is_file() or not NODE:
        print("未找到 Node.js 或前端依赖。请先安装 Node.js 22.12+，然后运行 npm ci。")
        return 2
    state = read_state()
    if state and process_matches(state["pid"], state):
        if requested_port is not None and requested_port != state["port"]:
            print(f"本项目已在端口 {state['port']} 运行；请先关闭后再更换端口。")
            return 3
        if not probe(state["url"]):
            print("本工具的服务进程仍在运行，但网页未响应。请查看 .runtime/server.log 或先执行 stop。")
            return 4
        print(f"Robotics Workbench 已在运行：{state['url']}")
        if open_browser:
            webbrowser.open(state["url"])
        return 0
    port = choose_port(requested_port)
    if port is None:
        print("指定端口或默认端口段已被占用。可使用 start --port 5200 指定其他端口。")
        return 3
    RUNTIME.mkdir(exist_ok=True)
    if LOG.exists() and LOG.stat().st_size > 1_000_000:
        LOG.replace(RUNTIME / "server.previous.log")
    flags = subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW if IS_WINDOWS else 0
    try:
        with LOG.open("ab", buffering=0) as logfile:
            logfile.write(f"\n--- Workbench start {time.strftime('%Y-%m-%d %H:%M:%S')} ---\n".encode())
            proc = subprocess.Popen([NODE, str(VITE), "--host", "127.0.0.1", "--port", str(port), "--strictPort"],
                                    cwd=ROOT, stdin=subprocess.DEVNULL, stdout=logfile, stderr=logfile,
                                    creationflags=flags, close_fds=True, start_new_session=not IS_WINDOWS)
        info = process_info(proc.pid)
        if not info:
            proc.terminate()
            proc.wait(timeout=5)
            print("无法确认新服务进程身份，已取消启动。请查看 .runtime/server.log。")
            return 4
        url = f"http://127.0.0.1:{port}/"
        state = {"schema": 1, "pid": proc.pid, "port": port, "url": url,
                 "vite": str(VITE), "creation_id": info["creation_id"], "started_at": time.time()}
        write_state(state)
        for _ in range(60):
            if proc.poll() is not None:
                break
            if probe(url):
                print(f"Robotics Workbench 已启动：{url}")
                if open_browser:
                    webbrowser.open(url)
                return 0
            time.sleep(.2)
        if proc.poll() is None:
            proc.terminate()
            proc.wait(timeout=5)
        STATE.unlink(missing_ok=True)
        print("服务未能启动。详细原因已保存到 .runtime/server.log。")
        return 4
    except (OSError, subprocess.SubprocessError) as exc:
        print(f"启动失败：{exc}。请查看 .runtime/server.log。")
        return 4


def stop() -> int:
    state = read_state()
    if not state:
        print("没有有效运行记录；未操作任何进程。")
        return 0
    pid = state["pid"]
    if not process_matches(pid, state):
        print("无法确认记录的进程仍属于本次启动；未操作任何进程。")
        return 0
    try:
        if not terminate_verified_process(pid, state):
            print("系统未能安全停止服务；运行记录已保留，可重试。")
            return 5
        for _ in range(20):
            if process_has_exited(pid, state):
                STATE.unlink(missing_ok=True)
                print("Robotics Workbench 已关闭。")
                return 0
            time.sleep(.15)
        print("服务尚未确认退出；运行记录已保留。")
        return 5
    except (OSError, subprocess.SubprocessError) as exc:
        print(f"停止失败：{exc}。运行记录已保留。")
        return 5


def status() -> int:
    state = read_state()
    if state and process_matches(state["pid"], state):
        print(f"运行中：{state['url']}" if probe(state["url"]) else "进程仍在运行，但网页未响应；请查看 .runtime/server.log。")
    else:
        print("未检测到由本工具启动的服务。")
    return 0


def valid_port(value: str) -> int:
    number = int(value)
    if not 1024 <= number <= 65535:
        raise argparse.ArgumentTypeError("端口应在 1024 到 65535 之间")
    return number


@contextmanager
def launcher_lock():
    """Prevent two clicks from racing over the single project state record."""
    RUNTIME.mkdir(exist_ok=True)
    with (RUNTIME / "launcher.lock").open("a+b") as lock:
        lock.seek(0)
        lock.write(b"0")
        lock.flush()
        lock.seek(0)
        if IS_WINDOWS:
            import msvcrt
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        try:
            yield
        finally:
            lock.seek(0)
            if IS_WINDOWS:
                msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(lock.fileno(), fcntl.LOCK_UN)


def main() -> int:
    parser = argparse.ArgumentParser(description="Vekiro Robotics Workbench 本地服务控制器")
    sub = parser.add_subparsers(dest="action", required=True)
    command = sub.add_parser("start", help="启动网页并打开浏览器")
    command.add_argument("--no-browser", action="store_true", help="只启动服务")
    command.add_argument("--port", type=valid_port, help="指定端口，默认在 5173–5192 内选空闲端口")
    sub.add_parser("stop", help="关闭本工具启动的服务")
    sub.add_parser("status", help="查看本工具服务状态")
    args = parser.parse_args()
    try:
        with launcher_lock():
            if args.action == "start":
                return start(not args.no_browser, args.port)
            return stop() if args.action == "stop" else status()
    except OSError:
        print("另一个启动/关闭操作正在执行，或运行目录不可写。请稍后重试。")
        return 6


if __name__ == "__main__":
    raise SystemExit(main())
