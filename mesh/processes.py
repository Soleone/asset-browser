"""What differs between Linux and Windows about running the models."""
import os, signal, sys, threading
from contextlib import nullcontext

WINDOWS = sys.platform == "win32"


def python_of(env):
    return env / ("Scripts/python.exe" if WINDOWS else "bin/python")


def stop_with_stdin(read=sys.stdin.read, unless_held=nullcontext()):
    """Ends this and everything it started once read returns, which is when stdin closes. Waits for unless_held."""
    end = join_job() if WINDOWS else join_group()

    def wait():
        read()
        with unless_held:
            end()

    threading.Thread(target=wait, daemon=True).start()


def join_group():
    if os.getpgrp() != os.getpid():
        os.setpgrp()
    return lambda: os.killpg(os.getpgrp(), signal.SIGTERM)


def join_job():
    # Windows has no process groups to end. What a process in a job starts joins the job, and all of it ends together,
    # also when this process crashes.
    import ctypes
    from ctypes import wintypes

    class Limits(ctypes.Structure):  # JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        _fields_ = [("times", ctypes.c_int64 * 2), ("flags", wintypes.DWORD), ("sizes", ctypes.c_size_t * 2),
                    ("processes", wintypes.DWORD), ("affinity", ctypes.c_size_t), ("classes", wintypes.DWORD * 2),
                    ("io", ctypes.c_uint64 * 6), ("memory", ctypes.c_size_t * 4)]

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateJobObjectW.restype = kernel.GetCurrentProcess.restype = wintypes.HANDLE
    kernel.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    kernel.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    kernel.TerminateJobObject.argtypes = [wintypes.HANDLE, wintypes.UINT]
    job = kernel.CreateJobObjectW(None, None)
    limits = Limits(flags=0x2000)  # end everything when the job's last handle closes
    if not (kernel.SetInformationJobObject(job, 9, ctypes.byref(limits), ctypes.sizeof(limits))
            and kernel.AssignProcessToJobObject(job, kernel.GetCurrentProcess())):
        raise ctypes.WinError(ctypes.get_last_error())
    return lambda: kernel.TerminateJobObject(job, 1)
