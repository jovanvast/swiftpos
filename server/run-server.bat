@echo off
rem Keeps the Swift POS server running: restarts it automatically if it ever
rem crashes or is killed, and logs output to server\server.log for troubleshooting.
cd /d "%~dp0\.."
:loop
"C:\Program Files\nodejs\node.exe" server\index.js >> "%~dp0server.log" 2>&1
timeout /t 5 /nobreak >nul
goto loop
