import { execHostFile } from "@bb/process-utils";
import path from "node:path";
import { z } from "zod";

const inspect = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

public static class Workspace {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern SafeFileHandle CreateFile(string name, uint access, FileShare share,
        IntPtr security, FileMode mode, uint flags, IntPtr template);

    struct IoStatus { public IntPtr Status, Information; }

    [DllImport("ntdll.dll")]
    static extern int NtQueryInformationFile(SafeFileHandle file, out IoStatus status,
        [Out] byte[] buffer, int length, int infoClass);

    const uint ReadAttributes = 0x80, BackupSemantics = 0x02000000;
    const int FileProcessIdsUsingFileInformation = 47;

    public static int[] Inspect(string root) {
        var drive = new DriveInfo(Path.GetPathRoot(root));
        if (drive.DriveType != DriveType.Fixed || drive.DriveFormat != "NTFS")
            throw new IOException("Process inspection requires a local NTFS volume");
        int workers = Math.Min(4, Math.Max(1, Environment.ProcessorCount - 1));
        return Entries(root).AsParallel().WithDegreeOfParallelism(workers)
            .SelectMany(Owners).Distinct().OrderBy(pid => pid).ToArray();
    }

    static IEnumerable<string> Entries(string root) {
        var pending = new Stack<string>();
        pending.Push(root);
        while (pending.Count > 0) {
            string path = pending.Pop();
            FileAttributes attributes;
            try {
                attributes = File.GetAttributes(path);
            } catch (IOException error) {
                if (path == root && (error is FileNotFoundException || error is DirectoryNotFoundException))
                    yield break;
                throw;
            }
            if ((attributes & FileAttributes.ReparsePoint) != 0)
                throw new IOException("Cannot inspect a reparse point: " + path);
            yield return path;
            if ((attributes & FileAttributes.Directory) != 0)
                foreach (var child in Directory.EnumerateFileSystemEntries(path))
                    pending.Push(child);
        }
    }

    static IEnumerable<int> Owners(string path) {
        using (var file = CreateFile(path, ReadAttributes, FileShare.ReadWrite | FileShare.Delete,
                IntPtr.Zero, FileMode.Open, BackupSemantics, IntPtr.Zero)) {
            if (file.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
            IoStatus status;
            var buffer = new byte[4096];
            int rc = NtQueryInformationFile(file, out status, buffer, buffer.Length,
                FileProcessIdsUsingFileInformation);
            if (rc != 0) throw new IOException("Process query failed: " + rc.ToString("X"));
            int count = BitConverter.ToInt32(buffer, 0);
            if (count < 0 || status.Information.ToInt64() != (count + 1L) * IntPtr.Size)
                throw new IOException("Incomplete file process list");
            for (int i = 1; i <= count; i++)
                yield return BitConverter.ToInt32(buffer, i * IntPtr.Size);
        }
    }
}
'@
$ids = [Workspace]::Inspect($env:BB_INSPECT_WORKSPACE)
ConvertTo-Json -InputObject $ids -Compress
`;

export async function windowsWorkspacePids(
  workspace: string,
): Promise<number[]> {
  if (!/^[A-Za-z]:\\/.test(workspace))
    throw new Error("Windows cleanup requires a local workspace path");
  const pending = execHostFile(
    path.join(
      process.env.SystemRoot ?? "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    ),
    ["-NoProfile", "-NonInteractive", "-Command", inspect],
    {
      env: { ...process.env, BB_INSPECT_WORKSPACE: workspace },
      timeout: 25_000,
      encoding: "utf8",
    },
  );
  pending.child.stdin?.end();
  const { stdout } = await pending;
  return z.array(z.int().positive()).parse(JSON.parse(stdout));
}
