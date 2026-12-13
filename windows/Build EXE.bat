@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title Orbit VPN - build

set "PY=py -3"
%PY% -c "import sys" >nul 2>nul || set "PY=python"

echo Installing build tools...
%PY% -m pip install --upgrade pyinstaller -r requirements.txt || goto :fail

echo Building Orbit VPN.exe ...
%PY% -m PyInstaller --noconfirm --clean --onedir --windowed --uac-admin ^
  --name "Orbit VPN" --icon "orbit.ico" ^
  --add-data "..\ui\www;www" ^
  orbit_vpn.py || goto :fail

echo.
echo Built: "%~dp0dist\Orbit VPN\Orbit VPN.exe"
echo Copy the whole "dist\Orbit VPN" folder anywhere you like and make a shortcut to the .exe.
pause
exit /b 0

:fail
echo.
echo The build failed. Scroll up to see why.
pause
exit /b 1
