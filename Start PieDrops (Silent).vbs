Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
WshShell.CurrentDirectory = scriptDir
localNode = scriptDir & "\runtime\node.exe"
If fso.FileExists(localNode) Then
  nodeCmd = """" & localNode & """"
Else
  nodeCmd = "node"
End If

extraArgs = ""
For i = 0 To WScript.Arguments.Count - 1
  arg = WScript.Arguments(i)
  If InStr(arg, " ") > 0 Then
    extraArgs = extraArgs & " """ & arg & """"
  Else
    extraArgs = extraArgs & " " & arg
  End If
Next

WshShell.Run nodeCmd & " """ & scriptDir & "\src\index.js""" & extraArgs, 0, False
