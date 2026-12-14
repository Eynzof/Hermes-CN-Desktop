"""Win32 helpers for the Windows agent (stdlib ctypes only). Ported from the 0.9.8-qa4 daemon.

Ownership rule: a process is ours if its image lives under the run dir, or it descends (with a
start time not earlier than its parent's) from one that is. PIDs are always checked together with
their creation time, because Windows reuses PIDs.
"""
from __future__ import annotations

import ctypes as C
import ctypes.wintypes as W
import os
import subprocess

k = C.WinDLL("kernel32", use_last_error=True)
u = C.WinDLL("user32", use_last_error=True)
nt = C.WinDLL("ntdll")
k.CreateJobObjectW.restype = W.HANDLE
k.CreateJobObjectW.argtypes = [C.c_void_p, W.LPCWSTR]
k.SetInformationJobObject.argtypes = [W.HANDLE, C.c_int, C.c_void_p, W.DWORD]
k.QueryInformationJobObject.argtypes = [W.HANDLE, C.c_int, C.c_void_p, W.DWORD, C.c_void_p]
k.AssignProcessToJobObject.argtypes = [W.HANDLE, W.HANDLE]
k.TerminateJobObject.argtypes = [W.HANDLE, W.UINT]
k.OpenProcess.restype = W.HANDLE
k.OpenProcess.argtypes = [W.DWORD, W.BOOL, W.DWORD]
k.CloseHandle.argtypes = [W.HANDLE]
k.TerminateProcess.argtypes = [W.HANDLE, W.UINT]
k.QueryFullProcessImageNameW.argtypes = [W.HANDLE, W.DWORD, W.LPWSTR, C.POINTER(W.DWORD)]
k.CreateToolhelp32Snapshot.restype = W.HANDLE
k.CreateToolhelp32Snapshot.argtypes = [W.DWORD, W.DWORD]
k.GetProcessTimes.argtypes = [W.HANDLE] + [C.c_void_p] * 4
k.GetModuleHandleW.restype = W.HMODULE
k.GetModuleHandleW.argtypes = [W.LPCWSTR]
k.GetTickCount.restype = W.DWORD
nt.NtResumeProcess.argtypes = [W.HANDLE]
u.GetClassNameW.argtypes = [W.HWND, W.LPWSTR, C.c_int]
u.GetWindowThreadProcessId.argtypes = [W.HWND, C.POINTER(W.DWORD)]
u.PostMessageW.argtypes = [W.HWND, W.UINT, W.WPARAM, W.LPARAM]
u.IsWindowVisible.argtypes = [W.HWND]
u.GetForegroundWindow.restype = W.HWND
u.SetWinEventHook.restype = W.HANDLE

CONSOLE_CLASSES = ("ConsoleWindowClass", "CASCADIA_HOSTING_WINDOW_CLASS", "PseudoConsoleWindow")
TERMINAL_EXES = ("windowsterminal.exe", "openconsole.exe", "conhost.exe")


class LASTINPUTINFO(C.Structure):
    _fields_ = [("cbSize", W.UINT), ("dwTime", W.DWORD)]


def idle_seconds() -> float:
    """Seconds since the last keyboard/mouse input in this (interactive) session."""
    li = LASTINPUTINFO()
    li.cbSize = C.sizeof(li)
    if not u.GetLastInputInfo(C.byref(li)):
        return -1.0
    return ((k.GetTickCount() - li.dwTime) & 0xFFFFFFFF) / 1000.0


def hidden_console_class_window() -> None:
    """Create and destroy a never-visible window whose class name is ConsoleWindowClass in this process.
    The WinEvent hook must see it: proves the console monitor works without showing anything."""
    WNDPROC = C.WINFUNCTYPE(C.c_ssize_t, W.HWND, W.UINT, W.WPARAM, W.LPARAM)
    u.DefWindowProcW.restype = C.c_ssize_t
    u.DefWindowProcW.argtypes = [W.HWND, W.UINT, W.WPARAM, W.LPARAM]

    class WNDCLASSW(C.Structure):
        _fields_ = [("style", W.UINT), ("lpfnWndProc", WNDPROC), ("cbClsExtra", C.c_int), ("cbWndExtra", C.c_int),
                    ("hInstance", W.HINSTANCE), ("hIcon", W.HICON), ("hCursor", W.HANDLE), ("hbrBackground", W.HBRUSH),
                    ("lpszMenuName", W.LPCWSTR), ("lpszClassName", W.LPCWSTR)]

    proc = WNDPROC(lambda h, m, w, l: u.DefWindowProcW(h, m, w, l))
    wc = WNDCLASSW()
    wc.lpfnWndProc = proc
    wc.hInstance = k.GetModuleHandleW(None)
    wc.lpszClassName = "ConsoleWindowClass"
    u.RegisterClassW(C.byref(wc))
    u.CreateWindowExW.restype = W.HWND
    u.CreateWindowExW.argtypes = [W.DWORD, W.LPCWSTR, W.LPCWSTR, W.DWORD, C.c_int, C.c_int, C.c_int, C.c_int,
                                  W.HWND, W.HMENU, W.HINSTANCE, W.LPVOID]
    h = u.CreateWindowExW(0x08000080, "ConsoleWindowClass", "rdqa-hook-selftest", 0, 0, 0, 0, 0, None, None, wc.hInstance, None)
    hidden_console_class_window._keep = proc
    return h


class BASIC(C.Structure):
    _fields_ = [("a", C.c_int64), ("b", C.c_int64), ("LimitFlags", W.DWORD), ("mn", C.c_size_t), ("mx", C.c_size_t),
                ("ActiveProcessLimit", W.DWORD), ("af", C.c_size_t), ("pc", W.DWORD), ("sc", W.DWORD)]


class EXT(C.Structure):
    _fields_ = [("b", BASIC), ("io", C.c_uint64 * 6), ("m", C.c_size_t * 4)]


class PE(C.Structure):
    _fields_ = [("s", W.DWORD), ("u", W.DWORD), ("pid", W.DWORD), ("hp", C.c_size_t), ("m", W.DWORD), ("th", W.DWORD),
                ("ppid", W.DWORD), ("pri", C.c_long), ("f", W.DWORD), ("exe", W.WCHAR * 260)]


def job(limit: int, breakaway: bool = True, kill_on_close: bool = True):
    h = k.CreateJobObjectW(None, None)
    e = EXT()
    e.b.LimitFlags = 0x8 | (0x800 if breakaway else 0) | (0x2000 if kill_on_close else 0)
    e.b.ActiveProcessLimit = limit
    if not k.SetInformationJobObject(h, 9, C.byref(e), C.sizeof(e)):
        raise C.WinError(C.get_last_error())
    return h


def job_pids(h_job) -> set:
    """Processes still in our job object, even when their parent is gone (orphaned WebView2 helpers...)."""
    if not h_job:
        return set()
    n = 2048

    class L(C.Structure):
        _fields_ = [("assigned", W.DWORD), ("listed", W.DWORD), ("ids", C.c_size_t * n)]

    lst = L()
    if not k.QueryInformationJobObject(h_job, 3, C.byref(lst), C.sizeof(lst), None):
        return set()
    return {int(lst.ids[i]) for i in range(lst.listed)}


def spawn(argv, h_job, env, cwd, out=None, hidden=False, noactivate=False):
    """Start suspended, put into the job, resume: children can never escape the limit before assignment.
    noactivate: ask for SW_SHOWNOACTIVATE so the first window does not take the foreground."""
    si = None
    if noactivate:
        si = subprocess.STARTUPINFO()
        si.dwFlags = 1          # STARTF_USESHOWWINDOW
        si.wShowWindow = 4      # SW_SHOWNOACTIVATE
    p = subprocess.Popen(argv, env=env, cwd=cwd, stdin=subprocess.DEVNULL, stdout=out or subprocess.DEVNULL,
                         stderr=subprocess.STDOUT, creationflags=0x4 | (0x08000000 if hidden else 0), startupinfo=si)
    if not k.AssignProcessToJobObject(h_job, int(p._handle)):
        err = C.get_last_error()
        p.kill()
        raise C.WinError(err)
    nt.NtResumeProcess(int(p._handle))
    return p


def snap() -> dict:
    h = k.CreateToolhelp32Snapshot(2, 0)
    e = PE()
    e.s = C.sizeof(e)
    out = {}
    ok = k.Process32FirstW(W.HANDLE(h), C.byref(e))
    while ok:
        out[e.pid] = (e.ppid, e.exe)
        ok = k.Process32NextW(W.HANDLE(h), C.byref(e))
    k.CloseHandle(h)
    return out


def image(pid: int) -> str:
    h = k.OpenProcess(0x1000, False, pid)
    if not h:
        return ""
    b = C.create_unicode_buffer(1024)
    n = W.DWORD(1024)
    k.QueryFullProcessImageNameW(h, 0, b, C.byref(n))
    k.CloseHandle(h)
    return b.value


def born(pid: int):
    h = k.OpenProcess(0x1000, False, pid)
    if not h:
        return None
    t = [C.c_uint64() for _ in range(4)]
    ok = k.GetProcessTimes(h, *[C.byref(x) for x in t])
    k.CloseHandle(h)
    return t[0].value if ok else None


def cmdline(pid: int) -> str:
    """Command line via WMI (slow; only for reports)."""
    try:
        r = subprocess.run(["powershell", "-NoProfile", "-Command",
                            f"(Get-CimInstance Win32_Process -Filter 'ProcessId={int(pid)}').CommandLine"],
                           capture_output=True, text=True, timeout=20, creationflags=0x08000000)
        return r.stdout.strip()
    except Exception:  # noqa: BLE001
        return ""


def tree(root: str, roots: set, self_pid: int) -> dict:
    """{pid: (ppid, exe, born)} of processes we own."""
    s = snap()
    rl = root.lower().rstrip("\\") + "\\"
    ids = {p for p in roots if p in s}
    for p, (pp, e) in s.items():
        if p == self_pid:
            continue
        if image(p).lower().startswith(rl):
            ids.add(p)
    changed = True
    while changed:
        changed = False
        for p, (pp, e) in s.items():
            if p in ids or pp not in ids or p == self_pid:
                continue
            a, b = born(pp), born(p)
            if a and b and a <= b:
                ids.add(p)
                changed = True
    return {p: (s[p][0], s[p][1], born(p)) for p in ids}


def terminate(pid: int, expect_born=None) -> bool:
    if expect_born is not None and born(pid) != expect_born:
        return False  # PID reused by someone else
    h = k.OpenProcess(1, False, pid)
    if not h:
        return False
    r = k.TerminateProcess(h, 9)
    k.CloseHandle(h)
    return bool(r)


def cls(h) -> str:
    b = C.create_unicode_buffer(256)
    u.GetClassNameW(h, b, 256)
    return b.value


def wpid(h) -> int:
    d = W.DWORD()
    u.GetWindowThreadProcessId(h, C.byref(d))
    return d.value


def windows(pids: set) -> list:
    out = []
    E = C.WINFUNCTYPE(W.BOOL, W.HWND, W.LPARAM)

    def f(h, _l):
        p = wpid(h)
        if p in pids:
            out.append((h, cls(h), bool(u.IsWindowVisible(h)), p))
        return True

    u.EnumWindows(E(f), 0)
    return out


def foreground() -> dict:
    h = u.GetForegroundWindow()
    if not h:
        return {}
    p = wpid(h)
    return {"pid": p, "cls": cls(h), "exe": os.path.basename(image(p))}
