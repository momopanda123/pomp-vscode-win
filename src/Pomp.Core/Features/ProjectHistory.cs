using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Pomp.Adapters;

namespace Pomp.Features
{
    /// <summary>Offline exchange between two POMP local stores. The caller must stop both hosts and own the workspace.</summary>
    public static class ProjectHistory
    {
        public static int Exchange(string workspaceRoot, string visualStudioData, string codeData)
        {
            var root = Path.GetFullPath(workspaceRoot);
            var vs = ProjectData.SharedLocalFolder(root);
            var code = ProjectData.Prepare(root);
            using var plan = new ExchangePlan(WorkspaceJsonFile.UserDataPath(codeData, "history-titles", root));
            foreach (var folder in new[] { vs, code })
            {
                var marker = Path.Combine(folder, WorkspaceOrigin.MarkerName);
                plan.Lock(marker);
                var origin = WorkspaceOrigin.ReadMarker(marker, out _);
                if (origin != null && !SameRoot(root, origin))
                    throw new InvalidDataException("Open the moved workspace in its original IDE first.");
            }
            var sessions = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (var folder in new[] { vs, code })
            {
                var source = Path.Combine(folder, "sessions");
                var target = Path.Combine(folder == vs ? code : vs, "sessions");
                ProjectData.CheckDirectPath(source);
                if (!Directory.Exists(source)) continue;
                foreach (var file in Directory.EnumerateFiles(source, "*.jsonl"))
                {
                    ProjectData.CheckDirectPath(file);
                    using var input = File.OpenRead(file);
                    var opening = RecentSessionStore.ReadOpeningLines(input);
                    var header = opening.SessionHeader;
                    var id = (string)header["id"]!;
                    var name = Path.GetFileName(file);
                    if (id.Length > 256 || id.Any(char.IsControl) || !SameRoot(root, (string?)header["cwd"]) ||
                        sessions.TryGetValue(id, out var prior) && prior != name)
                        throw new InvalidDataException("Conflicting session identity or workspace: " + name);
                    sessions[id] = name;
                    plan.Copy(file, Path.Combine(target, name), journal: true, titledSession: opening.HasExactTitleSlot ? id : null);
                    var stem = Path.GetFileNameWithoutExtension(name);
                    if (stem.Length == 0 || stem == "." || stem == "..") throw new InvalidDataException("Invalid journal name.");
                    plan.Tree(Path.Combine(source, stem), Path.Combine(target, stem));
                }
            }
            foreach (var id in sessions.Keys)
            {
                var codeJournal = TeamMessageJournal.FileName(root, id);
                var vsJournal = Path.Combine(vs, "team-messages", Path.GetFileName(codeJournal));
                if (LocalStoreJson.Exists(codeJournal)) plan.Copy(codeJournal, vsJournal, journal: true);
                else if (LocalStoreJson.Exists(vsJournal)) plan.Copy(vsJournal, codeJournal, journal: true);
            }

            foreach (var local in new[] { vs, code })
            {
                var other = local == vs ? code : vs;
                void Merge(string file, int limit, Action<JObject, JObject> combine) =>
                    plan.Merge(Path.Combine(local, file), Path.Combine(other, file), limit, combine);
                Merge(ConversationTabStore.FileName, ConversationTabStore.MaxBytes, (dest, from) => MergeTabs(dest, from, sessions));
                Merge("recent-sessions.json", RecentSessionStore.MaxStoreBytes, (dest, from) =>
                {
                    var rows = RecentSessionStore.Validate(from, root);
                    if (!dest.HasValues) { dest["root"] = root; dest["entries"] = new JArray(); }
                    var current = RecentSessionStore.Validate(dest, root);
                    var known = new HashSet<string>(current.Select(r => (string)r["sessionId"]!), StringComparer.Ordinal);
                    foreach (var row in rows.Cast<JObject>())
                    {
                        var id = (string)row["sessionId"]!;
                        if (!sessions.TryGetValue(id, out var name) ||
                            !string.Equals((string?)row["path"], Path.Combine(other, "sessions", name), StringComparison.OrdinalIgnoreCase) || !known.Add(id)) continue;
                        var path = Path.Combine(local, "sessions", name);
                        row["path"] = path; row["id"] = ContentHash.Compute(path);
                        current.Add(row);
                    }
                });
                Merge("agent-history.json", AgentRunHistory.MaxBytes, (dest, from) =>
                {
                    AgentRunHistory.ValidateStore(from);
                    AddMissing(dest, from, "entries", r => (string)r["id"]!, r => (string?)r["status"] != "running");
                    AgentRunHistory.ValidateStore(dest);
                });
                Merge("case-feedback.json", CaseFeedbackStore.MaxBytes, (dest, from) =>
                {
                    CaseFeedbackStore.ValidateStore(from);
                    AddMissing(dest, from, "proposals", r => (string)r["proposalId"]!, r => (string?)r["status"] is "draft" or "accepted");
                    CaseFeedbackStore.ValidateStore(dest);
                });
                Merge("code-summaries.json", 1024 * 1024, (dest, from) =>
                {
                    CodeSummaryCache.Validate(from, root);
                    if (!dest.HasValues) dest["root"] = root;
                    AddMissing(dest, from, "entries", r => (string?)r["kind"] + ":" + (string?)r["path"]);
                    CodeSummaryCache.Validate(dest, root);
                });
                Merge("avatars.json", AgentAvatars.MaxFileBytes, (dest, from) =>
                {
                    var pictures = AgentAvatars.Pictures(from);
                    var current = AgentAvatars.Pictures(dest.HasValues ? dest : null);
                    foreach (var role in pictures.Properties()) if (current[role.Name] == null) current.Add(role.Name, role.Value);
                    dest["roles"] = current;
                });
                foreach (var shape in new[] { KnowledgeSelection.Shape, RuleSelection.Shape, KnowledgeDisplayOrder.Shape, AgentHookStore.Shape, AutomationRunStore.Shape, AgentHookStore.WorkflowShape })
                {
                    var workflow = shape == AgentHookStore.WorkflowShape;
                    string FileFor(string dir) => workflow ? WorkspaceJsonFile.UserDataPath(dir == vs ? visualStudioData : codeData, shape.Folder, root)
                        : Path.Combine(dir, shape.Folder + ".json");
                    plan.Merge(FileFor(local), FileFor(other), shape.MaxBytes, (dest, from) =>
                    {
                        var sourceRows = WorkspaceJsonFile.Parse(from.ToString(Formatting.None), shape);
                        if (workflow)
                        {
                            AgentHookStore.CheckWorkflowEntries(sourceRows);
                            if (dest.HasValues)
                            {
                                var existing = WorkspaceJsonFile.Parse(dest.ToString(Formatting.None), shape)
                                    .ToDictionary(row => (string)row["id"]!, StringComparer.Ordinal);
                                foreach (var row in sourceRows)
                                    if (row["action"] == null && existing.TryGetValue((string)row["id"]!, out var old) && !JToken.DeepEquals(old, row))
                                        throw new InvalidDataException("Different saved workflows have the same ID: " + (string?)row["name"]);
                            }
                        }
                        AddMissing(dest, from, shape.Rows, r => (string)r["id"]!, row =>
                        {
                            if (shape == KnowledgeSelection.Shape || shape == RuleSelection.Shape) return sessions.ContainsKey((string)row["sessionId"]!);
                            if (shape == AutomationRunStore.Shape) return row["endedAt"]?.Type == JTokenType.String;
                            // Never enable a rule merely because it was active in the other IDE.
                            if (shape == AgentHookStore.Shape || workflow && row["action"] != null) row["enabled"] = false;
                            return true;
                        });
                        var rows = WorkspaceJsonFile.Parse(dest.ToString(Formatting.None), shape);
                        if (workflow) AgentHookStore.CheckWorkflowEntries(rows);
                    });
                }
            }
            return plan.Commit();
        }

        private static bool SameRoot(string root, string? other) => !string.IsNullOrEmpty(other) && Path.IsPathRooted(other!) &&
            string.Equals(Path.GetFullPath(other!).TrimEnd('/', '\\'), root.TrimEnd('/', '\\'), Path.DirectorySeparatorChar == '\\' ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal);

        private static void AddMissing(JObject dest, JObject source, string key, Func<JObject, string> id, Func<JObject, bool>? include = null)
        {
            if (dest[key] == null) dest[key] = new JArray();
            var rows = (JArray)dest[key]!;
            var known = new HashSet<string>(rows.Cast<JObject>().Select(id), StringComparer.Ordinal);
            foreach (var row in ((JArray)source[key]!).Cast<JObject>())
                if (known.Add(id(row)) && (include == null || include(row))) rows.Add(row);
        }

        private static void MergeTabs(JObject dest, JObject from, Dictionary<string, string> sessions)
        {
            var source = ConversationTabStore.ValidateCurrent(from);
            if (!dest.HasValues) dest["conversations"] = new JArray();
            var current = ConversationTabStore.ValidateCurrent(dest);
            var known = current.Conversations.ToDictionary(r => r.SessionId, StringComparer.Ordinal);
            var occupied = new HashSet<string>(current.Conversations.Where(r => r.Open).Select(r => r.Slot ?? r.Partner.Kind + ":" + r.Partner.Id));
            var empty = occupied.Count == 0 && current.Main == null;
            foreach (var row in ((JArray)from["conversations"]!).Cast<JObject>())
            {
                var id = (string)row["sessionId"]!;
                if (!sessions.ContainsKey(id)) continue; // No ACP references or empty, unpublished sessions.
                var partner = row["partner"]!;
                if (known.TryGetValue(id, out var prior))
                {
                    if (prior.Partner.Kind != (string?)partner["kind"] || prior.Partner.Id != (string?)partner["id"])
                        throw new InvalidDataException("Conflicting conversation partner: " + id);
                    continue;
                }
                if ((bool)row["open"]! && !occupied.Add((string?)row["slot"] ?? (string?)partner["kind"] + ":" + (string?)partner["id"])) row["open"] = false;
                ((JArray)dest["conversations"]!).Add(row);
                if (empty && (bool)row["open"]! && source.Selected == id) dest["selected"] = id;
            }
            if (empty && source.Main != null && sessions.ContainsKey(source.Main))
            {
                dest["main"] = source.Main; dest["mainOpen"] = source.MainOpen;
            }
            ConversationTabStore.ValidateCurrent(dest);
        }
    }
}
