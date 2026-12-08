using System;
using System.Collections.Generic;
using System.IO;

namespace SolDesktop
{
    internal sealed class SaveEntry
    {
        public string id { get; set; }
        public string name { get; set; }
        public string directory { get; set; }
        public long size { get; set; }
        internal string PathOnDisk { get { return Path.Combine(directory, name); } }
    }

    internal sealed class ScanResult
    {
        public List<SaveEntry> files { get; private set; }
        public int skipped { get; set; }
        public bool truncated { get; set; }

        public ScanResult() { files = new List<SaveEntry>(); }
    }

    internal static class SaveCatalog
    {
        private const int FileLimit = 5000;
        private const int DirectoryLimit = 25000;
        internal const int MaxFileSize = 32 * 1024 * 1024;

        internal static IEnumerable<string> DefaultRoots()
        {
            string roaming = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            yield return Path.Combine(roaming, "Macromedia", "Flash Player", "#SharedObjects");
            yield return Path.Combine(roaming, "Adobe", "Flash Player", "#SharedObjects");
            yield return Path.Combine(local, "ruffle", "SharedObjects");
            foreach (string browser in new[] { @"Google\Chrome\User Data", @"Chromium\User Data", @"Microsoft\Edge\User Data" })
            {
                foreach (string profile in GetProfiles(Path.Combine(local, browser)))
                {
                    string pepper = Path.Combine(profile, @"Pepper Data\Shockwave Flash\WritableRoot");
                    yield return Path.Combine(pepper, "#SharedObjects");
                    yield return Path.Combine(pepper, @"Macromedia\Flash Player\#SharedObjects");
                }
            }
        }

        private static string[] GetProfiles(string root)
        {
            try { return Directory.Exists(root) ? Directory.GetDirectories(root) : new string[0]; }
            catch (IOException) { return new string[0]; }
            catch (UnauthorizedAccessException) { return new string[0]; }
        }

        internal static ScanResult Scan(IEnumerable<string> roots)
        {
            var result = new ScanResult();
            var dirs = new Stack<DirectoryInfo>();
            var visited = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (string root in roots)
                if (Directory.Exists(root)) dirs.Push(new DirectoryInfo(root));

            while (dirs.Count > 0)
            {
                DirectoryInfo dir = dirs.Pop();
                if (!visited.Add(dir.FullName)) continue;
                if (visited.Count > DirectoryLimit)
                {
                    result.truncated = true;
                    return result;
                }
                try
                {
                    if (IsLink(dir.Attributes)) continue;
                    foreach (FileSystemInfo entry in dir.EnumerateFileSystemInfos())
                    {
                        try
                        {
                            if (IsLink(entry.Attributes)) continue;
                            var subdir = entry as DirectoryInfo;
                            if (subdir != null) { dirs.Push(subdir); continue; }
                            if (!string.Equals(entry.Extension, ".sol", StringComparison.OrdinalIgnoreCase)) continue;
                            if (result.files.Count == FileLimit)
                            {
                                result.truncated = true;
                                return result;
                            }
                            var file = (FileInfo)entry;
                            result.files.Add(new SaveEntry
                            {
                                id = Guid.NewGuid().ToString("N"),
                                name = file.Name,
                                directory = dir.FullName,
                                size = file.Length,
                            });
                        }
                        catch (IOException) { result.skipped++; }
                        catch (UnauthorizedAccessException) { result.skipped++; }
                    }
                }
                catch (IOException) { result.skipped++; }
                catch (UnauthorizedAccessException) { result.skipped++; }
            }
            return result;
        }

        private static bool IsLink(FileAttributes attributes)
        {
            return (attributes & FileAttributes.ReparsePoint) != 0;
        }

        internal static bool IsAvailable(SaveEntry entry)
        {
            var file = new FileInfo(entry.PathOnDisk);
            if (!file.Exists || IsLink(file.Attributes)) return false;
            for (DirectoryInfo dir = file.Directory; dir != null; dir = dir.Parent)
                if (IsLink(dir.Attributes)) return false;
            return true;
        }

        internal static MemoryStream Read(SaveEntry entry)
        {
            if (!IsAvailable(entry)) return null;
            using (var source = new FileStream(entry.PathOnDisk, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
            {
                if (source.Length > MaxFileSize) return null;
                var bytes = new byte[(int)source.Length];
                int offset = 0;
                while (offset < bytes.Length)
                {
                    int count = source.Read(bytes, offset, bytes.Length - offset);
                    if (count == 0) return null;
                    offset += count;
                }
                return new MemoryStream(bytes, false);
            }
        }
    }
}
