@echo off
rem Starts Live Market Charts on this PC: installs what is missing, builds the web app, runs the
rem server and opens it in the browser. Close the window or press Ctrl+C to stop it.
rem start-dashboard.sh does the same on Linux and macOS: change the two together.
rem
rem Optional settings, set before running (or edit the defaults below):
rem   MD_DATA_DIR      where your data lives (default: %USERPROFILE%\md-data); a relative one is
rem                    taken from the folder you start this script in
rem   MD_PORT          the port (default: 8080)
rem   MD_HOST          127.0.0.1 = this PC only (default); 0.0.0.0 = other devices on your network too
rem   MD_LOG_LEVEL     warn (default), info or debug
rem   MD_OPEN_BROWSER  0 = do not open the browser
setlocal
if defined MD_DATA_DIR for %%I in ("%MD_DATA_DIR%") do set "MD_DATA_DIR=%%~fI"
cd /d "%~dp0"

if not defined MD_DATA_DIR set "MD_DATA_DIR=%USERPROFILE%\md-data"
if not defined MD_PORT set "MD_PORT=8080"
if not defined MD_LOG_LEVEL set "MD_LOG_LEVEL=warn"

where node >nul 2>nul || (echo Node.js 24 is not installed: https://nodejs.org & goto :failed)
call node -e "const [major, minor] = process.versions.node.split('.').map(Number); process.exit(major > 24 || (major === 24 && minor >= 11) ? 0 : 1);" || goto :old_node
where corepack >nul 2>nul || (echo corepack is missing; newer Node.js releases leave it out. Install it with: npm install --global corepack & goto :failed)

rem Always: a pull may have added a dependency, and it takes a second when nothing changed.
echo Checking dependencies...
call corepack pnpm install --frozen-lockfile > "%TEMP%\md-install.log" 2>&1 || (type "%TEMP%\md-install.log" & goto :failed)

echo Building the web app...
call corepack pnpm --filter @md/web build > "%TEMP%\md-web-build.log" 2>&1 || (type "%TEMP%\md-web-build.log" & goto :failed)

echo.
echo Live Market Charts: http://127.0.0.1:%MD_PORT%   (data: %MD_DATA_DIR%)
echo Close this window or press Ctrl+C to stop it.
echo.
rem Opens the browser once the server answers, so the first page never fails to connect.
if not "%MD_OPEN_BROWSER%"=="0" start "" /b powershell -NoProfile -Command "for ($i = 0; $i -lt 120; $i++) { try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 1 http://127.0.0.1:%MD_PORT%/api/health | Out-Null; Start-Process http://127.0.0.1:%MD_PORT%; break } catch { Start-Sleep -Milliseconds 500 } }"
cd apps\server
node --disable-warning=ExperimentalWarning src\main.ts
exit /b %errorlevel%

:old_node
for /f %%v in ('node --version') do echo Live Market Charts needs Node.js 24.11 or later, and this is %%v: https://nodejs.org

:failed
echo.
echo Something above failed, so Live Market Charts was not started.
pause
exit /b 1
