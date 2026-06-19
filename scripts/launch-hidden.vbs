' Launches run-server.cmd with no visible console window (the "0" argument).
' Used by the Scheduled Task so the server runs silently in the background.
CreateObject("WScript.Shell").Run "cmd /c C:\Users\ulianazv\Documents\Devlocal\TaskTracker\scripts\run-server.cmd", 0, False
