# AI Agent Instructions (`gtavi-map`)

## Rebuilding & Relaunching `gtaviMap.Tray`

`gtaviMap.Tray` (`gtaviMap.Tray/gtaviMap.Tray.csproj`) embeds the compiled Angular frontend (`dist/gtavi-map/browser/**/*`) directly into the executable at build time. Whenever you modify either the Angular app (`src/`) or the tray backend (`gtaviMap.Tray/`):

1. **Build the Angular frontend first** (if any `src/` files changed):
   ```powershell
   npm run build
   ```
2. **Check if `gtaviMap.Tray.exe` is running and kill it before building** (a running instance locks the output `.exe`/`.dll` files):
   ```powershell
   Stop-Process -Name "gtaviMap.Tray" -Force -ErrorAction SilentlyContinue
   Start-Sleep -Milliseconds 500
   ```
3. **Rebuild `gtaviMap.Tray` in Release mode**:
   ```powershell
   dotnet build gtaviMap.Tray\gtaviMap.Tray.csproj -c Release
   ```
4. **Relaunch `gtaviMap.Tray.exe` after the build succeeds** (if it was running, or when testing tray/exe changes):
   ```powershell
   Start-Process -FilePath "gtaviMap.Tray\bin\Release\net10.0-windows\win-x64\gtaviMap.Tray.exe"
   ```
5. **Verify** the tray server is responding (port `52021`):
   ```powershell
   Invoke-RestMethod -Uri "http://localhost:52021/api/save-watch/status" -TimeoutSec 5
   ```
