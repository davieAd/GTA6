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

        private static void SaveSettingsInternal()
        {
            try
            {
                Directory.CreateDirectory(SaveDirectory);
                var json = JsonSerializer.Serialize(
                    new LocalSaveSettings { AutoSaveEnabled = AutoSaveEnabled },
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

    static class Program
    {
        [STAThread]
        static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            LocalSaveManager.Initialize();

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
        private readonly ToolStripMenuItem _autoSaveMenuItem;

        public FrontendTrayContext(WebApplication app, int port)
        {
            _app = app;
            _port = port;

            var contextMenu = new ContextMenuStrip();

            contextMenu.Items.Add($"Abrir Mapa (localhost:{port})", null, OpenBrowser);
            var tailscaleOrLanIp = GetPreferredNetworkIp();
            if (!string.IsNullOrEmpty(tailscaleOrLanIp))
            {
                var remoteUrl = $"http://{tailscaleOrLanIp}:{port}";
                contextMenu.Items.Add($"Copiar URL Rede/Tailscale ({remoteUrl})", null, (s, e) =>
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
            contextMenu.Items.Add(new ToolStripSeparator());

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
            contextMenu.Items.Add(_autoSaveMenuItem);

            contextMenu.Items.Add("Criar Backup Agora", null, CreateBackupNow);
            contextMenu.Items.Add("Abrir Pasta de Save (Documents\\gtavi-map)", null, OpenSaveFolder);
            contextMenu.Items.Add(new ToolStripSeparator());
            contextMenu.Items.Add("Fechar", null, Exit);

            trayIcon = new NotifyIcon()
            {
                Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath) ?? SystemIcons.Application,
                ContextMenuStrip = contextMenu,
                Visible = true,
                Text = "GTA VI Interactive Map (Offline)"
            };

            trayIcon.DoubleClick += OpenBrowser;
            OpenBrowser(this, EventArgs.Empty);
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
