# The login screen's "WebDE" session (contrib/webde-session, which says how it
# works) with what it needs, set up from the module's options.
{
  lib,
  runCommand,
  shellcheck-minimal,
  bash,
  makeWrapper,
  writeShellScript,
  writeTextDir,
  symlinkJoin,
  curl,
  sway,
  grim,
  chromium,
  webde,
  browser ? chromium,
  headless ? false,
  listen ? "127.0.0.1:8080",
  tls ? true,
  # Extra environment and command-line options for WebDE.
  environment ? { },
  extraArgs ? [ ],
  browserArgs ? [ ],
}:

let
  # The chosen browser, with its extra options.
  kioskBrowser = writeShellScript "webde-kiosk-browser" ''
    exec ${lib.getExe browser} ${lib.escapeShellArgs browserArgs} "$@"
  '';

  settings = {
    WEBDE_HEADLESS = if headless then "1" else "";
    WEBDE_KIOSK_BROWSER = lib.optionalString (!headless) "${kioskBrowser}";
  } // environment;

  script = runCommand "webde-session" {
    nativeBuildInputs = [ shellcheck-minimal makeWrapper ];
    buildInputs = [ bash ];
    meta.mainProgram = "webde-session";
  } ''
    shellcheck ${../contrib/webde-session}
    install -D ${../contrib/webde-session} $out/libexec/webde-session
    patchShebangs $out/libexec
    makeWrapper $out/libexec/webde-session $out/bin/webde-session \
      --prefix PATH : ${lib.makeBinPath ([ curl webde ] ++ lib.optionals (!headless) [ sway grim ])} \
      --set-default WEBDE_LISTEN ${lib.escapeShellArg listen} \
      --set-default WEBDE_TLS ${lib.boolToString tls} \
      ${lib.concatStringsSep " " (lib.mapAttrsToList (k: v: "--set ${k} ${lib.escapeShellArg v}") settings)} \
      ${lib.concatMapStringsSep " " (a: "--add-flag ${lib.escapeShellArg a}") extraArgs}
  '';

  desktop = writeTextDir "share/wayland-sessions/webde.desktop" ''
    [Desktop Entry]
    Name=WebDE
    Comment=${if headless then "WebDE for other devices (nothing on this screen)" else "WebDE on this screen, and for other devices"}
    Exec=${lib.getExe script}
    Type=Application
    # X-NIXOS-SYSTEMD-AWARE: NixOS's session wrapper would otherwise start
    # graphical-session.target, and with it the host desktop's services
    # (panels, shells), which crash without their compositor.
    DesktopNames=WebDE;X-NIXOS-SYSTEMD-AWARE
  '';
in
symlinkJoin {
  name = "webde-session";
  paths = [ script desktop ];
  passthru.providedSessions = [ "webde" ];
}
