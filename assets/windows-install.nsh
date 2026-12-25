!macro customInit
  !ifdef INSTALL_MODE_PER_ALL_USERS
    ${If} ${isUpdated}
      ; Older clients pass their personal install directory via /D during updates.
      ; Use the registered machine directory, or Program Files on the first upgrade.
      ReadRegStr $0 HKLM "${INSTALL_REGISTRY_KEY}" "InstallLocation"
      ${If} $0 == ""
        StrCpy $INSTDIR "$PROGRAMFILES64\${APP_FILENAME}"
      ${Else}
        StrCpy $INSTDIR "$0"
      ${EndIf}
    ${EndIf}
  !endif
!macroend
