; What electron-builder's installer does before it writes files, and before that it waits for what's ending by itself.
!include "getProcessInfo.nsh"
Var pid

!macro customCheckAppRunning
  !insertmacro IS_POWERSHELL_AVAILABLE
  ${if} ${isUpdated}
    ; The app quit for this. Its game servers save their worlds for a while yet, and would be killed
    StrCpy $R1 0
    waits:
      !insertmacro FIND_PROCESS "papercrane.exe" $R0
      ${if} $R0 == 0
      ${andIf} $R1 < 120
        IntOp $R1 $R1 + 1
        Sleep 500
        Goto waits
      ${endIf}
  ${endIf}
  !insertmacro _CHECK_APP_RUNNING
!macroend
