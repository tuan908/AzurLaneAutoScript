@echo off
if exist "%~dp0start-control.vbs" (
    start "" wscript.exe "%~dp0start-control.vbs"
    exit /b 0
)
echo The legacy ALAS desktop launcher is retired on this fork.
echo Open start-control.vbs in your ALAS installation.
pause
exit /b 1
