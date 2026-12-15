using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace GtaviMap.Tray
{
    public class LocalSaveSettings
    {
        public bool AutoSaveEnabled { get; set; } = true;
        public string? WatchedSavePath { get; set; }
        public bool AutoWatchSaveEnabled { get; set; } = true;
    }

    public class SaveRequestPayload
    {
        public bool ForceBackup { get; set; }
        public JsonElement Data { get; set; }
    }

    public class AutoSaveTogglePayload
    {
        public bool Enabled { get; set; }
    }

    public static class LocalSaveManager
    {
        private static readonly object _lock = new object();
        private static DateTime _lastBackupTime = DateTime.MinValue;
        private static string _lastBackupContentHash = string.Empty;

        public static string SaveDirectory { get; } = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
            "gtavi-map"
        );

        public static string BackupDirectory { get; } = Path.Combine(SaveDirectory, "backup");
        public static string SaveFilePath { get; } = Path.Combine(SaveDirectory, "gtavi-map-tracking.json");
        public static string SettingsFilePath { get; } = Path.Combine(SaveDirectory, "settings.json");

        public static bool AutoSaveEnabled { get; private set; } = true;
        public static string? WatchedSavePath { get; private set; }
        public static bool AutoWatchSaveEnabled { get; private set; } = true;
        public static string? LastSavedAt { get; private set; }
        public static string? LastBackupFile { get; private set; }

        public static event Action<bool>? AutoSaveChanged;

        public static void Initialize()
        {
            lock (_lock)
            {
                Directory.CreateDirectory(SaveDirectory);
                Directory.CreateDirectory(BackupDirectory);

                if (File.Exists(SettingsFilePath))
                {
                    try
                    {
                        var rawSettings = File.ReadAllText(SettingsFilePath, Encoding.UTF8);
                        var parsed = JsonSerializer.Deserialize<LocalSaveSettings>(
                            rawSettings,
                            new JsonSerializerOptions { PropertyNameCaseInsensitive = true }
                        );
                        if (parsed != null)
                        {
                            AutoSaveEnabled = parsed.AutoSaveEnabled;
                            WatchedSavePath = string.IsNullOrWhiteSpace(parsed.WatchedSavePath) ? null : parsed.WatchedSavePath;
                            AutoWatchSaveEnabled = parsed.AutoWatchSaveEnabled;
                        }
                    }
                    catch
                    {
                        AutoSaveEnabled = true;
                    }
                }
                else
                {
                    SaveSettingsInternal();
                }

                var existingBackups = GetBackupFiles();
                if (existingBackups.Length > 0)
                {
                    var latest = existingBackups[0];
                    LastBackupFile = latest.Name;
                    try
                    {
                        _lastBackupContentHash = ComputeSimpleHash(File.ReadAllText(latest.FullName, Encoding.UTF8));
                    }
                    catch
                    {
                        _lastBackupContentHash = string.Empty;
                    }
                }

                if (File.Exists(SaveFilePath))
                {
                    LastSavedAt = File.GetLastWriteTime(SaveFilePath).ToString("o");
                    try
                    {
                        var existingJson = File.ReadAllText(SaveFilePath, Encoding.UTF8);
                        CreateBackupIfNeeded(existingJson, forceBackup: false);
                    }
                    catch
                    {
                        // Ignore startup backup read errors
                    }
                }
            }
        }

        public static void SetAutoSaveEnabled(bool enabled)
        {
            lock (_lock)
            {
                AutoSaveEnabled = enabled;
                SaveSettingsInternal();
            }
            AutoSaveChanged?.Invoke(enabled);
        }

        public static void SetWatchedSavePath(string? path)
        {
            lock (_lock)
            {
                WatchedSavePath = string.IsNullOrWhiteSpace(path) ? null : path;
                SaveSettingsInternal();
            }
        }

        public static void SetAutoWatchSaveEnabled(bool enabled)
        {
            lock (_lock)
            {
                AutoWatchSaveEnabled = enabled;
                SaveSettingsInternal();
            }
        }

        private static void SaveSettingsInternal()
        {
            try
            {
                Directory.CreateDirectory(SaveDirectory);
                var json = JsonSerializer.Serialize(
                    new LocalSaveSettings
                    {
                        AutoSaveEnabled = AutoSaveEnabled,
                        WatchedSavePath = WatchedSavePath,
                        AutoWatchSaveEnabled = AutoWatchSaveEnabled
                    },
                    new JsonSerializerOptions { WriteIndented = true }
                );
                File.WriteAllText(SettingsFilePath, json, Encoding.UTF8);
            }
            catch
            {
                // Ignore settings write errors
            }
        }

        public static (bool hasSavedFile, JsonElement? data) LoadSavedData()
        {
            lock (_lock)
            {
                if (!File.Exists(SaveFilePath))
                {
                    return (false, null);
                }

                try
                {
                    var raw = File.ReadAllText(SaveFilePath, Encoding.UTF8);
                    using var doc = JsonDocument.Parse(raw);
                    return (true, doc.RootElement.Clone());
                }
                catch
                {
                    return (false, null);
                }
            }
        }

        public static void SaveData(JsonElement dataElement, bool forceBackup = false)
        {
            lock (_lock)
            {
                Directory.CreateDirectory(SaveDirectory);
                Directory.CreateDirectory(BackupDirectory);

                var formattedJson = JsonSerializer.Serialize(
                    dataElement,
                    new JsonSerializerOptions { WriteIndented = true }
                );

                File.WriteAllText(SaveFilePath, formattedJson, Encoding.UTF8);
                LastSavedAt = DateTime.Now.ToString("o");

                CreateBackupIfNeeded(formattedJson, forceBackup);
            }
        }

        public static bool CreateBackupFromCurrentSave()
        {
            lock (_lock)
            {
                if (!File.Exists(SaveFilePath))
                {
                    return false;
                }
                var raw = File.ReadAllText(SaveFilePath, Encoding.UTF8);
                CreateBackupIfNeeded(raw, forceBackup: true);
                return true;
            }
        }

        private static void CreateBackupIfNeeded(string formattedJson, bool forceBackup)
        {
            var contentHash = ComputeSimpleHash(formattedJson);
            var now = DateTime.Now;

            bool contentChanged = !string.Equals(contentHash, _lastBackupContentHash, StringComparison.Ordinal);
            bool cooldownElapsed = (now - _lastBackupTime).TotalSeconds >= 5;

            if (!forceBackup && (!contentChanged || !cooldownElapsed))
            {
                return;
            }

            Directory.CreateDirectory(BackupDirectory);
            var timestamp = now.ToString("yyyy-MM-dd_HH-mm-ss");
            var fileName = $"gtavi-map-tracking_{timestamp}.json";
            var fullPath = Path.Combine(BackupDirectory, fileName);

            if (File.Exists(fullPath))
            {
                timestamp = now.ToString("yyyy-MM-dd_HH-mm-ss-fff");
                fileName = $"gtavi-map-tracking_{timestamp}.json";
                fullPath = Path.Combine(BackupDirectory, fileName);
            }

            File.WriteAllText(fullPath, formattedJson, Encoding.UTF8);
            _lastBackupTime = now;
            _lastBackupContentHash = contentHash;
            LastBackupFile = fileName;
        }

        public static FileInfo[] GetBackupFiles()
        {
            try
            {
                if (!Directory.Exists(BackupDirectory))
                {
                    return Array.Empty<FileInfo>();
                }
                var dir = new DirectoryInfo(BackupDirectory);
                return dir.GetFiles("gtavi-map-tracking_*.json")
                    .OrderByDescending(f => f.LastWriteTimeUtc)
                    .ToArray();
            }
            catch
            {
                return Array.Empty<FileInfo>();
            }
        }

        private static string ComputeSimpleHash(string input)
        {
            using var sha = System.Security.Cryptography.SHA256.Create();
            var bytes = sha.ComputeHash(Encoding.UTF8.GetBytes(input));
            return Convert.ToHexString(bytes);
        }
    }

    public static class PlayerTelemetryHub
    {
        private static readonly ConcurrentDictionary<Guid, WebSocket> _clients = new();
        private static string? _latestJson;
        private static DateTime _lastUpdatedUtc = DateTime.MinValue;
        private static readonly object _stateLock = new();

        public static (string? json, DateTime lastUpdatedUtc) GetLatest()
        {
            lock (_stateLock)
            {
                return (_latestJson, _lastUpdatedUtc);
            }
        }

        public static async Task PublishAsync(string json)
        {
            lock (_stateLock)
            {
                _latestJson = json;
                _lastUpdatedUtc = DateTime.UtcNow;
            }

            var bytes = Encoding.UTF8.GetBytes(json);
            var segment = new ArraySegment<byte>(bytes);

            foreach (var kvp in _clients)
            {
                var ws = kvp.Value;
                if (ws.State != WebSocketState.Open)
                {
                    _clients.TryRemove(kvp.Key, out _);
                    continue;
                }

                try
                {
                    await ws.SendAsync(segment, WebSocketMessageType.Text, true, CancellationToken.None);
                }
                catch
                {
                    _clients.TryRemove(kvp.Key, out _);
                }
            }
        }

        public static async Task HandleWebSocketAsync(HttpContext ctx)
        {
            if (!ctx.WebSockets.IsWebSocketRequest)
            {
                ctx.Response.StatusCode = StatusCodes.Status400BadRequest;
                return;
            }

            using var ws = await ctx.WebSockets.AcceptWebSocketAsync();
            var id = Guid.NewGuid();
            _clients[id] = ws;

            try
            {
                var (latest, updated) = GetLatest();
                if (!string.IsNullOrEmpty(latest) && (DateTime.UtcNow - updated).TotalSeconds < 5)
                {
                    var bytes = Encoding.UTF8.GetBytes(latest);
                    await ws.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text, true, ctx.RequestAborted);
                }

                var buffer = new byte[256];
                while (ws.State == WebSocketState.Open && !ctx.RequestAborted.IsCancellationRequested)
                {
                    var result = await ws.ReceiveAsync(new ArraySegment<byte>(buffer), ctx.RequestAborted);
                    if (result.MessageType == WebSocketMessageType.Close)
                    {
                        break;
                    }
                }
            }
            catch
            {
                // Client disconnected
            }
            finally
            {
                _clients.TryRemove(id, out _);
                if (ws.State == WebSocketState.Open || ws.State == WebSocketState.CloseReceived)
                {
                    try
                    {
                        await ws.CloseAsync(WebSocketCloseStatus.NormalClosure, "Closing", CancellationToken.None);
                    }
                    catch { }
                }
            }
        }
    }

    public static class SaveWatchHub
    {
        private static readonly ConcurrentDictionary<Guid, WebSocket> _clients = new();

        public static async Task BroadcastAsync(string json)
        {
            var bytes = Encoding.UTF8.GetBytes(json);
            var segment = new ArraySegment<byte>(bytes);

            foreach (var kvp in _clients)
            {
                var ws = kvp.Value;
                if (ws.State != WebSocketState.Open)
                {
                    _clients.TryRemove(kvp.Key, out _);
                    continue;
                }

                try
                {
                    await ws.SendAsync(segment, WebSocketMessageType.Text, true, CancellationToken.None);
                }
                catch
                {
                    _clients.TryRemove(kvp.Key, out _);
                }
            }
        }

        public static async Task HandleWebSocketAsync(HttpContext ctx)
        {
            if (!ctx.WebSockets.IsWebSocketRequest)
            {
                ctx.Response.StatusCode = StatusCodes.Status400BadRequest;
                return;
            }

            using var ws = await ctx.WebSockets.AcceptWebSocketAsync();
            var id = Guid.NewGuid();
            _clients[id] = ws;

            try
            {
                var initialJson = SaveWatchManager.GetCurrentNotificationJson();
                if (!string.IsNullOrEmpty(initialJson))
                {
                    var bytes = Encoding.UTF8.GetBytes(initialJson);
                    await ws.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text, true, ctx.RequestAborted);
                }

                var buffer = new byte[256];
                while (ws.State == WebSocketState.Open && !ctx.RequestAborted.IsCancellationRequested)
                {
                    var result = await ws.ReceiveAsync(new ArraySegment<byte>(buffer), ctx.RequestAborted);
                    if (result.MessageType == WebSocketMessageType.Close)
                    {
                        break;
                    }
                }
            }
            catch
            {
                // Client disconnected
            }
            finally
            {
                _clients.TryRemove(id, out _);
                if (ws.State == WebSocketState.Open || ws.State == WebSocketState.CloseReceived)
                {
                    try
                    {
                        await ws.CloseAsync(WebSocketCloseStatus.NormalClosure, "Closing", CancellationToken.None);
                    }
                    catch { }
                }
            }
        }
    }

    public static class SaveWatchManager
    {
        private static readonly object _lock = new();
        private static FileSystemWatcher? _watcher;
        private static System.Threading.Timer? _debounceTimer;
        private static System.Threading.Timer? _pollTimer;

        private static string? _watchRootDir;
        private static string? _targetFileName;
        private static bool _isVersionedSlot;
        private static string? _activeFilePath;
        private static string? _displayName;
        private static byte[]? _latestBytes;
        private static string? _latestHash;
        private static string? _latestUpdatedAtUtc;
        private static DateTime _lastSeenWriteUtc = DateTime.MinValue;
        private static long _lastSeenLength = -1;

        public static event Action<string, string>? SaveUpdated;
        public static event Action? StateChanged;

        public static void Initialize()
        {
            var savedPath = LocalSaveManager.WatchedSavePath;
            if (!string.IsNullOrWhiteSpace(savedPath))
            {
                StartWatching(savedPath, broadcastInitial: false);
            }
        }

        public static bool ValidateStorySaveFile(string path, out string? errorReason)
        {
            errorReason = null;
            try
            {
                if (!File.Exists(path))
                {
                    errorReason = "O arquivo selecionado não existe.";
                    return false;
                }

                var info = new FileInfo(path);
                if (info.Length < 384 || info.Length > 32 * 1024 * 1024)
                {
                    errorReason = "Tamanho inválido para um save do GTA VI (ASAV).";
                    return false;
                }

                using var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
                var header = new byte[384];
                int read = fs.Read(header, 0, header.Length);
                if (read < 384)
                {
                    errorReason = "Arquivo muito pequeno para conter o cabeçalho ASAV.";
                    return false;
                }

                if (header[0] != (byte)'A' || header[1] != (byte)'S' || header[2] != (byte)'A' || header[3] != (byte)'V')
                {
                    errorReason = "O arquivo selecionado não possui o cabeçalho ASAV.";
                    return false;
                }

                uint kind = BitConverter.ToUInt32(header, 8);
                uint sub = BitConverter.ToUInt32(header, 12);
                if (kind == 3 && sub == 1)
                {
                    errorReason = "Este arquivo é o perfil 'Player' (configurações), não um save da história (SARC0000 - SARC0015). Selecione o arquivo '0' dentro de uma pasta SARC0000~...";
                    return false;
                }

                if (kind != 1 || sub != 3)
                {
                    errorReason = "Este arquivo ASAV não é um save da história suportado (SARC0000 - SARC0015).";
                    return false;
                }

                return true;
            }
            catch (Exception ex)
            {
                errorReason = $"Não foi possível ler o arquivo: {ex.Message}";
                return false;
            }
        }

        public static void SetWatchedSave(string? path)
        {
            LocalSaveManager.SetWatchedSavePath(path);
            if (string.IsNullOrWhiteSpace(path))
            {
                StopWatching();
                lock (_lock)
                {
                    _activeFilePath = null;
                    _displayName = null;
                    _latestBytes = null;
                    _latestHash = null;
                    _latestUpdatedAtUtc = null;
                    _lastSeenWriteUtc = DateTime.MinValue;
                    _lastSeenLength = -1;
                }
                StateChanged?.Invoke();
                _ = BroadcastStatusJsonAsync();
                return;
            }

            StartWatching(path, broadcastInitial: true);
            StateChanged?.Invoke();
        }

        public static void SetAutoWatchEnabled(bool enabled)
        {
            LocalSaveManager.SetAutoWatchSaveEnabled(enabled);
            if (enabled && !string.IsNullOrWhiteSpace(LocalSaveManager.WatchedSavePath))
            {
                StartWatching(LocalSaveManager.WatchedSavePath!, broadcastInitial: true);
            }
            else
            {
                _ = BroadcastStatusJsonAsync();
            }
            StateChanged?.Invoke();
        }

        public static (bool enabled, string? watchedPath, string? activeFilePath, string displayName, bool hasSave, string? hash, string? updatedAt) GetStatus()
        {
            lock (_lock)
            {
                return (
                    LocalSaveManager.AutoWatchSaveEnabled,
                    LocalSaveManager.WatchedSavePath,
                    _activeFilePath,
                    _displayName ?? GetFriendlyName(LocalSaveManager.WatchedSavePath),
                    _latestBytes != null,
                    _latestHash,
                    _latestUpdatedAtUtc
                );
            }
        }

        public static (byte[]? bytes, string displayName, string? hash, string? updatedAt) GetLatestSaveBytes()
        {
            lock (_lock)
            {
                return (_latestBytes, _displayName ?? "save", _latestHash, _latestUpdatedAtUtc);
            }
        }

        public static string? GetCurrentNotificationJson()
        {
            lock (_lock)
            {
                if (!LocalSaveManager.AutoWatchSaveEnabled || _latestBytes == null || string.IsNullOrEmpty(_latestHash))
                {
                    return null;
                }
                return BuildEventJson("save-updated", true, _displayName ?? "save", _latestHash, _latestUpdatedAtUtc);
            }
        }

        private static string BuildEventJson(string type, bool enabled, string displayName, string? hash, string? updatedAt)
        {
            return JsonSerializer.Serialize(new
            {
                type,
                enabled,
                displayName,
                hash,
                updatedAt
            });
        }

        private static Task BroadcastStatusJsonAsync()
        {
            var st = GetStatus();
            var type = st.enabled && st.hasSave ? "save-updated" : "save-watch-status";
            var json = BuildEventJson(type, st.enabled, st.displayName, st.hash, st.updatedAt);
            return SaveWatchHub.BroadcastAsync(json);
        }

        private static void StartWatching(string selectedPath, bool broadcastInitial)
        {
            StopWatching();

            string? fileName = Path.GetFileName(selectedPath);
            string? parentDir = Path.GetDirectoryName(selectedPath);
            if (string.IsNullOrEmpty(fileName) || string.IsNullOrEmpty(parentDir))
            {
                return;
            }

            string parentName = Path.GetFileName(parentDir);
            bool isVersioned = IsVersionFolderName(parentName);
            string? slotDir = isVersioned ? Path.GetDirectoryName(parentDir) : null;

            lock (_lock)
            {
                _targetFileName = fileName;
                _isVersionedSlot = isVersioned && !string.IsNullOrEmpty(slotDir) && Directory.Exists(slotDir);
                _watchRootDir = _isVersionedSlot ? slotDir! : parentDir;
                _displayName = GetFriendlyName(selectedPath);
                _latestHash = null;
                _lastSeenWriteUtc = DateTime.MinValue;
                _lastSeenLength = -1;
            }

            if (!Directory.Exists(_watchRootDir))
            {
                return;
            }

            try
            {
                var watcher = new FileSystemWatcher(_watchRootDir)
                {
                    IncludeSubdirectories = _isVersionedSlot,
                    NotifyFilter = NotifyFilters.FileName | NotifyFilters.DirectoryName | NotifyFilters.LastWrite | NotifyFilters.Size | NotifyFilters.CreationTime,
                    EnableRaisingEvents = true
                };

                FileSystemEventHandler onFsEvent = (s, e) => ScheduleDebounce();
                RenamedEventHandler onRenamed = (s, e) => ScheduleDebounce();
                watcher.Changed += onFsEvent;
                watcher.Created += onFsEvent;
                watcher.Renamed += onRenamed;
                _watcher = watcher;
            }
            catch
            {
                // Fallback poll timer still handles updates
            }

            _pollTimer = new System.Threading.Timer(_ => CheckForChanges(forceRead: false), null, 3000, 3000);

            if (broadcastInitial)
            {
                CheckForChanges(forceRead: true);
            }
            else
            {
                // Load initial bytes silently without firing toast unless a client connects
                CheckForChanges(forceRead: true, silentNotify: true);
            }
        }

        private static void StopWatching()
        {
            if (_watcher != null)
            {
                _watcher.EnableRaisingEvents = false;
                _watcher.Dispose();
                _watcher = null;
            }
            _debounceTimer?.Dispose();
            _debounceTimer = null;
            _pollTimer?.Dispose();
            _pollTimer = null;
        }

        private static void ScheduleDebounce()
        {
            if (!LocalSaveManager.AutoWatchSaveEnabled) return;
            lock (_lock)
            {
                _debounceTimer?.Dispose();
                _debounceTimer = new System.Threading.Timer(_ => CheckForChanges(forceRead: false), null, 450, Timeout.Infinite);
            }
        }

        private static bool IsVersionFolderName(string name)
        {
            if (string.IsNullOrEmpty(name) || (name[0] != 'v' && name[0] != 'V') || name.Length < 2)
                return false;
            for (int i = 1; i < name.Length; i++)
            {
                if (!char.IsDigit(name[i])) return false;
            }
            return true;
        }

        private static string? ResolveActiveFilePath()
        {
            string? watchRoot;
            string? targetFile;
            bool versioned;
            string? configuredPath;

            lock (_lock)
            {
                watchRoot = _watchRootDir;
                targetFile = _targetFileName;
                versioned = _isVersionedSlot;
                configuredPath = LocalSaveManager.WatchedSavePath;
            }

            if (string.IsNullOrEmpty(watchRoot) || string.IsNullOrEmpty(targetFile))
                return null;

            if (!versioned)
            {
                return !string.IsNullOrEmpty(configuredPath) && File.Exists(configuredPath)
                    ? configuredPath
                    : null;
            }

            try
            {
                if (!Directory.Exists(watchRoot)) return null;
                var best = Directory.GetDirectories(watchRoot)
                    .Select(d => new { Dir = d, Name = Path.GetFileName(d) })
                    .Where(x => IsVersionFolderName(x.Name))
                    .Select(x => new
                    {
                        x.Dir,
                        Version = int.TryParse(x.Name.AsSpan(1), out var v) ? v : -1,
                        Candidate = Path.Combine(x.Dir, targetFile)
                    })
                    .Where(x => x.Version >= 0 && File.Exists(x.Candidate))
                    .OrderByDescending(x => x.Version)
                    .FirstOrDefault();

                if (best != null)
                {
                    return best.Candidate;
                }
            }
            catch { }

            return !string.IsNullOrEmpty(configuredPath) && File.Exists(configuredPath)
                ? configuredPath
                : null;
        }

        private static void CheckForChanges(bool forceRead, bool silentNotify = false)
        {
            if (!LocalSaveManager.AutoWatchSaveEnabled) return;

            var activePath = ResolveActiveFilePath();
            if (string.IsNullOrEmpty(activePath) || !File.Exists(activePath)) return;

            try
            {
                var info = new FileInfo(activePath);
                if (!forceRead &&
                    string.Equals(activePath, _activeFilePath, StringComparison.OrdinalIgnoreCase) &&
                    info.LastWriteTimeUtc == _lastSeenWriteUtc &&
                    info.Length == _lastSeenLength)
                {
                    return;
                }

                byte[]? bytes = ReadBytesWithRetry(activePath);
                if (bytes == null || bytes.Length < 384 || bytes.Length > 32 * 1024 * 1024)
                {
                    return;
                }

                // Quick ASAV magic check
                if (bytes[0] != (byte)'A' || bytes[1] != (byte)'S' || bytes[2] != (byte)'A' || bytes[3] != (byte)'V')
                {
                    return;
                }

                string hash;
                using (var sha = System.Security.Cryptography.SHA256.Create())
                {
                    hash = Convert.ToHexString(sha.ComputeHash(bytes));
                }

                string displayName;
                string updatedAt;
                lock (_lock)
                {
                    _lastSeenWriteUtc = info.LastWriteTimeUtc;
                    _lastSeenLength = info.Length;
                    _activeFilePath = activePath;

                    if (string.Equals(hash, _latestHash, StringComparison.Ordinal))
                    {
                        return;
                    }

                    _latestBytes = bytes;
                    _latestHash = hash;
                    _latestUpdatedAtUtc = DateTime.UtcNow.ToString("o");
                    _displayName = GetFriendlyName(activePath);
                    displayName = _displayName;
                    updatedAt = _latestUpdatedAtUtc;
                }

                // If versioned slot moved (e.g. v14 -> v15), persist the latest path
                if (!string.Equals(LocalSaveManager.WatchedSavePath, activePath, StringComparison.OrdinalIgnoreCase))
                {
                    LocalSaveManager.SetWatchedSavePath(activePath);
                }

                var json = BuildEventJson("save-updated", true, displayName, hash, updatedAt);
                _ = SaveWatchHub.BroadcastAsync(json);

                if (!silentNotify)
                {
                    SaveUpdated?.Invoke(displayName, activePath);
                }
            }
            catch
            {
                // Ignore transient file read errors
            }
        }

        private static byte[]? ReadBytesWithRetry(string path)
        {
            for (int attempt = 0; attempt < 5; attempt++)
            {
                try
                {
                    using var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
                    using var ms = new MemoryStream();
                    fs.CopyTo(ms);
                    return ms.ToArray();
                }
                catch (IOException)
                {
                    Thread.Sleep(150);
                }
            }
            return null;
        }

        public static string GetFriendlyName(string? path)
        {
            if (string.IsNullOrWhiteSpace(path)) return "Nenhum";
            try
            {
                var fileName = Path.GetFileName(path);
                var parentDir = Path.GetDirectoryName(path);
                if (!string.IsNullOrEmpty(parentDir))
                {
                    var parentName = Path.GetFileName(parentDir);
                    if (IsVersionFolderName(parentName))
                    {
                        var slotDir = Path.GetDirectoryName(parentDir);
                        if (!string.IsNullOrEmpty(slotDir))
                        {
                            var slotName = Path.GetFileName(slotDir);
                            var tildeIdx = slotName.IndexOf('~');
                            var shortSlot = tildeIdx > 0 ? slotName.Substring(0, tildeIdx) : slotName;
                            return $"{shortSlot} ({parentName})";
                        }
                    }
                }
                return fileName;
            }
            catch
            {
                return Path.GetFileName(path);
            }
        }
    }

    static class Program
    {
        [STAThread]
        static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            LocalSaveManager.Initialize();
            SaveWatchManager.Initialize();

            var builder = WebApplication.CreateBuilder(args);
            builder.Logging.SetMinimumLevel(LogLevel.Warning);

            int port = 52021;
            builder.WebHost.ConfigureKestrel(options =>
            {
                options.ListenAnyIP(port);
            });

            var app = builder.Build();
            app.UseWebSockets();

            app.MapPost("/api/player/position", async (HttpContext ctx) =>
            {
                using var reader = new StreamReader(ctx.Request.Body, Encoding.UTF8);
                var body = await reader.ReadToEndAsync();
                if (string.IsNullOrWhiteSpace(body))
                {
                    return Results.BadRequest(new { ok = false, message = "Empty telemetry payload" });
                }

                await PlayerTelemetryHub.PublishAsync(body);
                return Results.Json(new { ok = true });
            });

            app.MapGet("/api/player/position", () =>
            {
                var (json, updated) = PlayerTelemetryHub.GetLatest();
                bool active = !string.IsNullOrEmpty(json) && (DateTime.UtcNow - updated).TotalSeconds < 5;
                if (!active)
                {
                    return Results.Json(new { active = false });
                }
                return Results.Text($"{{\"active\":true,\"data\":{json}}}", "application/json");
            });

            app.Map("/api/player/stream", PlayerTelemetryHub.HandleWebSocketAsync);

            app.MapGet("/api/save-watch/status", () =>
            {
                var st = SaveWatchManager.GetStatus();
                return Results.Json(new
                {
                    enabled = st.enabled,
                    watchedPath = st.watchedPath,
                    activeFilePath = st.activeFilePath,
                    displayName = st.displayName,
                    hasSave = st.hasSave,
                    hash = st.hash,
                    updatedAt = st.updatedAt
                });
            });

            app.MapGet("/api/save-watch/latest", (HttpContext ctx) =>
            {
                var (bytes, displayName, hash, updatedAt) = SaveWatchManager.GetLatestSaveBytes();
                if (bytes == null || bytes.Length == 0)
                {
                    return Results.NotFound(new { ok = false, message = "No watched save loaded" });
                }

                ctx.Response.Headers["Cache-Control"] = "no-store";
                ctx.Response.Headers["X-Save-Name"] = displayName;
                if (!string.IsNullOrEmpty(hash)) ctx.Response.Headers["X-Save-Hash"] = hash;
                if (!string.IsNullOrEmpty(updatedAt)) ctx.Response.Headers["X-Save-Updated-At"] = updatedAt;
                return Results.Bytes(bytes, "application/octet-stream");
            });

            app.Map("/api/save-watch/stream", SaveWatchHub.HandleWebSocketAsync);

            app.MapGet("/api/local-storage/load", () =>
            {
                var (hasSaved, savedData) = LocalSaveManager.LoadSavedData();
                var backups = LocalSaveManager.GetBackupFiles();
                return Results.Json(new
                {
                    available = true,
                    autoSaveEnabled = LocalSaveManager.AutoSaveEnabled,
                    saveDirectory = LocalSaveManager.SaveDirectory,
                    saveFilePath = LocalSaveManager.SaveFilePath,
                    backupDirectory = LocalSaveManager.BackupDirectory,
                    hasSavedFile = hasSaved,
                    lastSavedAt = LocalSaveManager.LastSavedAt,
                    lastBackupFile = LocalSaveManager.LastBackupFile,
                    backupCount = backups.Length,
                    data = savedData
                });
            });

            app.MapPost("/api/local-storage/save", async (HttpContext ctx) =>
            {
                var payload = await JsonSerializer.DeserializeAsync<SaveRequestPayload>(
                    ctx.Request.Body,
                    new JsonSerializerOptions { PropertyNameCaseInsensitive = true }
                );

                if (payload == null || payload.Data.ValueKind == JsonValueKind.Undefined)
                {
                    return Results.BadRequest(new { ok = false, message = "Invalid save payload" });
                }

                LocalSaveManager.SaveData(payload.Data, payload.ForceBackup);
                var backups = LocalSaveManager.GetBackupFiles();

                return Results.Json(new
                {
                    ok = true,
                    autoSaveEnabled = LocalSaveManager.AutoSaveEnabled,
                    saveDirectory = LocalSaveManager.SaveDirectory,
                    saveFilePath = LocalSaveManager.SaveFilePath,
                    backupDirectory = LocalSaveManager.BackupDirectory,
                    lastSavedAt = LocalSaveManager.LastSavedAt,
                    lastBackupFile = LocalSaveManager.LastBackupFile,
                    backupCount = backups.Length
                });
            });

            app.MapPost("/api/local-storage/autosave", async (HttpContext ctx) =>
            {
                var payload = await JsonSerializer.DeserializeAsync<AutoSaveTogglePayload>(
                    ctx.Request.Body,
                    new JsonSerializerOptions { PropertyNameCaseInsensitive = true }
                );

                if (payload != null)
                {
                    LocalSaveManager.SetAutoSaveEnabled(payload.Enabled);
                }

                return Results.Json(new
                {
                    ok = true,
                    autoSaveEnabled = LocalSaveManager.AutoSaveEnabled
                });
            });

            app.MapPost("/api/local-storage/open-folder", () =>
            {
                try
                {
                    Directory.CreateDirectory(LocalSaveManager.SaveDirectory);
                    Process.Start(new ProcessStartInfo
                    {
                        FileName = LocalSaveManager.SaveDirectory,
                        UseShellExecute = true
                    });
                    return Results.Json(new { ok = true });
                }
                catch (Exception ex)
                {
                    return Results.Json(new { ok = false, message = ex.Message });
                }
            });

            var assembly = typeof(Program).Assembly;
            var embeddedProvider = new ManifestEmbeddedFileProvider(assembly, "wwwroot");

            var contentTypeProvider = new FileExtensionContentTypeProvider();
            contentTypeProvider.Mappings[".mjs"] = "text/javascript";
            contentTypeProvider.Mappings[".js"] = "text/javascript";
            contentTypeProvider.Mappings[".json"] = "application/json";
            contentTypeProvider.Mappings[".pmtiles"] = "application/octet-stream";
            contentTypeProvider.Mappings[".glb"] = "model/gltf-binary";
            contentTypeProvider.Mappings[".woff"] = "font/woff";
            contentTypeProvider.Mappings[".woff2"] = "font/woff2";
            contentTypeProvider.Mappings[".ttf"] = "font/ttf";
            contentTypeProvider.Mappings[".ico"] = "image/x-icon";

            app.UseDefaultFiles(new DefaultFilesOptions
            {
                FileProvider = embeddedProvider
            });

            var staticFileOptions = new StaticFileOptions
            {
                FileProvider = embeddedProvider,
                ContentTypeProvider = contentTypeProvider,
                ServeUnknownFileTypes = true
            };

            app.UseStaticFiles(staticFileOptions);
            app.MapFallbackToFile("index.html", staticFileOptions);

            _ = app.RunAsync();

            Application.Run(new FrontendTrayContext(app, port));
        }
    }

    class FrontendTrayContext : ApplicationContext
    {
        private readonly NotifyIcon trayIcon;
        private readonly WebApplication _app;
        private readonly int _port;
        private readonly ContextMenuStrip _contextMenu;
        private readonly ToolStripMenuItem _autoSaveMenuItem;
        private readonly ToolStripMenuItem _autoWatchMenuItem;
        private readonly ToolStripMenuItem _clearWatchedSaveMenuItem;

        public FrontendTrayContext(WebApplication app, int port)
        {
            _app = app;
            _port = port;

            _contextMenu = new ContextMenuStrip();

            _contextMenu.Items.Add($"Abrir Mapa (localhost:{port})", null, OpenBrowser);
            var tailscaleOrLanIp = GetPreferredNetworkIp();
            if (!string.IsNullOrEmpty(tailscaleOrLanIp))
            {
                var remoteUrl = $"http://{tailscaleOrLanIp}:{port}";
                _contextMenu.Items.Add($"Copiar URL Rede/Tailscale ({remoteUrl})", null, (s, e) =>
                {
                    Clipboard.SetText(remoteUrl);
                    trayIcon?.ShowBalloonTip(
                        2000,
                        "GTA VI Interactive Map",
                        $"URL copiada: {remoteUrl}",
                        ToolTipIcon.Info
                    );
                });
            }
            _contextMenu.Items.Add(new ToolStripSeparator());

            _contextMenu.Items.Add("Selecionar Save para Auto-Update...", null, SelectWatchedSave);

            _autoWatchMenuItem = new ToolStripMenuItem
            {
                CheckOnClick = true
            };
            _autoWatchMenuItem.CheckedChanged += (s, e) =>
            {
                SaveWatchManager.SetAutoWatchEnabled(_autoWatchMenuItem.Checked);
            };
            _contextMenu.Items.Add(_autoWatchMenuItem);

            _clearWatchedSaveMenuItem = new ToolStripMenuItem("Limpar Save Monitorado", null, (s, e) =>
            {
                SaveWatchManager.SetWatchedSave(null);
            });
            _contextMenu.Items.Add(_clearWatchedSaveMenuItem);

            _contextMenu.Items.Add(new ToolStripSeparator());

            _autoSaveMenuItem = new ToolStripMenuItem("Auto-Save (Documents\\gtavi-map)")
            {
                Checked = LocalSaveManager.AutoSaveEnabled,
                CheckOnClick = true
            };
            _autoSaveMenuItem.CheckedChanged += (s, e) =>
            {
                LocalSaveManager.SetAutoSaveEnabled(_autoSaveMenuItem.Checked);
            };
            LocalSaveManager.AutoSaveChanged += (enabled) =>
            {
                if (_autoSaveMenuItem.Checked != enabled)
                {
                    _autoSaveMenuItem.Checked = enabled;
                }
            };
            _contextMenu.Items.Add(_autoSaveMenuItem);

            _contextMenu.Items.Add("Criar Backup Agora", null, CreateBackupNow);
            _contextMenu.Items.Add("Abrir Pasta de Save (Documents\\gtavi-map)", null, OpenSaveFolder);
            _contextMenu.Items.Add(new ToolStripSeparator());
            _contextMenu.Items.Add("Fechar", null, Exit);

            trayIcon = new NotifyIcon()
            {
                Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath) ?? SystemIcons.Application,
                ContextMenuStrip = _contextMenu,
                Visible = true,
                Text = "GTA VI Interactive Map (Offline)"
            };

            RefreshWatchMenuItems();

            SaveWatchManager.StateChanged += () =>
            {
                RunOnUiThread(RefreshWatchMenuItems);
            };

            SaveWatchManager.SaveUpdated += (displayName, _) =>
            {
                RunOnUiThread(() =>
                {
                    RefreshWatchMenuItems();
                    trayIcon.ShowBalloonTip(
                        2500,
                        "GTA VI Interactive Map",
                        $"Save atualizado automaticamente: {displayName}",
                        ToolTipIcon.Info
                    );
                });
            };

            trayIcon.DoubleClick += OpenBrowser;
            OpenBrowser(this, EventArgs.Empty);
        }

        private void RunOnUiThread(Action action)
        {
            if (_contextMenu.IsDisposed) return;
            if (_contextMenu.InvokeRequired)
            {
                try { _contextMenu.BeginInvoke(action); } catch { }
            }
            else
            {
                action();
            }
        }

        private void RefreshWatchMenuItems()
        {
            var st = SaveWatchManager.GetStatus();
            bool hasPath = !string.IsNullOrWhiteSpace(st.watchedPath);
            _autoWatchMenuItem.Enabled = hasPath;
            _autoWatchMenuItem.Text = hasPath
                ? $"Auto-Update Save: {st.displayName}"
                : "Auto-Update Save (Nenhum selecionado)";
            if (_autoWatchMenuItem.Checked != (hasPath && st.enabled))
            {
                _autoWatchMenuItem.Checked = hasPath && st.enabled;
            }
            _clearWatchedSaveMenuItem.Enabled = hasPath;
        }

        private void SelectWatchedSave(object? sender, EventArgs e)
        {
            using var dialog = new OpenFileDialog
            {
                Title = "Selecionar Save do GTA VI (SARC0000 / 0)",
                Filter = "Save files (0;SARC*;*.sav)|0;SARC*;*.sav|All files (*.*)|*.*",
                CheckFileExists = true,
                RestoreDirectory = true
            };

            var currentPath = LocalSaveManager.WatchedSavePath;
            if (!string.IsNullOrWhiteSpace(currentPath))
            {
                var dir = Path.GetDirectoryName(currentPath);
                if (!string.IsNullOrEmpty(dir) && Directory.Exists(dir))
                {
                    dialog.InitialDirectory = dir;
                }
            }
            else
            {
                var skuzaSaves = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
                    "app.skuza.vodka",
                    "data"
                );
                if (Directory.Exists(skuzaSaves))
                {
                    dialog.InitialDirectory = skuzaSaves;
                }
            }

            if (dialog.ShowDialog() != DialogResult.OK)
            {
                return;
            }

            if (!SaveWatchManager.ValidateStorySaveFile(dialog.FileName, out var errorReason))
            {
                MessageBox.Show(
                    errorReason ?? "Arquivo de save inválido.",
                    "GTA VI Interactive Map",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Warning
                );
                return;
            }

            SaveWatchManager.SetAutoWatchEnabled(true);
            SaveWatchManager.SetWatchedSave(dialog.FileName);
            var st = SaveWatchManager.GetStatus();
            trayIcon.ShowBalloonTip(
                2500,
                "GTA VI Interactive Map",
                $"Monitorando save: {st.displayName}",
                ToolTipIcon.Info
            );
        }

        private void OpenBrowser(object? sender, EventArgs e)
        {
            var url = $"http://localhost:{_port}";
            try
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = url,
                    UseShellExecute = true
                });
            }
            catch (Exception ex)
            {
                MessageBox.Show($"Não foi possível abrir o navegador: {ex.Message}");
            }
        }

        private void CreateBackupNow(object? sender, EventArgs e)
        {
            bool created = LocalSaveManager.CreateBackupFromCurrentSave();
            if (created)
            {
                trayIcon.ShowBalloonTip(
                    2500,
                    "GTA VI Interactive Map",
                    $"Backup criado em: Documents\\gtavi-map\\backup\\{LocalSaveManager.LastBackupFile}",
                    ToolTipIcon.Info
                );
            }
        }

        private void OpenSaveFolder(object? sender, EventArgs e)
        {
            try
            {
                Directory.CreateDirectory(LocalSaveManager.SaveDirectory);
                Process.Start(new ProcessStartInfo
                {
                    FileName = LocalSaveManager.SaveDirectory,
                    UseShellExecute = true
                });
            }
            catch (Exception ex)
            {
                MessageBox.Show($"Não foi possível abrir a pasta de save: {ex.Message}");
            }
        }

        private static string? GetPreferredNetworkIp()
        {
            try
            {
                var allIps = NetworkInterface.GetAllNetworkInterfaces()
                    .Where(ni => ni.OperationalStatus == OperationalStatus.Up &&
                                ni.NetworkInterfaceType != NetworkInterfaceType.Loopback)
                    .SelectMany(ni => ni.GetIPProperties().UnicastAddresses)
                    .Where(ua => ua.Address.AddressFamily == AddressFamily.InterNetwork)
                    .Select(ua => ua.Address.ToString())
                    .ToList();

                var tailscaleIp = allIps.FirstOrDefault(ip => ip.StartsWith("100."));
                return tailscaleIp ?? allIps.FirstOrDefault();
            }
            catch
            {
                return null;
            }
        }

        private async void Exit(object? sender, EventArgs e)
        {
            LocalSaveManager.CreateBackupFromCurrentSave();
            trayIcon.Visible = false;
            trayIcon.Dispose();
            Application.Exit();
            await _app.StopAsync();
        }
    }
}
