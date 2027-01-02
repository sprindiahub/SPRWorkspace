// fullspeed.exe <pid> [<pid> ...]   Started by main.js for the app's own processes.
// Windows 11 moves a minimised app to the slow processor cores, where a busy PC starves a call: voice stops and a shared
// screen freezes until the window is opened again. This is the documented way for an app to opt out of that.
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;

static class FullSpeed {
  [StructLayout(LayoutKind.Sequential)] struct Throttling { public uint Version, ControlMask, StateMask; }
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool SetProcessInformation(IntPtr process, int infoClass, ref Throttling info, int size);
  const int ProcessPowerThrottling = 4;
  const uint ExecutionSpeed = 1, IgnoreTimerResolution = 4;

  static bool Set(IntPtr h, uint mask) {
    var t = new Throttling { Version = 1, ControlMask = mask, StateMask = 0 };
    return SetProcessInformation(h, ProcessPowerThrottling, ref t, Marshal.SizeOf(t));
  }
  // Exit code: how many processes could not be changed
  static int Main(string[] args) {
    int failed = 0;
    foreach (var a in args) {
      try {
        using (var p = Process.GetProcessById(int.Parse(a)))
          if (!Set(p.Handle, ExecutionSpeed | IgnoreTimerResolution) && !Set(p.Handle, ExecutionSpeed)) failed++;   // Windows 10 knows only the first
      } catch { failed++; }
    }
    return failed;
  }
}
