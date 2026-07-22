' Launches HQ (Electron) with no console window.
' Resolves the project root as the parent of this script's folder, so the
' shortcut keeps working regardless of where it's invoked from.
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)   ' ...\hq\electron
root = fso.GetParentFolderName(scriptDir)                     ' ...\hq

Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = root

electron = root & "\node_modules\.bin\electron.cmd"
If Not fso.FileExists(electron) Then
  MsgBox "HQ isn't installed yet. Open a terminal in:" & vbCrLf & root & _
         vbCrLf & vbCrLf & "and run:  npm install", vbExclamation, "HQ"
  WScript.Quit
End If

' 0 = hidden (no console flash); False = don't wait for Electron to exit.
sh.Run """" & electron & """ electron\main.js", 0, False
