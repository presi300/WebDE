# The login screen's "WebDE" session (SDDM, GDM, ly…): WebDE runs as whoever
# logs in, in that login, and (unless headless) shows full-screen on this
# machine in a browser kiosk (Chromium, full screen on sway). Other devices
# can connect meanwhile, as always. WebDE's Settings → Displays & input → This screen configures sway
# (mouse, keyboard, screens, shortcuts): it writes a snippet this sway
# includes and reloads it over a socket at a known place.
{
  lib,
  writeShellApplication,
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
  # Started by sway: the browser, full screen; closing it ends the login.
  kioskBrowser = writeShellScript "webde-kiosk-browser" ''
    # Logged in with a one-time token, made afresh each start (the profile
    # keeps the login; a used token is then simply skipped).
    if token=$(${lib.getExe webde} ${lib.escapeShellArgs extraArgs} --kiosk-token); then
      url="$WEBDE_KIOSK_BASE/login?t=$token&to=kiosk"
    else
      url="$WEBDE_KIOSK_BASE/?kiosk"
    fi
    ${lib.getExe browser} \
      --ozone-platform=wayland \
      --user-data-dir="$WEBDE_KIOSK_PROFILE" \
      --kiosk --start-fullscreen --no-first-run --noerrdialogs --disable-infobars \
      --disable-session-crashed-bubble --disable-features=Translate \
      --autoplay-policy=no-user-gesture-required \
      ${lib.escapeShellArgs browserArgs} \
      --app="$url"
    ${sway}/bin/swaymsg exit
  '';

  script = writeShellApplication {
    name = "webde-session";
    runtimeInputs = [ curl webde ] ++ lib.optionals (!headless) [ sway grim browser ];
    text = ''
      # Marks WebDE as this login's desktop: its shell can then log out.
      export WEBDE_LOGIN_SESSION=1
      export WEBDE_LISTEN="''${WEBDE_LISTEN:-${listen}}"
      export WEBDE_TLS="''${WEBDE_TLS:-${lib.boolToString tls}}"
      ${lib.concatStringsSep "
" (lib.mapAttrsToList (k: v: "export ${k}=${lib.escapeShellArg v}") environment)}
      # Where to reach it from this machine (all addresses: loopback).
      port="''${WEBDE_LISTEN##*:}"
      host="''${WEBDE_LISTEN%:*}"
      case "$host" in "" | 0.0.0.0 | "[::]") host=127.0.0.1 ;; esac
      base="http://$host:$port"
      running() { curl -fs -o /dev/null --max-time 1 "$base/api/ping"; }

      server=""
      if running; then
        echo "webde-session: WebDE already runs on $WEBDE_LISTEN; showing it"
      else
        webde ${lib.escapeShellArgs extraArgs} "$@" &
        server=$!
        for _ in $(seq 150); do
          running && break
          kill -0 "$server" 2>/dev/null || { echo "webde-session: WebDE didn't start" >&2; exit 1; }
          sleep 0.1
        done
      fi
      stop() { if [ -n "$server" ]; then kill "$server" 2>/dev/null || true; fi; }
      trap stop EXIT

      ${if headless then ''
        echo "webde-session: WebDE runs on $WEBDE_LISTEN; use it from a browser (log out ends it)"
        if [ -n "$server" ]; then wait "$server"; else sleep infinity; fi
      '' else ''
        # Plain HTTP on this machine is a secure context: no certificate
        # warning. Autoplay: sound without a first click.
        export WEBDE_KIOSK_PROFILE="''${XDG_STATE_HOME:-$HOME/.local/state}/webde/kiosk"
        export WEBDE_KIOSK_BASE="$base"
        mkdir -p "$WEBDE_KIOSK_PROFILE"
        # This login takes the screen: with either of these set, wlroots
        # would try to run inside another desktop instead (and fail:
        # "Unable to create the wlroots backend").
        unset WAYLAND_DISPLAY WAYLAND_SOCKET DISPLAY
        # Where WebDE finds sway (it manages the snippet below), and the
        # snippet itself (WebDE writes it at startup; empty until then).
        rt="''${XDG_RUNTIME_DIR:?}"
        export SWAYSOCK="$rt/webde-kiosk.sock"
        rm -f "$SWAYSOCK"
        touch "$rt/webde-kiosk.conf"
        conf="$rt/webde-kiosk-sway.conf"
        cat > "$conf" <<EOF
        # The WebDE kiosk: one browser, full screen, nothing else.
        default_border none
        default_floating_border none
        titlebar_border_thickness 0
        titlebar_padding 1
        font pango:sans 1
        focus_follows_mouse no
        xwayland disable
        # Config errors (a mistyped layout…) mustn't put a bar over WebDE.
        swaynag_command -
        for_window [app_id=".*"] fullscreen enable, border none
        include $rt/webde-kiosk.conf
        exec ${kioskBrowser}
        EOF
        started=$SECONDS
        if ! sway --unsupported-gpu -c "$conf" && [ $((SECONDS - started)) -lt 5 ]; then
          # Failed at once: again, with sway's debug log (in the journal:
          # journalctl -t xsession), which says why.
          echo "webde-session: the kiosk didn't start; trying again with debug output" >&2
          echo "webde-session: XDG_SESSION_ID=''${XDG_SESSION_ID:-} XDG_SESSION_TYPE=''${XDG_SESSION_TYPE:-} XDG_VTNR=''${XDG_VTNR:-} XDG_SEAT=''${XDG_SEAT:-}" >&2
          rm -f "$SWAYSOCK"
          sway --unsupported-gpu -d -c "$conf" || echo "webde-session: the kiosk failed again; see the lines above" >&2
        fi
        rm -f "$SWAYSOCK"
      ''}
    '';
  };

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
