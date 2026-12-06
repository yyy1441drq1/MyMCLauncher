@echo off
cd /d "%~dp0.."
npm run dev:tauri
if errorlevel 1 pause
