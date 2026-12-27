using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.Principal;
using System.Text;
using Pomp.Bridge;
using Pomp.Features;
using Pomp.Tools;

namespace Pomp.VSCode.Host.Adapters;

// This runner is only called after Core has approved the exact command and frozen input files.
// A failed security profile, attribute list or process job is fatal: never run as an ordinary process.
internal sealed class AppContainerRunner(CancellationToken lifetime) : IIsolatedProcessRunner
{
    private static readonly string Shell = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
    public bool Available => OperatingSystem.IsWindowsVersionAtLeast(10) && Environment.Is64BitProcess && File.Exists(Shell);

    public Task<IsolatedResult> RunAsync(IsolatedRequest request, CancellationToken token)
    {
        if (!OperatingSystem.IsWindowsVersionAtLeast(10) || !Available) throw new PlatformNotSupportedException("Windows AppContainer is unavailable.");
        request.Validate();
        return RunWindowsAsync(request, token);
    }

    [SupportedOSPlatform("windows10.0")]
    private async Task<IsolatedResult> RunWindowsAsync(IsolatedRequest request, CancellationToken token)
    {
        using var scope = CancellationTokenSource.CreateLinkedTokenSource(lifetime, token);
        scope.Token.ThrowIfCancellationRequested();
        var name = "Pomp.VSCode." + Guid.NewGuid().ToString("N");
        var result = new IsolatedResult();
        Marshal.ThrowExceptionForHR(CreateAppContainerProfile(name, name, name, 0, 0, out var sid));
        try
        {
            var identity = new SecurityIdentifier(sid).Value;
            Marshal.ThrowExceptionForHR(GetAppContainerFolderPath(identity, out var folder));
            var root = Path.Combine(folder, "LocalState");
            var work = Directory.CreateDirectory(Path.Combine(root, "work")).FullName;
            var temp = Directory.CreateDirectory(Path.Combine(root, "temp")).FullName;
            var guard = new PathGuard(work);
            foreach (var file in request.Files)
            {
                var path = guard.Resolve(file.Path);
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                await File.WriteAllTextAsync(path, file.Text, scope.Token);
            }
            await File.WriteAllTextAsync(Path.Combine(root, "command.txt"), request.Command, scope.Token);
            var output = Path.Combine(root, "output.txt");
            var script = """
                $ErrorActionPreference='Stop'
                $global:LASTEXITCODE=0
                $log=[System.IO.StreamWriter]::new([IO.Path]::GetFullPath('..\output.txt'),$false,[Text.Encoding]::UTF8)
                try {
                  $command=[scriptblock]::Create([IO.File]::ReadAllText([IO.Path]::GetFullPath('..\command.txt')))
                  & $command *>&1 | Out-String -Stream | ForEach-Object { if ($log.BaseStream.Position -lt 262144) { $log.WriteLine($_) } }
                  exit $LASTEXITCODE
                } catch { $log.WriteLine($_.Exception.Message); exit 1 } finally { $log.Dispose() }
                """;
            var system = Environment.SystemDirectory;
            var windows = Path.GetDirectoryName(system);
            // No inherited process handles, environment, network capabilities, host tokens or workspace mount.
            var environment = $"PATH={system};{Path.GetDirectoryName(Shell)}\0SystemRoot={windows}\0TEMP={temp}\0TMP={temp}\0USERPROFILE={root}\0WINDIR={windows}\0\0";
            using var job = WindowsJobObject.TryCreate() ?? throw new InvalidOperationException("Cannot create a cleanup job.");
            using var process = Launch(sid, work, environment, script, job);
            result.StartedInContainer = true;
            scope.CancelAfter(TimeSpan.FromSeconds(request.TimeoutSeconds));
            try
            {
                await process.WaitForExitAsync(scope.Token);
                result.ExitCode = process.ExitCode;
            }
            catch (OperationCanceledException) when (!token.IsCancellationRequested && !lifetime.IsCancellationRequested)
            {
                result.Error = "The isolated command timed out.";
            }
            finally
            {
                result.TerminationConfirmed = job.Terminate();
                if (!process.HasExited) await process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(3));
            }
            if (File.Exists(output))
            {
                using var reader = File.OpenText(new PathGuard(root).Resolve(output));
                var text = new char[65537];
                int length = await reader.ReadBlockAsync(text.AsMemory(), token);
                result.OutputTruncated = length > 65536;
                result.Output = new string(text, 0, Math.Min(65536, length));
            }
            return result;
        }
        finally
        {
            FreeSid(sid);
            var cleanup = DeleteAppContainerProfile(name);
            if (cleanup < 0) result.CleanupWarning = $"Could not delete AppContainer {name} (0x{cleanup:X8}).";
        }
    }

    private static Process Launch(nint sid, string directory, string environment, string command, WindowsJobObject job)
    {
        const uint Suspended = 4, NoWindow = 0x08000000, UnicodeEnvironment = 0x400, ExtendedStartup = 0x80000;
        const int SecurityCapabilitiesAttribute = 0x20009;
        nuint bytes = 0;
        InitializeProcThreadAttributeList(0, 1, 0, ref bytes);
        var attributes = Marshal.AllocHGlobal(checked((nint)bytes));
        var capabilities = Marshal.AllocHGlobal(Marshal.SizeOf<SecurityCapabilities>());
        var env = Marshal.StringToHGlobalUni(environment);
        bool initialized = false;
        try
        {
            initialized = InitializeProcThreadAttributeList(attributes, 1, 0, ref bytes);
            if (!initialized) throw new Win32Exception();
            Marshal.StructureToPtr(new SecurityCapabilities { Sid = sid }, capabilities, false);
            if (!UpdateProcThreadAttribute(attributes, 0, SecurityCapabilitiesAttribute, capabilities, (nuint)Marshal.SizeOf<SecurityCapabilities>(), 0, 0)) throw new Win32Exception();
            var startup = new StartupInfoEx { Size = Marshal.SizeOf<StartupInfoEx>(), Attributes = attributes };
            var arguments = new StringBuilder($"\"{Shell}\" -NoLogo -NonInteractive -NoProfile -EncodedCommand {Convert.ToBase64String(Encoding.Unicode.GetBytes(command))}");
            if (!CreateProcessW(Shell, arguments, 0, 0, false, Suspended | NoWindow | UnicodeEnvironment | ExtendedStartup, env, directory, ref startup, out var info))
                throw new Win32Exception();
            Process? child = null;
            try
            {
                child = Process.GetProcessById(info.ProcessId);
                if (!job.TryAssign(child, out var code)) throw new Win32Exception(code);
                if (ResumeThread(info.Thread) == uint.MaxValue) throw new Win32Exception();
                return child;
            }
            catch
            {
                TerminateProcess(info.Process, 1);
                child?.Dispose();
                throw;
            }
            finally { CloseHandle(info.Thread); CloseHandle(info.Process); }
        }
        finally
        {
            if (initialized) DeleteProcThreadAttributeList(attributes);
            Marshal.FreeHGlobal(attributes);
            Marshal.FreeHGlobal(capabilities);
            Marshal.FreeHGlobal(env);
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SecurityCapabilities { public nint Sid, Groups; public uint Count, Reserved; }
    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInformation { public nint Process, Thread; public int ProcessId, ThreadId; }
    [StructLayout(LayoutKind.Sequential)]
    private struct StartupInfoEx
    {
        public int Size;
        public nint Reserved, Desktop, Title;
        public int X, Y, Width, Height, Columns, Rows, Fill, Flags;
        public short Show, ReservedCount;
        public nint ReservedData, Input, Output, Error, Attributes;
    }

    [DllImport("userenv.dll", CharSet = CharSet.Unicode, ExactSpelling = true)] private static extern int CreateAppContainerProfile(string name, string displayName, string description, nint capabilities, int count, out nint sid);
    [DllImport("userenv.dll", CharSet = CharSet.Unicode, ExactSpelling = true)] private static extern int GetAppContainerFolderPath(string sid, [MarshalAs(UnmanagedType.LPWStr)] out string path);
    [DllImport("userenv.dll", CharSet = CharSet.Unicode, ExactSpelling = true)] private static extern int DeleteAppContainerProfile(string name);
    [DllImport("advapi32.dll")] private static extern nint FreeSid(nint sid);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool InitializeProcThreadAttributeList(nint list, int count, int flags, ref nuint size);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool UpdateProcThreadAttribute(nint list, int flags, nint attribute, nint value, nuint size, nint previous, nint returned);
    [DllImport("kernel32.dll")] private static extern void DeleteProcThreadAttributeList(nint list);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)] private static extern bool CreateProcessW(string path, StringBuilder arguments, nint processAttributes, nint threadAttributes, bool inherit, uint flags, nint environment, string directory, ref StartupInfoEx startup, out ProcessInformation info);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern uint ResumeThread(nint thread);
    [DllImport("kernel32.dll")] private static extern bool TerminateProcess(nint process, uint code);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(nint handle);
}
