; Capito's finish page.
;
; electron-builder's default one calls StdUtils::ExecShellAsUser inline, on the
; installer's UI thread. That call waits on CreateProcess for a 235 MB unsigned
; binary while Defender and SmartScreen scan it, so the message pump stops, the
; window stops repainting, and Windows paints a successful install as "not
; responding" at the very last step.
;
; The wait itself belongs to code signing, not to us. What we can fix is where
; it happens: hide the window first, so it disappears the moment Finish is
; clicked — which is what it was about to do anyway — and let the launch finish
; off screen. This is the same HideWindow that the one-click installer already
; does in `doStartApp` (installSection.nsh); the assisted finish page is simply
; missing it.

!macro customFinishPage
  Function StartAppDetached
    HideWindow
    ${if} ${isUpdated}
      StrCpy $1 "--updated"
    ${else}
      StrCpy $1 ""
    ${endif}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd

  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_FUNCTION "StartAppDetached"
  !insertmacro MUI_PAGE_FINISH
!macroend
