@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title Orbit VPN - starting

rem ---- 1. Python ---------------------------------------------------------
set "PY="
py -3 -c "import sys" >nul 2>nul && set "PY=py -3"
if not defined PY python -c "import sys" >nul 2>nul && set "PY=python"
if not defined PY (
  echo Python 3 is needed. Installing it now with winget...
  winget install -e --id Python.Python.3.12 --silent --accept-package-agreements --accept-source-agreements
  echo.
  echo Done. Close this window, then double-click "Start Orbit VPN.bat" again.
  pause
  exit /b 1
)

rem ---- 2. WireGuard for Windows (the VPN engine) ---------------------------
if not exist "%ProgramFiles%\WireGuard\wireguard.exe" (
  echo WireGuard for Windows is needed. Installing it now with winget...
  winget install -e --id WireGuard.WireGuard --silent --accept-package-agreements --accept-source-agreements
)
if not exist "%ProgramFiles%\WireGuard\wireguard.exe" (
  echo Could not install WireGuard automatically. Opening the download page...
  start "" "https://www.wireguard.com/install/"
  echo Install it, then double-click "Start Orbit VPN.bat" again.
  pause
  exit /b 1
)

rem ---- 3. pywebview (draws the app window) --------------------------------
%PY% -c "import webview" >nul 2>nul
if errorlevel 1 (
  echo Installing the app window component - pywebview...
  %PY% -m pip install --user --upgrade -r "%~dp0requirements.txt"
  if errorlevel 1 (
    echo pip could not install pywebview. Check your internet connection.
    pause
    exit /b 1
  )
)

rem ---- 4. Start. Windows asks once for administrator rights (needed for VPNs).
set "PYW="
for /f "usebackq delims=" %%i in (`%PY% -c "import sys,os;print(os.path.join(os.path.dirname(sys.executable),'pythonw.exe'))"`) do set "PYW=%%i"
if defined PYW if exist "%PYW%" (
  start "" "%PYW%" "%~dp0orbit_vpn.py"
  exit /b 0
)
%PY% "%~dp0orbit_vpn.py"
