@echo off
cd /d "%~dp0"
echo Starting QuickBill Python + SQLite backend server...
start "" "http://localhost:8000"
python server.py
pause
