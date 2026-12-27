using System;
using System.Collections.Generic;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Pomp.Adapters;
using Pomp.Diagnostics;
using Pomp.Internal;

namespace Pomp.Hosting
{
    /// <summary>
    /// Maintains <c>&lt;POMP_STATE_DIR&gt;\vs-state.json</c> (version 1): solution, active document and the open documents with their
    /// dirty flag. The disk guard rejects missing or stale state. Publish a heartbeat even when nothing changes,
    /// and invalidate the snapshot rather than refreshing old data after a failed editor query.
    /// </summary>
    internal sealed class VsStateWriter : IDisposable
    {
        public const string FileName = "vs-state.json";

        private readonly IVsAdapterFactory _adapters;
        private readonly IPompLogger _logger;
        private readonly TimeSpan _adapterTimeout;
        private readonly object _lock = new object();
        private readonly SemaphoreSlim _writeGate = new SemaphoreSlim(1, 1);
        private string? _directory;
        private string? _lastContent;
        private DateTime _lastWriteUtc;
        private static readonly TimeSpan Heartbeat = TimeSpan.FromSeconds(2);
        private readonly IPompEditorStateSource? _editor;
        private long _editorRevision;
        private Timer? _timer;
        private TimeSpan _interval;
        private bool _running;
        private bool _disposed;

        public VsStateWriter(IVsAdapterFactory adapters, IPompLogger logger, TimeSpan? adapterTimeout = null)
        {
            _adapters = adapters;
            _logger = logger;
            _adapterTimeout = adapterTimeout ?? TimeSpan.FromSeconds(2);
            _editor = adapters as IPompEditorStateSource;
            if (_editor != null) _editor.EditorStateChanged += OnEditorStateChangedAsync;
        }

        /// <summary>The directory that holds the state file, or null before <see cref="SetDirectory"/>.</summary>
        public string? Directory
        {
            get
            {
                lock (_lock)
                {
                    return _directory;
                }
            }
        }

        public string? FilePath
        {
            get
            {
                var directory = Directory;
                return directory == null ? null : Path.Combine(directory, FileName);
            }
        }

        /// <summary>Sets (and creates) the state directory. The next write is forced.</summary>
        public void SetDirectory(string directory)
        {
            System.IO.Directory.CreateDirectory(directory);
            lock (_lock)
            {
                _directory = directory;
                _lastContent = null;
            }
        }

        private Task OnEditorStateChangedAsync(CancellationToken token)
        {
            long revision;
            lock (_lock)
            {
                if (!_running || _disposed) return Task.CompletedTask;
                revision = ++_editorRevision;
            }
            return WriteAsync(true, token, revision);
        }

        /// <summary>Returns the published preimage (excluding the heartbeat), or null if the live query failed or was superseded.</summary>
        public async Task<string?> WriteAsync(bool force, CancellationToken cancellationToken, long? eventRevision = null)
        {
            await _writeGate.WaitAsync(cancellationToken).ConfigureAwait(false);
            try
            {
                string directory;
                long revision;
                lock (_lock)
                {
                    // During rapid typing only the newest queued event needs to query the editor.
                    if (_disposed || _directory == null || eventRevision.HasValue && (!_running || eventRevision != _editorRevision)) return null;
                    directory = _directory;
                    revision = _editorRevision;
                }
                var now = DateTime.UtcNow;
                // Polled every couple of seconds: only the cheap location query (no project enumeration on the UI thread).
                var solution = AdapterGuard.TryRunAsync(_adapters.Solution.GetSolutionLocationAsync, _adapterTimeout, _logger, "vs-state: solution", cancellationToken);
                var active = AdapterGuard.TryRunAsync(_adapters.Editor.GetActiveDocumentAsync, _adapterTimeout, _logger, "vs-state: active document", cancellationToken);
                var open = AdapterGuard.TryRunAsync(_adapters.Editor.GetOpenDocumentsAsync, _adapterTimeout, _logger, "vs-state: open documents", cancellationToken);
                var solutionResult = await solution.ConfigureAwait(false);
                var activeResult = await active.ConfigureAwait(false);
                var openResult = await open.ConfigureAwait(false);

                if (!solutionResult.Succeeded || !activeResult.Succeeded || !openResult.Succeeded || openResult.Value == null ||
                    _editor != null && string.IsNullOrEmpty(solutionResult.Value?.RootDirectory))
                {
                    lock (_lock)
                    {
                        if (!_disposed && _directory == directory)
                        {
                            _lastContent = null;
                            File.Delete(Path.Combine(directory, FileName));
                        }
                    }
                    return null;
                }

                var state = BuildState(solutionResult.Value, activeResult.Value, openResult.Value);
                if (_editor != null)
                {
                    state["rootGeneration"] = _editor.RootGeneration;
                    // Closing and reopening a document can reset its version to the original value.
                    state["editorRevision"] = revision;
                }
                var content = state.ToString(Formatting.None);
                lock (_lock)
                {
                    if (!force && now - _lastWriteUtc < Heartbeat && string.Equals(content, _lastContent, StringComparison.Ordinal))
                        return content;
                }

                state["updatedAt"] = now.ToString("o");
                var text = state.ToString(Formatting.None);
                lock (_lock)
                {
                    // Deleted or replaced while the adapters were queried: this state belongs to no directory now. Written under
                    // the lock, so DeleteDirectory cannot remove the directory between this check and a write that would recreate it.
                    if (_disposed || revision != _editorRevision || !string.Equals(_directory, directory, StringComparison.Ordinal))
                        return null;

                    AtomicFile.WriteAllText(Path.Combine(directory, FileName), text);
                    _lastContent = content;
                    _lastWriteUtc = now;
                    return content;
                }
            }
            finally
            {
                _writeGate.Release();
            }
        }

        /// <summary>Builds the JSON document (without <c>updatedAt</c>).</summary>
        internal static JObject BuildState(SolutionInfo? solution, ActiveDocumentInfo? active, IEnumerable<OpenDocumentInfo> open)
        {
            var documents = new JArray();
            foreach (var document in open)
            {
                var row = new JObject { ["path"] = document.Path, ["isDirty"] = document.IsDirty };
                if (document.DocumentVersion is int version) row["documentVersion"] = version;
                documents.Add(row);
            }

            return new JObject
            {
                ["version"] = 1,
                ["solutionPath"] = NullIfEmpty(solution?.SolutionPath),
                ["solutionRoot"] = NullIfEmpty(solution?.RootDirectory),
                ["activeDocument"] = NullIfEmpty(active?.Path),
                ["openDocuments"] = documents,
            };
        }

        /// <summary>Starts refreshing the file in the background (first refresh immediately, then every <paramref name="interval"/>).</summary>
        public void Start(TimeSpan interval)
        {
            lock (_lock)
            {
                if (_disposed)
                {
                    return;
                }

                _interval = interval;
                _running = true;
                if (_timer == null)
                {
                    _timer = new Timer(OnTimer, null, TimeSpan.Zero, Timeout.InfiniteTimeSpan);
                }
                else
                {
                    _timer.Change(TimeSpan.Zero, Timeout.InfiniteTimeSpan);
                }
            }
        }

        public void Stop()
        {
            lock (_lock)
            {
                _running = false;
                _timer?.Change(Timeout.InfiniteTimeSpan, Timeout.InfiniteTimeSpan);
            }
        }

        /// <summary>Stops refreshing and deletes the state directory.</summary>
        public void DeleteDirectory()
        {
            Stop();
            string? directory;
            lock (_lock)
            {
                directory = _directory;
                _directory = null;
                _lastContent = null;
            }

            if (directory == null)
            {
                return;
            }

            try
            {
                if (System.IO.Directory.Exists(directory))
                {
                    System.IO.Directory.Delete(directory, true);
                }
            }
            catch (Exception ex)
            {
                _logger.Debug("Could not delete the state directory '" + directory + "': " + ex.Message);
            }
        }

        public void Dispose()
        {
            if (_editor != null) _editor.EditorStateChanged -= OnEditorStateChangedAsync;
            Timer? timer;
            lock (_lock)
            {
                _disposed = true;
                _running = false;
                timer = _timer;
                _timer = null;
            }

            timer?.Dispose();
        }

        private void OnTimer(object? state)
        {
            TickAsync().Forget(_logger, "vs-state refresh");
        }

        private async Task TickAsync()
        {
            try
            {
                await WriteAsync(false, CancellationToken.None).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                _logger.Debug("vs-state refresh failed: " + ex.Message);
            }
            finally
            {
                lock (_lock)
                {
                    if (_running && !_disposed)
                    {
                        _timer?.Change(_interval, Timeout.InfiniteTimeSpan);
                    }
                }
            }
        }

        private static JToken NullIfEmpty(string? text) => string.IsNullOrEmpty(text) ? JValue.CreateNull() : new JValue(text);
    }
}
