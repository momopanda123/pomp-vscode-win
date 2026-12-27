using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Pomp.Adapters;
using Pomp.Internal;

namespace Pomp.Features
{
    /// <summary>Prepare both directions before publishing anything. Never infer recency from timestamps.</summary>
    internal sealed class ExchangePlan : IDisposable
    {
        private readonly Dictionary<string, FileStream> leases = new Dictionary<string, FileStream>(StringComparer.OrdinalIgnoreCase);
        private readonly List<(string Target, string Temp, string? Previous)> pending = new List<(string, string, string?)>();
        private readonly HashSet<string> seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        private readonly byte[] buffer = new byte[81920], other = new byte[81920];

        // omp rewrites the first line in place. Keep only fingerprints of the last agreed slots, outside
        // the workspace, so a rename can be distinguished from two independent edits without trusting clocks.
        private const int TitleIndexLimit = 16 * 1024 * 1024;
        private readonly string titleIndex;
        private readonly JObject? previousTitles;
        private readonly string? titleIndexHash;
        private readonly JObject nextTitles = new JObject();
        private readonly byte[] slot = new byte[RecentSessionStore.TitleSlotBytes];

        internal ExchangePlan(string titleIndex)
        {
            this.titleIndex = titleIndex;
            previousTitles = LocalStoreJson.Read(titleIndex, TitleIndexLimit, true, out titleIndexHash);
        }

        private string TitleHash(FileStream input)
        {
            var offset = 0;
            while (offset < slot.Length)
            {
                var read = input.Read(slot, offset, slot.Length - offset);
                if (read == 0) throw Conflict(input.Name);
                offset += read;
            }
            return ToolResourceFiles.Hash(slot);
        }

        internal void Lock(string path)
        {
            var file = path + ".lock";
            if (leases.ContainsKey(file)) return;
            ProjectData.CheckDirectPath(file);
            Directory.CreateDirectory(Path.GetDirectoryName(file)!);
            leases.Add(file, new FileStream(file, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None));
        }

        internal void Merge(string target, string source, int limit, Action<JObject, JObject> combine)
        {
            if (!LocalStoreJson.Exists(source)) return;
            Lock(source); Lock(target);
            var previous = LocalStoreJson.Exists(target) ? ToolResourceFiles.HashFile(target, limit) ?? throw LocalStoreJson.Changed() : null;
            var original = StoreJson.Read(target, limit, 16, FileShare.Read);
            if (original != null && !original.HasValues) throw new InvalidDataException("Empty store: " + Path.GetFileName(target));
            var next = (JObject?)original?.DeepClone() ?? new JObject();
            combine(next, StoreJson.Read(source, limit, 16, FileShare.Read) ?? throw LocalStoreJson.Changed());
            if (!JToken.DeepEquals(original, next)) StageJson(target, previous, next, limit);
        }

        private void StageJson(string target, string? previous, JObject next, int limit)
        {
            var bytes = Encoding.UTF8.GetBytes(next.ToString(Formatting.None));
            if (bytes.Length > limit) throw new InvalidDataException("Merged store exceeds its size limit: " + Path.GetFileName(target));
            using var output = Stage(target, previous);
            output.Write(bytes, 0, bytes.Length);
        }

        internal void Tree(string source, string target, int depth = 0)
        {
            ProjectData.CheckDirectPath(source);
            if (!Directory.Exists(source)) return;
            if (depth > 64) throw new InvalidDataException("Artifact tree is too deep.");
            foreach (var path in Directory.EnumerateFileSystemEntries(source))
            {
                ToolResourceFiles.CheckNotLinked(path);
                var dest = Path.Combine(target, Path.GetFileName(path));
                if (Directory.Exists(path)) Tree(path, dest, depth + 1);
                else Copy(path, dest, journal: string.Equals(Path.GetExtension(path), ".jsonl", StringComparison.OrdinalIgnoreCase));
            }
        }

        // Returns the only permissible source of a changed slot, or null for a normal prefix comparison.
        private FileStream? CompareTitles(string sessionId, FileStream first, FileStream? second)
        {
            var key = ContentHash.Compute(sessionId);
            var title = TitleHash(first);
            nextTitles[key] = title;
            if (second == null) return null;
            var incoming = TitleHash(second);
            if (title == incoming) return null;

            second.Position = 0;
            if (!RecentSessionStore.ReadOpeningLines(second).HasExactTitleSlot) throw Conflict(second.Name);
            second.Position = slot.Length;
            var baseline = (string?)previousTitles?[key];
            // A rename on one side and an append on the other are independent edits, not a continuation.
            if (baseline == incoming && first.Length >= second.Length) return first;
            if (baseline != title || second.Length < first.Length) throw Conflict(second.Name);
            nextTitles[key] = incoming;
            return second;
        }

        internal void Copy(string source, string target, bool journal, string? titledSession = null)
        {
            if (!seen.Add(source)) return;
            seen.Add(target);
            ProjectData.CheckDirectPath(source);
            string? previous = null;
            using var first = File.OpenRead(source);
            using var second = LocalStoreJson.Exists(target) ? File.OpenRead(target) : null;
            var left = first;
            var renamed = titledSession == null ? null : CompareTitles(titledSession, first, second);
            if (second != null)
            {
                var right = second;
                if (first.Length < second.Length || renamed == second)
                {
                    left = second;
                    right = first;
                    target = source;
                }
                while (right.Position < right.Length)
                {
                    var count = right.Read(buffer, 0, buffer.Length);
                    if (count == 0) throw LocalStoreJson.Changed();
                    var offset = 0;
                    while (offset < count)
                    {
                        var read = left.Read(other, offset, count - offset);
                        if (read == 0) throw LocalStoreJson.Changed();
                        offset += read;
                    }
                    for (var i = 0; i < count; i++) if (buffer[i] != other[i]) throw Conflict(target);
                }
                if (left.Length == right.Length && renamed == null) return;
                if (!journal) throw Conflict(target);
                right.Position = 0;
                previous = ToolResourceFiles.HashOpen(right, long.MaxValue) ?? throw LocalStoreJson.Changed();
            }
            left.Position = 0;
            using var output = Stage(target, previous);
            left.CopyTo(output);
        }

        private static InvalidDataException Conflict(string path) => new InvalidDataException("History diverged; neither copy was replaced: " + Path.GetFileName(path));

        private FileStream Stage(string target, string? previous)
        {
            ProjectData.CheckDirectPath(target);
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            var temp = target + "." + Guid.NewGuid().ToString("N") + ".tmp";
            var output = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None);
            seen.Add(temp); // The reverse walk must not treat a staged artifact as another source.
            pending.Add((target, temp, previous));
            return output;
        }

        internal int Commit()
        {
            var synced = pending.Count;
            // Publish the baseline last, and only if all the journals and manifests passed validation.
            if ((previousTitles != null || nextTitles.HasValues) && !JToken.DeepEquals(previousTitles, nextTitles))
                StageJson(titleIndex, titleIndexHash, nextTitles, TitleIndexLimit);
            foreach (var item in pending) LocalStoreJson.RequireHash(item.Target, item.Previous);
            foreach (var item in pending)
            {
                ProjectData.CheckDirectPath(item.Temp);
                if (item.Previous == null) File.Move(item.Temp, item.Target);
                else
                {
                    using var pin = LocalStoreJson.Pin(item.Target, item.Previous);
                    File.Replace(item.Temp, item.Target, item.Target == titleIndex ? null : item.Temp + ".bak");
                }
            }
            return synced;
        }

        public void Dispose()
        {
            try
            {
                foreach (var item in pending) if (File.Exists(item.Temp)) File.Delete(item.Temp);
            }
            finally { foreach (var lease in leases.Values) lease.Dispose(); }
        }
    }
}
