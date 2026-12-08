; Swift POS — Custom Bootstrapper Installer UI
; MUI2 color overrides

!define MUI_TEXTCOLOR            0x2C2C2C
!define MUI_BGCOLOR              FFFFFF
!define MUI_ABORTWARNING

!define MUI_LICENSEPAGE_CHECKBOX
!define MUI_LICENSEPAGE_CHECKBOX_TEXT "I accept the terms of this license"

!macro customInit
  ReadRegStr $0 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\com.swiftpos.app" "InstallLocation"
  StrCmp $0 "" +3
    MessageBox MB_YESNO|MB_ICONQUESTION "Swift POS is already installed in:$\r$\n$\r$\n$0$\r$\n$\r$\nDo you want to install over the existing installation?" IDYES +2
    Abort
  StrCpy $INSTDIR "$LOCALAPPDATA\Swift POS"
!macroend

!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!macro customPreInstall
  ; Detect fresh install (no registry entry yet)
  ReadRegStr $0 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\com.swiftpos.app" "InstallLocation"
  StrCmp $0 "" +2
    Goto skipClean
  ; Fresh install — offer to remove any leftover data for a clean start
  IfFileExists "$LOCALAPPDATA\Swift POS" 0 skipClean
    MessageBox MB_YESNO|MB_ICONQUESTION "Leftover Swift POS data was found at:$\r$\n%LOCALAPPDATA%\Swift POS$\r$\n$\r$\nRemove it for a completely fresh install?" IDYES doClean
      Goto skipClean
  doClean:
    RMDir /r "$LOCALAPPDATA\Swift POS"
  skipClean:
  ; Write registry entries for future upgrades/uninstalls
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\com.swiftpos.app" "DisplayName" "Swift POS"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\com.swiftpos.app" "UninstallString" "$\"$INSTDIR\uninstall.exe$\""
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\com.swiftpos.app" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\com.swiftpos.app" "Publisher" "Swift POS"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\com.swiftpos.app" "DisplayVersion" "1.0.0"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\com.swiftpos.app" "URLInfoAbout" "https://github.com/swiftpos/swift-pos"
  WriteRegDWORD HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\com.swiftpos.app" "NoModify" 1
  WriteRegDWORD HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\com.swiftpos.app" "NoRepair" 1
!macroend

!macro customInstall
  ; NOTE: the .vastpos extension and VastPOS.Backup ProgID are left unrenamed —
  ; existing backup files from before this rename must keep opening correctly.
  WriteRegStr HKCR ".vastpos" "" "VastPOS.Backup"
  WriteRegStr HKCR "VastPOS.Backup" "" "Swift POS Backup File"
  WriteRegStr HKCR "VastPOS.Backup\DefaultIcon" "" "$INSTDIR\Swift POS.exe,0"
  WriteRegStr HKCR "VastPOS.Backup\shell\open\command" "" "$\"$INSTDIR\Swift POS.exe$\" $\"%1$\""
  CreateDirectory "$SMPROGRAMS\Swift POS"
  CreateShortCut "$SMPROGRAMS\Swift POS\Swift POS.lnk" "$INSTDIR\Swift POS.exe" "" "$INSTDIR\Swift POS.exe" 0
  CreateShortCut "$DESKTOP\Swift POS.lnk" "$INSTDIR\Swift POS.exe" "" "$INSTDIR\Swift POS.exe" 0
!macroend

!macro customUnInstall
  DeleteRegKey HKCR ".vastpos"
  DeleteRegKey HKCR "VastPOS.Backup"
  DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\com.swiftpos.app"
  RMDir /r "$SMPROGRAMS\Swift POS"
  Delete "$DESKTOP\Swift POS.lnk"
  MessageBox MB_YESNO|MB_ICONQUESTION "Do you want to keep your data (products, sales, settings)?$\r$\n$\r$\nData is stored in:$\r$\n%LOCALAPPDATA%\Swift POS" IDYES +2
    RMDir /r "$LOCALAPPDATA\Swift POS"
!macroend
