' Launches HQ (lightweight WebView2 shell) with no console window.
' Resolves the project root as the parent of this script's folder, so the
' shortcut keeps working regardless of where it's invoked from.
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)   ' ...\hq\shell
root = fso.GetParentFolderName(scriptDir)                     ' ...\hq

Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = root

shell = root & "\shell\webview.mjs"
If Not fso.FileExists(shell) Then
  MsgBox "HQ V1 shell not found at:" & vbCrLf & shell, vbExclamation, "HQ V1"
  WScript.Quit
End If

' 0 = hidden (no console flash); False = don't wait for the launcher to exit.
' node must be on PATH (the same Node used from the CLI).
sh.Run "node """ & shell & """", 0, False
