@echo off
setlocal
set "release=%~dp0release"
set "image=FishShow.exe"
if exist "%release%\current.txt" set /p "image="<"%release%\current.txt"
set "app=%release%\%image%"
if exist "%app%" (
  start "" "%app%"
  exit /b 0
)
echo Build FishShow with npm ci and npm run package:win first.
pause
exit /b 1
