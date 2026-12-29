' CreateTask hidden launcher: start node bridge_server.js with no window.
' Called by custom protocol "createtask://start" (see setup_protocol.bat).
' All ASCII on purpose (avoid encoding issues with wscript).
Option Explicit
Dim sh, fso, dir, js, node, c, paths, p
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

dir = fso.GetParentFolderName(WScript.ScriptFullName)
' No argument  -> bridge_upgrade.js (safe version check + upgrade + daemon start)
' "daemon"     -> auto_bridge_daemon.js (boot / one-time installer)
Dim target
target = "bridge_upgrade.js"
If WScript.Arguments.Count > 0 Then
  If LCase(WScript.Arguments(0)) = "daemon" Then target = "auto_bridge_daemon.js"
End If
js = dir & "\" & target
If Not fso.FileExists(js) Then WScript.Quit 1

' 1) try known install paths, 2) then PATH lookup
node = ""
Dim cand
cand = Array("D:\Program Files\nodejs\node.exe", "C:\Program Files\nodejs\node.exe")
For Each c In cand
  If fso.FileExists(c) Then node = c : Exit For
Next
If node = "" Then
  paths = Split(sh.ExpandEnvironmentStrings("%PATH%"), ";")
  For Each p In paths
    If p <> "" And fso.FileExists(p & "\node.exe") Then node = p & "\node.exe" : Exit For
  Next
End If
If node = "" Then WScript.Quit 2

' window style 0 = hidden, run async so the protocol call returns immediately
sh.Run """" & node & """ """ & js & """", 0, False
