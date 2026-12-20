Set WshShell = CreateObject("WScript.Shell")
WshShell.CurrentDirectory = "C:\Users\Matheus\streamdeck\backend"
WshShell.Run "node server.js", 0, False