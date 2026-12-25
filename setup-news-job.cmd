@echo off
rem Sets up the morning news job on this laptop. Double-click to start.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server\scripts\setup-news-job.ps1" %*
echo.
if not defined SETUP_NO_PAUSE pause
