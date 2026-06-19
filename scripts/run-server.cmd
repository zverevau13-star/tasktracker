@echo off
rem Starts the Task Tracker server, logging output next to this script.
cd /d "C:\Users\ulianazv\Documents\Devlocal\TaskTracker"
"C:\Program Files\nodejs\node.exe" --env-file=.env server\index.js >> "%~dp0server.log" 2>&1
