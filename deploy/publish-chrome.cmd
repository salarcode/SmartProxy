@echo off
pwsh -NoProfile -File "%~dp0publish.ps1" -Stores chrome %*
pause
