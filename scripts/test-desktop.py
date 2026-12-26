"""Smoke-test a double click using the Windows default browser on a test desktop."""

import ctypes
import subprocess
import sys
import time
from ctypes import wintypes as w
from pathlib import Path

if sys.platform != "win32":
    raise SystemExit("Windows only")

user = ctypes.WinDLL("user32", use_last_error=True)
user.GetDlgItem.argtypes = [w.HWND, ctypes.c_int]
user.GetDlgItem.restype = w.HWND
user.GetWindowThreadProcessId.argtypes = [w.HWND, ctypes.POINTER(w.DWORD)]
user.GetWindowThreadProcessId.restype = w.DWORD
user.IsWindowVisible.argtypes = [w.HWND]
user.IsWindowVisible.restype = w.BOOL
user.SendMessageTimeoutW.argtypes = [
    w.HWND, w.UINT, w.WPARAM, w.LPARAM, w.UINT, w.UINT, ctypes.POINTER(ctypes.c_size_t)
]
user.SendMessageTimeoutW.restype = ctypes.c_ssize_t
callback = ctypes.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
user.EnumWindows.argtypes = [callback, w.LPARAM]
user.EnumWindows.restype = w.BOOL


def text(hwnd):
    buf = ctypes.create_unicode_buffer(512)
    ok = user.SendMessageTimeoutW(hwnd, 13, 512, ctypes.addressof(buf), 2, 1500, None)
    return buf.value if ok else ""


def control(pid):
    windows = []

    @callback
    def visit(handle, _):
        owner = w.DWORD()
        user.GetWindowThreadProcessId(handle, ctypes.byref(owner))
        if owner.value == pid and user.IsWindowVisible(handle) and text(handle).startswith("TECHABJ T1 "):
            windows.append(handle)
        return True

    user.EnumWindows(visit, 0)
    return windows[0] if windows else None


def main(exe):
    out = subprocess.run([exe, "--status"], capture_output=True, timeout=10)
    assert out.returncode == 1, "Use a fresh extraction with no running instance"
    proc = subprocess.Popen([exe], cwd=exe.parent)
    try:
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            assert proc.poll() is None, "Launcher exited"
            hwnd = control(proc.pid)
            if hwnd and "Page loaded" in text(user.GetDlgItem(hwnd, 103)):
                break
            time.sleep(0.25)
        else:
            raise RuntimeError("No default browser requested the application module")
        url = subprocess.check_output([exe, "--status"], timeout=10, text=True).strip()
        assert url.startswith("http://127.0.0.1:") and url in text(hwnd)
        assert user.GetDlgItem(hwnd, 101)
        button = user.GetDlgItem(hwnd, 102)
        assert button and user.SendMessageTimeoutW(button, 0xF5, 0, 0, 2, 2000, None)
        assert proc.wait(timeout=10) == 0
        assert subprocess.run([exe, "--status"], timeout=10).returncode == 1
        print("Default browser loaded the app module. Exit button stopped the Windows launcher.")
    finally:
        if proc.poll() is None:
            subprocess.run([exe, "--stop"], timeout=10)
            proc.wait(timeout=10)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python scripts/test-desktop.py path/to/TECHABJ-T1.exe")
    main(Path(sys.argv[1]).resolve(strict=True))
