' Starts Aethryn in the system tray without a console window.
Set sh = CreateObject("WScript.Shell")
dir = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = dir & "\.."
sh.Run "cmd /c node desktop\aethryn-tray.js", 0, False
