using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Pomp.Adapters;
using Pomp.Features;
using Pomp.Hosting;
using Pomp.Json;
using Pomp.Protocol;
using Pomp.Ui;
using Pomp.VSCode.Host.Rpc;

namespace Pomp.VSCode.Host.Hosting;

internal sealed class VsCodePompSettings : IPompSettings, IDefaultAgentSettings, IModelContextSettings, IPompModeSettings,
    IWorkScopeSettings, IBackgroundSessionSettings, IInlineModelSettings, IInlineModelSettingsWriter, IModelRoleSettings, IModelRoleSettingsWriter,
    IApprovalModeWriter, IUiShortcutSettings, IEditorShortcutSettings, ILocalEmbeddingSettings, IIsolatedExecutionSettings,
    IInteractiveTerminalSettings, IComputerUseSettings, IDictationSettings, IKnowledgeSettings, IEditorContextSettings
{
    private readonly object _gate = new();
    private readonly string _path;
    private readonly string _mutexName;
    private readonly WorkspaceRpc? _rpc;
    private JObject _source;
    private volatile Options _options;

    public VsCodePompSettings(string dataDirectory, JObject settings, WorkspaceRpc? rpc = null)
    {
        _path = Path.Combine(dataDirectory, "vscode-settings.json");
        _mutexName = @"Global\Pomp.VSCode.Settings." + ContentHash.Compute(Path.GetFullPath(_path).ToUpperInvariant());
        _rpc = rpc;
        _source = settings;
        _options = Apply(settings);
        PompLanguage.Choice = _options.Language;
    }

    private sealed class Options
    {
        public string? OmpExecutablePath { get; set; }
        public string? ExtraArguments { get; set; }
        public OmpApprovalMode ApprovalMode { get; set; } = OmpApprovalMode.AlwaysAsk;
        public string? DefaultAgent { get; set; }
        public string? Model { get; set; }
        public string? ThinkingLevel { get; set; }
        public bool ExtendedContext { get; set; }
        public string? InlineModel { get; set; }
        public int InlineCompletionTimeoutSeconds { get; set; } = InlineCompletionLimits.DefaultSeconds;
        public Dictionary<string, string> ModelRoles { get; set; } = new();
        public bool LoadOmpExtensions { get; set; } = true;
        public bool LoadDiscoveredOmpExtensions { get; set; }
        public bool BlockOmpNetworkTools { get; set; }
        public bool VerifyAfterEdits { get; set; } = true;
        public bool IncludeEditorContextByDefault { get; set; } = true;
        public bool ComposerPredictions { get; set; }
        public bool WordCompletion { get; set; } = true;
        public bool ShowTurnBenchmarks { get; set; } = true;
        [JsonIgnore]
        public PompUiLanguage Language { get; set; }
        public bool AutoExpandThinking { get; set; }
        public int BackgroundSessionIdleSeconds { get; set; } = BackgroundSessionPolicy.DefaultIdleTimeoutSeconds;
        public int MaxBackgroundSessions { get; set; } = BackgroundSessionPolicy.DefaultMaxConcurrent;
        public bool ShowRemainingQuota { get; set; }
        public bool EnableExperimentalIsolation { get; set; }
        public bool EnableInteractiveTerminal { get; set; }
        public string ComputerUseMode { get; set; } = "perConversation";
        public bool EnableBrowserControl { get; set; }
        public bool ConfirmComputerReads { get; set; }
        public bool ComputerMultipleConversations { get; set; }
        public bool KnowledgeLineColors { get; set; } = true;
        public UiShortcutsPayload Shortcuts { get; set; } = new();
        [JsonIgnore]
        public EditorShortcutsPayload EditorShortcuts { get; set; } = new();
        [JsonIgnore]
        public PompModePolicy ModePolicy { get; set; } = PompModePolicy.Default;
        [JsonIgnore]
        public bool DefaultStrictWorkScope { get; set; }
        [JsonIgnore]
        public EditorContextLimits EditorContextLimits { get; set; } = EditorContextLimits.Default;
        [JsonProperty(ObjectCreationHandling = ObjectCreationHandling.Replace)]
        public DictationOptions Dictation { get; set; } = DictationOptions.Default;
        [JsonProperty(ObjectCreationHandling = ObjectCreationHandling.Replace)]
        public LocalEmbeddingConfiguration EmbeddingConfiguration { get; set; } = new(false, "", "");
        public string DiskEditPolicy { get; set; } = "guarded";
        public bool RestartRequired(Options next) => OmpExecutablePath != next.OmpExecutablePath || ExtraArguments != next.ExtraArguments || Model != next.Model || ThinkingLevel != next.ThinkingLevel ||
            LoadOmpExtensions != next.LoadOmpExtensions || LoadDiscoveredOmpExtensions != next.LoadDiscoveredOmpExtensions ||
            BlockOmpNetworkTools != next.BlockOmpNetworkTools || VerifyAfterEdits != next.VerifyAfterEdits ||
            ComputerUseMode != next.ComputerUseMode || EnableBrowserControl != next.EnableBrowserControl || ConfirmComputerReads != next.ConfirmComputerReads ||
            DiskEditPolicy != next.DiskEditPolicy;
    }

    private static Options Parse(JObject source)
    {
        var options = PompJson.ToObject<Options>(source)!;
        options.OmpExecutablePath = NullIfBlank(options.OmpExecutablePath);
        options.ExtraArguments = NullIfBlank(options.ExtraArguments);
        options.Language = PompLanguage.All.FirstOrDefault(info => info.Code == source.Value<string>("language"))?.Choice ?? PompUiLanguage.Auto;
        options.ModePolicy = ParseModePolicy(source["modePolicy"] as JObject);
        options.DefaultStrictWorkScope = source["defaultStrictWorkScope"] is JValue { Value: true };
        if (source["editorContextLimits"] is JObject limits)
        {
            // Missing constructor arguments would otherwise become zero, not the shared defaults.
            var defaults = EditorContextLimits.Default;
            options.EditorContextLimits = new EditorContextLimits(
                limits.Value<int?>("windowLines") ?? defaults.WindowLines,
                limits.Value<int?>("largeFileWindowLines") ?? defaults.LargeFileWindowLines,
                limits.Value<int?>("largeFileThreshold") ?? defaults.LargeFileThreshold,
                limits.Value<int?>("selectedChars") ?? defaults.SelectedChars,
                limits.Value<int?>("lineChars") ?? defaults.LineChars,
                limits.Value<int?>("windowChars") ?? defaults.WindowChars,
                limits.Value<int?>("errors") ?? defaults.Errors,
                limits.Value<int?>("timeoutSeconds") ?? (int)defaults.Timeout.TotalSeconds);
        }
        var keys = options.Shortcuts;
        options.Shortcuts = UiShortcutChords.NormalizePayload(keys.Send, keys.SendTargetPicker, keys.PermissionMode, keys.Allow,
            keys.Deny, keys.ToggleFocus, keys.PreviousTarget, keys.NextTarget, keys.ContextBasket, keys.EditorContext,
            keys.LiveFollow, keys.LiveBookmarks, keys.PreviousChatTab, keys.NextChatTab);
        if (source["shortcuts"] is JObject shortcuts)
        {
            var editor = PompJson.ToObject<EditorShortcutsPayload>(shortcuts)!;
            options.EditorShortcuts = UiShortcutChords.NormalizeEditorPayload(editor.OpenPomp, editor.NewConversation, editor.ExplainCode, editor.ReviewCode,
                editor.FixCode, editor.WriteTests, editor.AddFileToContext, editor.InlineEdit, editor.ToggleFocus, editor.KnowledgeTag, editor.LiveFollow,
                editor.LiveBookmarks, editor.RequestFiles);
        }
        if (!Enum.IsDefined(options.ApprovalMode) || options.ComputerUseMode is not ("off" or "perConversation") || options.DiskEditPolicy is not ("deny" or "guarded"))
            throw JsonRpcException.Invalid("Unsupported approval, disk edit or computer use mode.");
        return options;
    }

    private static string? NullIfBlank(string? text) => string.IsNullOrWhiteSpace(text) ? null : text.Trim();

    private static PompModePolicy ParseModePolicy(JObject? mode)
    {
        var defaults = PompModePolicy.Default;
        if (mode == null) return defaults;
        bool Flag(string key, bool fallback) => mode[key] is JValue { Value: bool value } ? value : fallback;
        int Limit(string key, int fallback, int minimum, int maximum) =>
            mode[key] is JValue { Value: long value } && value >= minimum && value <= maximum ? (int)value : fallback;
        return new PompModePolicy(
            defaultPersistent: Flag("defaultPersistent", defaults.DefaultPersistent),
            maxMinutes: Limit("maxMinutes", defaults.MaxMinutes, 1, PompModePolicy.MaxDurationMinutes),
            tokenLimit: Limit("tokenLimit", defaults.TokenLimit, 0, int.MaxValue),
            confirm: Flag("confirm", defaults.Confirm),
            inherit: Flag("inherit", defaults.Inherit),
            maxUltraWorkers: Limit("maxUltraWorkers", defaults.MaxUltraWorkers, PompModePolicy.MinMaxUltraWorkers, PompModePolicy.MaxUltraWorkersLimit));
    }

    public bool Update(JObject source)
    {
        bool restart;
        lock (_gate)
        {
            var next = Apply(source);
            restart = _options.RestartRequired(next);
            _source = source;
            _options = next;
        }
        PompLanguage.Choice = _options.Language;
        Changed?.Invoke(this, EventArgs.Empty);
        return restart;
    }

    private JObject ReadLocal()
    {
        try
        {
            using var file = new FileStream(_path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete);
            using var reader = new StreamReader(file);
            return PompJson.ParseObject(reader.ReadToEnd());
        }
        catch (FileNotFoundException) { return new(); }
        catch (DirectoryNotFoundException) { return new(); }
    }

    // Workspace locks are per root, but all windows share this user file. Serialize the entire
    // read/modify/replace operation, including invalidation of overrides on a configuration change.
    // Models that earlier versions kept here apply until the user chooses another one.
    private Options Apply(JObject source, Action<JObject>? edit = null, CancellationToken token = default)
    {
        var options = Parse(source);
        using var mutex = new Mutex(false, _mutexName);
        try
        {
            if (!mutex.WaitOne(TimeSpan.FromSeconds(2))) throw new IOException("Another window is saving POMP settings.");
        }
        catch (AbandonedMutexException) { /* Acquired after another writer exited. The file is replaced atomically. */ }
        try
        {
            token.ThrowIfCancellationRequested();
            var local = ReadLocal();
            edit?.Invoke(local);
            // The VS Code user setting is authoritative, even if a legacy local mode matched its old baseline.
            var changed = local.Remove("approvalMode");
            var baseline = local["source"] as JObject;
            if (baseline != null) changed |= baseline.Remove("approvalMode");
            if (local["inlineModel"] is JValue { Value: string model })
            {
                if ((string?)baseline?["inlineModel"] == options.InlineModel) options.InlineModel = model;
                else if (edit == null) changed |= local.Remove("inlineModel");
            }
            if (local["modelRoles"] is JObject roles)
            {
                var roleBaseline = baseline?["modelRoles"] as JObject;
                foreach (var role in ModelRoleSettings.SupportedRoles)
                {
                    if (roles[role] is not JValue { Value: string value }) continue;
                    options.ModelRoles.TryGetValue(role, out var configured);
                    if ((string?)roleBaseline?[role] == configured) options.ModelRoles[role] = value;
                    else if (edit == null) changed |= roles.Remove(role);
                }
            }
            if (changed || edit != null) Save(local);
            return options;
        }
        finally { mutex.ReleaseMutex(); }
    }

    private void Save(JObject next)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(_path)!);
        var temp = _path + "." + Guid.NewGuid().ToString("N");
        try
        {
            File.WriteAllText(temp, PompJson.Serialize(next));
            File.Move(temp, _path, overwrite: true);
        }
        finally { File.Delete(temp); }
    }

    private Task Write(Action<JObject> edit, CancellationToken token = default)
    {
        lock (_gate)
        {
            token.ThrowIfCancellationRequested();
            _options = Apply(_source, edit, token);
        }
        Changed?.Invoke(this, EventArgs.Empty);
        return Task.CompletedTask;
    }

    public string? OmpExecutablePath => _options.OmpExecutablePath;
    public string? ExtraArguments => _options.ExtraArguments;
    public bool LoadOmpExtensions => _options.LoadOmpExtensions;
    public OmpApprovalMode ApprovalMode => _options.ApprovalMode;
    public string? Model => _options.Model;
    public string? DefaultAgent => _options.DefaultAgent;
    public string? ThinkingLevel => _options.ThinkingLevel;
    public bool ExtendedContext => _options.ExtendedContext;
    public bool LoadDiscoveredOmpExtensions => _options.LoadDiscoveredOmpExtensions;
    public bool BlockOmpNetworkTools => _options.BlockOmpNetworkTools;
    public bool VerifyAfterEdits => _options.VerifyAfterEdits;
    public bool IncludeEditorContextByDefault => _options.IncludeEditorContextByDefault;
    public bool ComposerPredictions => _options.ComposerPredictions;
    public bool WordCompletion => _options.WordCompletion;
    public bool ShowTurnBenchmarks => _options.ShowTurnBenchmarks;
    public bool AutoExpandThinking => _options.AutoExpandThinking;
    public bool ShowRemainingQuota => _options.ShowRemainingQuota;
    // PermissionGate checks this on every decision. Never cache a grant across another window's revocation.
    private static string[] Grants(JObject local) => local["alwaysAllowedPolicyKeys"]?.ToObject<string[]>() ?? [];
    public IReadOnlyCollection<string> AlwaysAllowedPolicyKeys => Grants(ReadLocal());
    public void AddAlwaysAllowed(string key) => Write(local =>
        local["alwaysAllowedPolicyKeys"] = new JArray(Grants(local).Append(key).Distinct(StringComparer.OrdinalIgnoreCase)));
    public void RemoveAlwaysAllowed(string key) => Write(local =>
        local["alwaysAllowedPolicyKeys"] = new JArray(Grants(local).Where(k => !StringComparer.OrdinalIgnoreCase.Equals(k, key))));
    public Task RevokeAsync(IReadOnlySet<string> keys, CancellationToken token) => Write(local =>
    {
        var revoked = new HashSet<string>(keys, StringComparer.OrdinalIgnoreCase);
        local["alwaysAllowedPolicyKeys"] = new JArray(Grants(local).Where(k => !revoked.Contains(k)));
    }, token);
    public async Task SetApprovalModeAsync(OmpApprovalMode mode, CancellationToken token)
    {
        if (_rpc == null) throw new InvalidOperationException("VS Code user settings are unavailable.");
        await _rpc.CallAsync<JObject>("settings.setApprovalMode", new { mode }, token);
        if (ApprovalMode != mode) throw new InvalidOperationException("VS Code did not apply the requested approval mode.");
    }
    public string? InlineModel => _options.InlineModel;
    public int InlineCompletionTimeoutSeconds => Math.Clamp(_options.InlineCompletionTimeoutSeconds, InlineCompletionLimits.MinSeconds, InlineCompletionLimits.MaxSeconds);
    public Task SetInlineModelAsync(string value, CancellationToken token) =>
        SaveModelAsync("inlineModel", value.Trim(), local => local.Remove("inlineModel"), token);
    /// <summary>The user setting is the only copy, so that the Settings page and the Accounts tab show the same model.</summary>
    private async Task SaveModelAsync(string key, string value, Action<JObject> forget, CancellationToken token)
    {
        if (_rpc == null) throw new InvalidOperationException("VS Code user settings are unavailable.");
        await _rpc.CallAsync<JObject>("settings.setModel", new { key, value }, token);
        await Write(forget, token);
    }
    public IReadOnlyDictionary<string, string> ModelRoles => _options.ModelRoles;
    public Task SetModelRoleAsync(string role, string value, CancellationToken token)
    {
        if (!ModelRoleSettings.IsSupported(role)) throw new ArgumentException("Unknown model role.", nameof(role));
        return SaveModelAsync("modelRoles." + role, ModelRoleSettings.NormalizeValue(value), local => (local["modelRoles"] as JObject)?.Remove(role), token);
    }
    public PompModePolicy ModePolicy => _options.ModePolicy;
    public bool DefaultStrictWorkScope => _options.DefaultStrictWorkScope;
    public BackgroundSessionPolicy BackgroundSessions => new(_options.BackgroundSessionIdleSeconds, _options.MaxBackgroundSessions);
    public UiShortcutsPayload Shortcuts => _options.Shortcuts;
    public EditorShortcutsPayload EditorShortcuts => _options.EditorShortcuts;
    public EditorContextLimits EditorContextLimits => _options.EditorContextLimits;
    public LocalEmbeddingConfiguration EmbeddingConfiguration => _options.EmbeddingConfiguration;
    public bool EnableExperimentalIsolation => _options.EnableExperimentalIsolation;
    public bool EnableInteractiveTerminal => _options.EnableInteractiveTerminal;
    public ComputerUseOptions ComputerUse => new(_options.ComputerUseMode == "perConversation" ? ComputerUsePolicy.PerConversation : ComputerUsePolicy.Off,
        _options.EnableBrowserControl, _options.ConfirmComputerReads, _options.ComputerMultipleConversations);
    public DictationOptions Dictation => _options.Dictation;
    public bool KnowledgeLineColors => _options.KnowledgeLineColors;
    public string DiskEditPolicy => _options.DiskEditPolicy;
    public event EventHandler? Changed;
}
