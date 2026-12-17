// One Windows job per Agent connection. Join the job *before* launching the CLI:
// even a detached grandchild whose direct parent already exited belongs to this
// job. The unique non-inheritable job handle dies with this host, including on
// forced termination. No PID scans, shell interpolation or elevated privileges.
using System;
using System.IO;
using System.Security.Principal;
using System.Security.AccessControl;
using System.Runtime.InteropServices;
using System.Text;

internal static class ProcessHost {
    const int LaunchFailure = 250;
    const uint KillOnJobClose = 0x2000, ActiveProcessLimit = 0x8, Synchronize = 0x100000;
    const int ExtendedLimits = 9;
    const uint NoWindow = 0x08000000, UseStdHandles = 0x100;

    [StructLayout(LayoutKind.Sequential)]
    struct Limits {
        public long processTime, jobTime;
        public uint flags;
        public UIntPtr minWS, maxWS;
        public uint active;
        public UIntPtr affinity;
        public uint priority, scheduling;
        public ulong readOps, writeOps, otherOps, readBytes, writeBytes, otherBytes;
        public UIntPtr processMemory, jobMemory, maxProcess, maxJob;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct Startup {
        public int size;
        public IntPtr reserved, desktop, title;
        public uint x, y, width, height, charsX, charsY, fill, flags;
        public ushort show, extraSize;
        public IntPtr extra, input, output, error;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Child {
        public IntPtr process, thread;
        public uint pid, tid;
    }

    const string Kernel = "kernel32.dll";
    [DllImport(Kernel)] static extern IntPtr GetCurrentProcess();
    [DllImport(Kernel)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport(Kernel)] static extern IntPtr GetStdHandle(int id);
    [DllImport(Kernel)] static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
    [DllImport(Kernel)] static extern IntPtr CreateJobObjectW(IntPtr attributes, IntPtr name);
    [DllImport(Kernel)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref Limits limits, int length);
    [DllImport(Kernel)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport(Kernel)] static extern uint WaitForMultipleObjects(uint count, IntPtr[] handles, bool all, uint timeout);
    [DllImport(Kernel)] static extern bool GetExitCodeProcess(IntPtr process, out int status);
    [DllImport(Kernel, CharSet = CharSet.Unicode)]
    static extern bool CreateProcessW(string exe, StringBuilder command, IntPtr processAttributes,
        IntPtr threadAttributes, bool inherit, uint flags, IntPtr env, IntPtr cwd,
        ref Startup startup, out Child child);

    [StructLayout(LayoutKind.Sequential)]
    struct SidAndAttributes {
        public IntPtr sid;
        public uint attributes;
    }
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool CreateRestrictedToken(IntPtr token, uint flags, uint disableCount, IntPtr disable,
        uint deleteCount, IntPtr delete, uint restrictCount, SidAndAttributes[] sids, out IntPtr restricted);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateProcessAsUserW(IntPtr token, string exe, StringBuilder command, IntPtr processAttributes,
        IntPtr threadAttributes, bool inherit, uint flags, IntPtr env, IntPtr cwd,
        ref Startup startup, out Child child);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool GetTokenInformation(IntPtr token, int what, IntPtr buffer, int size, out int needed);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool SetTokenInformation(IntPtr token, int what, ref IntPtr buffer, int size);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern uint SetNamedSecurityInfoW(string path, int objectType, uint flags,
        IntPtr owner, IntPtr group, IntPtr dacl, IntPtr sacl);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool SetTokenInformation(IntPtr token, int what, ref SidAndAttributes buffer, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateDesktopW(string name, IntPtr device, IntPtr reserved, uint flags, uint access, ref SecurityAttributes sa);
    [StructLayout(LayoutKind.Sequential)]
    struct SecurityAttributes { public int size; public IntPtr sd; public int inherit; }
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool ConvertStringSecurityDescriptorToSecurityDescriptorW(string str, uint rev, out IntPtr sd, IntPtr size);
    [DllImport("advapi32.dll")]
    static extern bool GetSecurityDescriptorSacl(IntPtr sd, out bool present, out IntPtr acl, out bool inherited);

    // This host only launches one CLI. Windows releases the native buffers
    // and handles together with the host and the kill-on-close job.
    static IntPtr Binary(SecurityIdentifier id) {
        var bytes = new byte[id.BinaryLength];
        id.GetBinaryForm(bytes, 0);
        return Copy(bytes);
    }
    static IntPtr Copy(byte[] bytes) {
        var ptr = Marshal.AllocHGlobal(bytes.Length);
        Marshal.Copy(bytes, 0, ptr, bytes.Length);
        return ptr;
    }
    static IntPtr LowDescriptor() {
        IntPtr sd;
        if (!ConvertStringSecurityDescriptorToSecurityDescriptorW("S:(ML;OICI;NW;;;LW)", 1, out sd, IntPtr.Zero))
            throw new InvalidOperationException();
        return sd;
    }

    // Private copies only. Do not inherit broad grants from a shared drive.
    static void Grant(string path, SecurityIdentifier user, SecurityIdentifier scope) {
        if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0) throw new IOException();
        var acl = new DirectorySecurity();
        acl.SetAccessRuleProtection(true, false);
        var inherits = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;
        acl.AddAccessRule(new FileSystemAccessRule(user, FileSystemRights.FullControl, inherits,
            PropagationFlags.None, AccessControlType.Allow));
        acl.AddAccessRule(new FileSystemAccessRule(scope, FileSystemRights.Modify, inherits,
            PropagationFlags.None, AccessControlType.Allow));
        Directory.SetAccessControl(path, acl);
        IntPtr sacl;
        bool present, inherited;
        if (!GetSecurityDescriptorSacl(LowDescriptor(), out present, out sacl, out inherited) ||
            !present || sacl == IntPtr.Zero ||
            SetNamedSecurityInfoW(path, 1, 0x10, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, sacl) != 0)
            throw new InvalidOperationException();
    }
    static bool PrivateName(string value) {
        return value.Length == 6 && System.Text.RegularExpressions.Regex.IsMatch(value, "^[A-Za-z0-9]+$");
    }
    static IntPtr Restricted(bool readOnly, string runtime, ref Startup startup) {
        var work = new DirectoryInfo(Environment.CurrentDirectory);
        if (work.Name != "work" || work.Parent.Parent.Name != "isolated" ||
            !work.Parent.Name.StartsWith("agent-", StringComparison.Ordinal) ||
            !PrivateName(work.Parent.Name.Substring(6)) || !PrivateName(runtime))
            throw new InvalidOperationException();
        for (var dir = work; dir != null; dir = dir.Parent)
            if ((dir.Attributes & FileAttributes.ReparsePoint) != 0) throw new IOException();
        var raw = Guid.NewGuid().ToByteArray();
        var scope = new SecurityIdentifier("S-1-5-21-" + BitConverter.ToUInt32(raw, 0) + "-" +
            BitConverter.ToUInt32(raw, 4) + "-" + BitConverter.ToUInt32(raw, 8) + "-" + BitConverter.ToUInt32(raw, 12));
        var user = WindowsIdentity.GetCurrent().User;
        Grant(Path.Combine(work.Parent.FullName, "run-" + runtime), user, scope);
        if (!readOnly) Grant(work.FullName, user, scope);

        // Integrity blocks ordinary external writes even on permissive volumes.
        // The additional SID check separates low-integrity copies. Never put
        // the account SID in the restricting SID list.
        IntPtr original, token;
        int needed;
        var buffer = Marshal.AllocHGlobal(1024);
        const int TokenLogonSid = 28, TokenDefaultDacl = 6, TokenIntegrityLevel = 25;
        const uint DisableMaxPrivilege = 1, WriteRestricted = 8;
        if (!OpenProcessToken(GetCurrentProcess(), 0x8f, out original) ||
            !GetTokenInformation(original, TokenLogonSid, buffer, 1024, out needed)) throw new InvalidOperationException();
        var logon = Marshal.ReadIntPtr(buffer, IntPtr.Size);
        var ids = new[] {
            new SidAndAttributes { sid = Binary(scope) },
            new SidAndAttributes { sid = logon },
            // NPFS grants writes to the pipe owner, SYSTEM and administrators.
            // This SID participates only in the second (restricting) check,
            // never in the account's primary permissions. Private copies omit
            // SYSTEM explicitly so only the matching scope passes there.
            new SidAndAttributes { sid = Binary(new SecurityIdentifier("S-1-5-18")) },
            new SidAndAttributes { sid = Binary(new SecurityIdentifier("S-1-1-0")) }
        };
        if (!CreateRestrictedToken(original, DisableMaxPrivilege | WriteRestricted,
            0, IntPtr.Zero, 0, IntPtr.Zero, (uint)ids.Length, ids, out token)) throw new InvalidOperationException();
        var acl = new RawAcl(2, 3);
        foreach (var id in new[] { user, new SecurityIdentifier(logon), scope })
            acl.InsertAce(acl.Count, new CommonAce(AceFlags.None, AceQualifier.AccessAllowed, 0x10000000, id, false, null));
        var bytes = new byte[acl.BinaryLength];
        acl.GetBinaryForm(bytes, 0);
        var dacl = Copy(bytes);
        var low = new SecurityIdentifier("S-1-16-4096");
        var label = new SidAndAttributes { sid = Binary(low), attributes = 0x20 };
        if (!SetTokenInformation(token, TokenDefaultDacl, ref dacl, IntPtr.Size) ||
            !SetTokenInformation(token, TokenIntegrityLevel, ref label, Marshal.SizeOf(label) + low.BinaryLength))
            throw new InvalidOperationException();

        // Keep descendants off the interactive desktop. Never switch to it.
        var desk = "Rita-" + Guid.NewGuid().ToString("N");
        var sa = new SecurityAttributes {
            size = Marshal.SizeOf(typeof(SecurityAttributes)), sd = LowDescriptor()
        };
        if (CreateDesktopW(desk, IntPtr.Zero, IntPtr.Zero, 0, 2, ref sa) == IntPtr.Zero)
            throw new InvalidOperationException();
        startup.desktop = Marshal.StringToHGlobalUni("winsta0\\" + desk);
        return token;
    }

    static int Main(string[] args) {
        try { return Run(args); }
        catch { return LaunchFailure; }
    }
    static int Run(string[] args) {
        uint owner;
        if (args.Length < 2) return LaunchFailure;
        var prefix = args[0].Split('-');
        bool textOnly = prefix.Length == 3 && prefix[1] == "text";
        if (!uint.TryParse(prefix[0], out owner) || (prefix.Length != 1 &&
            (prefix.Length != 3 || (prefix[1] != "ro" && prefix[1] != "rw" && !textOnly)))) return LaunchFailure;
        IntPtr parent = OpenProcess(Synchronize, false, owner);
        IntPtr job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
        var limits = new Limits { flags = KillOnJobClose };
        // This host joins first, followed by the CLI itself. A text-only
        // session cannot create another process, even from a native tool
        // that would normally be auto-approved by the CLI.
        if (textOnly) {
            limits.flags |= ActiveProcessLimit;
            limits.active = 2;
        }
        if (parent == IntPtr.Zero || job == IntPtr.Zero ||
            !SetInformationJobObject(job, ExtendedLimits, ref limits, Marshal.SizeOf(limits)) ||
            !AssignProcessToJobObject(job, GetCurrentProcess())) return LaunchFailure;

        // Preserve libuv's exact Windows quoting of the executable, empty
        // arguments, Unicode and embedded quotes. Only the absolute host path
        // and owner/scope argument precede the real command.
        string line = Environment.CommandLine;
        int end = line[0] == '"' ? line.IndexOf('"', 1) + 1 : line.IndexOf(' ');
        if (end < 1) return LaunchFailure;
        string tail = line.Substring(end).TrimStart();
        if (!tail.StartsWith(args[0] + " ", StringComparison.Ordinal)) return LaunchFailure;
        var cmd = new StringBuilder(tail.Substring(args[0].Length + 1));
        var startup = new Startup {
            size = Marshal.SizeOf(typeof(Startup)), flags = UseStdHandles,
            input = GetStdHandle(-10), output = GetStdHandle(-11), error = GetStdHandle(-12)
        };
        if (!SetHandleInformation(startup.input, 1, 1) ||
            !SetHandleInformation(startup.output, 1, 1) ||
            !SetHandleInformation(startup.error, 1, 1)) return LaunchFailure;
        Child child;
        if (prefix.Length == 3) {
            var restricted = Restricted(prefix[1] != "rw", prefix[2], ref startup);
            if (!CreateProcessAsUserW(restricted, args[1], cmd, IntPtr.Zero, IntPtr.Zero, true, NoWindow,
                IntPtr.Zero, IntPtr.Zero, ref startup, out child)) return LaunchFailure;
        } else if (!CreateProcessW(args[1], cmd, IntPtr.Zero, IntPtr.Zero, true, NoWindow,
            IntPtr.Zero, IntPtr.Zero, ref startup, out child)) return LaunchFailure;

        int status;
        // Wait for the actual process handles. Even if the Electron parent
        // crashes, our exit will immediately release this job and all handles.
        if (WaitForMultipleObjects(2, new[] { child.process, parent }, false, uint.MaxValue) == 0 &&
            GetExitCodeProcess(child.process, out status)) return status;
        return LaunchFailure;
    }
}
