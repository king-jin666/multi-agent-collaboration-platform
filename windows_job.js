// A short-lived Node process owns one Windows job. Its last handle closes on
// exit (including taskkill), so even grandchildren with dead parents die.
const { execFileSync, spawn } = require('node:child_process');
const path = require('node:path');

const setup = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class TaskJob {
    [StructLayout(LayoutKind.Sequential)]
    struct Limits {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinWorkingSet, MaxWorkingSet;
        public uint ActiveProcesses;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Extended {
        public Limits Basic;
        public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcess, PeakJob;
    }
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool SetInformationJobObject(IntPtr job, int type, ref Extended info, int size);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool DuplicateHandle(IntPtr source, IntPtr handle, IntPtr target,
        out IntPtr copy, uint access, bool inherit, uint options);
    public static void Attach(IntPtr owner) {
        IntPtr job = CreateJobObject(IntPtr.Zero, null), copy;
        Extended info = new Extended();
        info.Basic.Flags = 0x2000 | 0x8; // KILL_ON_JOB_CLOSE | ACTIVE_PROCESS
        info.Basic.ActiveProcesses = 32;
        if (job == IntPtr.Zero ||
            !SetInformationJobObject(job, 9, ref info, Marshal.SizeOf(info)) ||
            !DuplicateHandle(new IntPtr(-1), job, owner, out copy, 0, false, 2) ||
            !AssignProcessToJobObject(job, owner))
            throw new Win32Exception();
    }
}
'@
[TaskJob]::Attach((Get-Process -Id ${process.pid}).Handle)
`;

if (require.main === module) {
  const ps = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  execFileSync(ps, ['-NoProfile', '-NonInteractive', '-Command', setup],
    { windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'], timeout: 20000 });
  const [, , shell, command, ...args] = process.argv;
  const child = spawn(command, args, { shell: shell === 'true', windowsHide: true, stdio: 'inherit' });
  child.on('exit', code => process.exit(code ?? 1));
}
