!macro preInit
  ; Default installation directory strictly to D:\MyAIApplication (never C:)
  ; Users can still change the path in the NSIS directory wizard page.
  IfFileExists "D:\*.*" 0 +2
    StrCpy $INSTDIR "D:\MyAIApplication"
!macroend

!macro customInstall
  ; Pre-create isolated runtime data & voice directories inside $INSTDIR
  CreateDirectory "$INSTDIR\data"
  CreateDirectory "$INSTDIR\data\voices"
  CreateDirectory "$INSTDIR\data\cache"
  CreateDirectory "$INSTDIR\data\cache\hf"
  CreateDirectory "$INSTDIR\data\cache\torch"
  CreateDirectory "$INSTDIR\data\cache\tmp"
  CreateDirectory "$INSTDIR\resources"
  CreateDirectory "$INSTDIR\resources\models"
!macroend
