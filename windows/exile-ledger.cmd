@echo off
rem Starts Exile Ledger and opens its page. If it's already running, this only
rem opens the page.
setlocal EnableExtensions DisableDelayedExpansion
title Exile Ledger
for %%I in ("%~dp0..") do set "APP=%%~fI"
set "HOME_DIR=%LOCALAPPDATA%\ExileLedger"
set "DATA=%HOME_DIR%\data"
set "PORT=27821"
if defined EXILE_LEDGER_PORT set "PORT=%EXILE_LEDGER_PORT%"
set "DENO_DIR=%HOME_DIR%\cache"
set "DENO_NO_UPDATE_CHECK=1"
set "DENO=%APP%\runtime\deno.exe"
if not exist "%DENO%" (
  echo Some files are missing. If you opened this inside the zip, choose "Extract all" first.
  pause
  exit /b 1
)
rem Deno reads a comma as the end of a folder name in the permissions below.
set "TEST=%APP%%DATA%"
if not "%TEST:,=%"=="%TEST%" (
  echo Exile Ledger can't run from a folder with a comma in its name.
  pause
  exit /b 1
)
if not exist "%DATA%" mkdir "%DATA%"

rem The helper needs to call Windows itself, for the clipboard.
set HELPER="%DENO%" run --no-prompt --no-remote --no-npm --no-config --allow-net=127.0.0.1:%PORT% "--allow-read=%DATA%" --allow-ffi "%APP%\windows\helper.ts"

%HELPER% running "%DATA%" %PORT%
if not errorlevel 1 (
  %HELPER% open "%DATA%" %PORT%
  exit /b
)

rem The server may read this folder, use its data folder, and reach three sites
rem (the trade site only when you copy a rare).
rem It cannot run programs, read other files or see environment variables.
start "" /b "%DENO%" run --no-prompt --no-remote --no-npm --no-config "--allow-net=127.0.0.1:%PORT%,web.poecdn.com:443,poe.ninja:443,www.pathofexile.com:443" "--allow-read=%APP%,%DATA%" "--allow-write=%DATA%" "%APP%\src\server.ts" "%DATA%" %PORT%
if /i not "%~1"=="--no-open" %HELPER% open "%DATA%" %PORT%
%HELPER% watch "%DATA%" %PORT%
pause
