# NixOS module: services.webde.
#
# - mode "login" (default): "WebDE" on the login screen (SDDM, GDM, ly…). It
#   runs as whoever logs in, in that login, and shows full-screen on this
#   machine in a browser kiosk unless `headless`.
# - mode "session": a system service for `user` in a login session of its
#   own, started at boot (headless servers).
# - mode "user": a systemd user service for `user`, next to their desktop.
{ self }:
{ config, lib, options, pkgs, ... }:

let
  cfg = config.services.webde;
  inherit (lib) mkEnableOption mkOption mkIf mkMerge mkDefault types;

  port = lib.toInt (lib.last (lib.splitString ":" cfg.listen));

  toml = pkgs.formats.toml { };

  environment = {
    WEBDE_LISTEN = cfg.listen;
    WEBDE_TLS = lib.boolToString cfg.tls;
  } // chosen;

  # What's only there if the configuration says so. (Every mode needs it: the
  # login screen's session takes the two above by themselves.)
  chosen = lib.optionalAttrs (cfg.logLevel != null) { WEBDE_LOG = cfg.logLevel; }
    // lib.optionalAttrs (cfg.settings != { }) { WEBDE_DEFAULTS = "${toml.generate "webde-defaults.toml" cfg.settings}"; }
    // lib.optionalAttrs (cfg.networks != null) {
      WEBDE_NETWORKS = if cfg.networks == [ ] then "none" else lib.concatStringsSep "," cfg.networks;
    }
    // lib.optionalAttrs (cfg.passwordFile != null) { WEBDE_PASSWORD_FILE = cfg.passwordFile; }
    // lib.optionalAttrs (cfg.shell != null) { WEBDE_SHELL_DIR = "${cfg.shell}"; }
    // lib.optionalAttrs (cfg.singleInstanceApps != null) {
      WEBDE_SINGLE_INSTANCE_APPS = if cfg.singleInstanceApps == [ ] then "none" else lib.concatStringsSep "," cfg.singleInstanceApps;
    }
    // cfg.environment;

  args = lib.escapeShellArgs cfg.extraArgs;

  # Stylix's NixOS module, if the configuration has it.
  hasStylix = options ? stylix.enable;
in
{
  options.services.webde = {
    enable = mkEnableOption "WebDE, a Wayland desktop used from a web browser";

    package = mkOption {
      type = types.package;
      default = self.packages.${pkgs.stdenv.hostPlatform.system}.webde;
      defaultText = lib.literalExpression "webde.packages.\${system}.webde";
      description = "The WebDE package.";
    };

    shell = mkOption {
      type = types.nullOr types.path;
      default = null;
      example = lib.literalExpression "webde.packages.\${system}.webde-shell";
      description = ''
        A shell to serve instead of the one built into the package: a
        folder (or package) holding a shell's build output, with its
        `index.html` (see docs/SHELLS.md). Required with the `webde-server`
        package, which has none built in.
      '';
    };

    user = mkOption {
      type = types.nullOr types.str;
      default = null;
      example = "alice";
      description = "For modes `session` and `user`: whose desktop WebDE runs (its apps run as this user). Mode `login` runs as whoever logs in.";
    };

    mode = mkOption {
      type = types.enum [ "login" "session" "user" ];
      default = "login";
      description = ''
        `login`: "WebDE" on the login screen (any display manager: SDDM, GDM,
        ly…). Logging in runs WebDE as that user, in that login (polkit prompts
        and controllers just work), and shows it full-screen on this machine
        in a browser kiosk (Chromium on sway; Settings → Displays & input → This screen
        configures it) unless `headless`. Other devices
        connect as usual meanwhile; "Log out" in WebDE ends the login.

        `session`: a system service that opens a login session of its own for
        the user (PAM `login`), like a console login. WebDE then doesn't depend
        on any desktop on the machine (headless servers work), and polkit sends
        its apps' password prompts to WebDE.

        `user`: a systemd user service, started with the user's own services
        (with `loginctl enable-linger` it runs without anyone logged in).
        Next to a desktop, that desktop's polkit agent then gets the prompts.
      '';
    };

    logLevel = mkOption {
      type = types.nullOr (types.enum [ "error" "warn" "info" "debug" "trace" ]);
      default = null;
      example = "debug";
      description = ''
        How much WebDE logs (`WEBDE_LOG`). Null: `settings.log_level`, or
        the user's choice in Settings → System → Log level, `info` by default. Logs are in
        `~/.local/state/webde/logs` (Settings → About → Logs).
      '';
    };

    headless = mkOption {
      type = types.bool;
      default = false;
      description = ''
        Mode `login`: don't show WebDE on this machine's screen; the login just
        runs it for other devices (suits text login screens such as ly).
      '';
    };

    kiosk = {
      browser = mkOption {
        type = types.package;
        default = pkgs.chromium;
        defaultText = lib.literalExpression "pkgs.chromium";
        description = "Mode `login`: the browser showing WebDE on this machine (Chromium-based: kiosk flags).";
      };
      extraArgs = mkOption {
        type = types.listOf types.str;
        default = [ ];
        example = [ "--force-device-scale-factor=1.5" ];
        description = "Mode `login`: extra options for that browser.";
      };
    };

    listen = mkOption {
      type = types.str;
      default = "127.0.0.1:8080";
      example = "0.0.0.0:8080";
      description = ''
        Address and port to listen on. Browsers need a one-time login link,
        but a logged-in one controls the desktop (and can run programs as the
        user). Keep it on localhost, or listen on a network you trust (a LAN,
        a VPN such as Tailscale or WireGuard), never straight on the internet.
      '';
    };

    tailscale = {
      enable = mkOption {
        type = types.bool;
        default = false;
        description = ''
          Set Tailscale up for WebDE: turns on `services.tailscale`, makes
          `tailscale.operator` tailscaled's operator (so WebDE can log the
          server in and get a real certificate for its MagicDNS name), and
          serves WebDE on `tailscale0` by default (Settings can change that;
          `networks` overrides it). HTTPS certificates still have to be
          turned on in the tailnet's admin console (DNS → HTTPS
          Certificates), and the server logged in once (Settings → Remote
          access).
        '';
      };
      operator = mkOption {
        type = types.nullOr types.str;
        default = cfg.user;
        defaultText = lib.literalExpression "config.services.webde.user";
        example = "alice";
        description = "Who WebDE runs as, to manage Tailscale. Needed in mode `login`, where `user` isn't set.";
      };
    };

    networks = mkOption {
      type = types.nullOr (types.listOf types.str);
      default = null;
      example = [ "tailscale0" ];
      description = ''
        Network interfaces WebDE is also reachable on, at `listen`'s port, by
        name (`tailscale0`, `wg0`), or `"*"` for every network. Followed as
        they come and go. `null` leaves the choice to Settings → Remote
        access; set here, it can't be changed there.
      '';
    };

    openFirewall = mkOption {
      type = types.bool;
      default = false;
      description = "Open the port in the firewall (see `listen` about who can then use the desktop).";
    };

    tls = mkOption {
      type = types.bool;
      default = true;
      description = ''
        Serve HTTPS (on the same port as HTTP). Browsers on other devices need
        it for sound, video, the microphone and the clipboard. Without a
        certificate of your own (`settings.tls_cert` and `settings.tls_key`),
        a self-signed one is made.
      '';
    };

    controllers.enable = mkOption {
      type = types.bool;
      default = true;
      description = ''
        Let WebDE create virtual game controllers (uinput) for the browser's
        controllers: enables `hardware.uinput` and adds the user to the
        `uinput` group.
      '';
    };

    portals.enable = mkOption {
      type = types.bool;
      default = true;
      description = ''
        Install xdg-desktop-portal and its GTK backend. Each WebDE session
        serves its own portal backend (file chooser, settings, notifications…)
        and uses GTK's for the rest; Flatpak apps need portals.
      '';
    };

    passwordFile = mkOption {
      type = types.nullOr types.str;
      default = null;
      example = "/run/agenix/webde-password";
      description = ''
        A file holding the WebDE password (`WEBDE_PASSWORD_FILE`), readable
        by WebDE's user: e.g. an agenix or sops secret. Not a Nix path (it
        would be copied into the world-readable store). The password
        unlocks paired devices that locked; it never pairs a new one.
        Null: set it on the kiosk's first start, with
        `webde --set-password`, or in Settings → Devices & login.
      '';
    };

    singleInstanceApps = mkOption {
      type = types.nullOr (types.listOf types.str);
      default = null;
      example = [ "firefox" "steam" ];
      description = ''
        Program names of apps that run once per user whatever the display
        (browsers, Electron apps, Steam): started in WebDE while running on
        this machine's own desktop, their window would open there, so the
        page offers to close them first (`WEBDE_SINGLE_INSTANCE_APPS`).
        Empty list: never ask. Null: WebDE's built-in list.
      '';
    };

    settings = mkOption {
      type = toml.type;
      default = { };
      example = lib.literalExpression ''
        {
          apps = [ "foot" ];
          keyboard.layout = "de";
          stream.quality = "balanced";
          shell.theme.mode = "light";
        }
      '';
      description = ''
        System defaults for WebDE's settings, as in `config.toml` (see
        docs/guide/options.md), plus `shell` for the desktop's own (panels,
        theme…). Users start from these and can change them in Settings,
        which keeps only their changes: Reset goes back to these. Deployment
        settings set here (`listen`, `tls`, `tls_cert`, `tls_key`,
        `password_file`, `password_hash`) can't be changed in Settings.
      '';
    };

    stylix.enable = mkOption {
      type = types.bool;
      default = hasStylix && config.stylix.enable && config.stylix.autoEnable;
      defaultText = lib.literalExpression "config.stylix.enable && config.stylix.autoEnable";
      description = ''
        Take the desktop's look from [Stylix](https://nix-community.github.io/stylix):
        its colours, wallpaper, fonts, icons and cursor. They're system
        defaults, as in `settings` (which wins over them): each can be
        changed in Settings. Needs Stylix's NixOS module.
      '';
    };

    environment = mkOption {
      type = types.attrsOf types.str;
      default = { };
      example = { WEBDE__STREAM__QUALITY = "balanced"; };
      description = ''
        Extra environment for WebDE (and the apps it starts). `WEBDE__A__B`
        sets the setting `a.b`, like `settings` (which is usually clearer).
      '';
    };

    extraArgs = mkOption {
      type = types.listOf types.str;
      default = [ ];
      example = [ "--tls-cert" "/var/lib/acme/desk.example.org/cert.pem" "--tls-key" "/var/lib/acme/desk.example.org/key.pem" ];
      description = "Extra command-line options (`webde --help`).";
    };
  };

  config = mkIf cfg.enable (mkMerge [
    {
      assertions = [{
        assertion = cfg.mode == "login" || cfg.user != null;
        message = "services.webde.user must be set for mode \"${cfg.mode}\".";
      } {
        assertion = cfg.shell != null || (cfg.package.embedShell or true);
        message = "services.webde.shell must be set: the package (${cfg.package.name}) has no shell built in.";
      }];
      environment.systemPackages = [ cfg.package ];
      networking.firewall.allowedTCPPorts = mkIf cfg.openFirewall [ port ];
      # Linux takes a connection that paused for a moment back to 14 kB a round
      # trip, for it to work its way up again: every scroll after a pause began
      # with that (docs/guide/install.md, "Smooth scrolling from afar"). It's the
      # whole machine's setting; `= 1` in the configuration keeps Linux's own.
      boot.kernel.sysctl."net.ipv4.tcp_slow_start_after_idle" = mkDefault 0;
      # The polkit agent is WebDE's (see `mode`).
      security.polkit = {
        enable = mkDefault true;
      }
      # Apps ask for it through pkexec, which NixOS 26.11 and later make setuid
      # root only if told to (before, always).
      // lib.optionalAttrs (options.security.polkit ? enablePkexecWrapper) {
        enablePkexecWrapper = mkDefault true;
      };
    }

    (mkIf cfg.stylix.enable {
      assertions = [{
        assertion = hasStylix;
        message = "services.webde.stylix.enable needs Stylix's NixOS module (stylix.nixosModules.stylix).";
      }];
      services.webde.settings.shell.theme = lib.optionalAttrs hasStylix (import ./stylix.nix { inherit config lib; });
    })

    (mkIf cfg.tailscale.enable {
      assertions = [{
        assertion = cfg.tailscale.operator != null;
        message = "services.webde.tailscale.operator must be set: who WebDE runs as (mode \"login\" has no `user`).";
      }];
      services.tailscale.enable = true;
      services.tailscale.extraSetFlags = lib.optional (cfg.tailscale.operator != null) "--operator=${cfg.tailscale.operator}";
      # A system default, so Settings can still change it.
      services.webde.settings.networks = mkDefault [ "tailscale0" ];
    })

    (mkIf cfg.controllers.enable {
      hardware.uinput.enable = true;
      # Whoever is logged in at the machine (mode login: the WebDE user).
      services.udev.extraRules = ''
        KERNEL=="uinput", SUBSYSTEM=="misc", TAG+="uaccess", OPTIONS+="static_node=uinput"
      '';
    })

    (mkIf (cfg.controllers.enable && cfg.user != null) {
      users.users.${cfg.user}.extraGroups = [ "uinput" ];
    })

    (mkIf (cfg.mode == "login") {
      services.displayManager.sessionPackages = [
        (pkgs.callPackage ./session.nix {
          webde = cfg.package;
          inherit (cfg) headless listen tls extraArgs;
          environment = chosen;
          browser = cfg.kiosk.browser;
          browserArgs = cfg.kiosk.extraArgs;
        })
      ];
    })

    (mkIf cfg.portals.enable {
      xdg.portal = {
        enable = mkDefault true;
        extraPortals = [ pkgs.xdg-desktop-portal-gtk ];
        # WebDE writes each session's own choice (webde-portals.conf); this
        # is the system-wide fallback NixOS asks for.
        config.common.default = mkDefault [ "gtk" ];
      };
    })

    (mkIf (cfg.mode == "session") {
      systemd.services.webde = {
        description = "WebDE for ${cfg.user}";
        wantedBy = [ "multi-user.target" ];
        after = [ "network-online.target" "systemd-user-sessions.service" ];
        wants = [ "network-online.target" ];
        inherit environment;
        serviceConfig = {
          User = cfg.user;
          # A logind session of its own, as a console login opens.
          PAMName = "login";
          # The GPU. Only who sits at the machine gets it by themselves, and after a boot nobody does.
          SupplementaryGroups = [ "render" ];
          # A login shell sets up the user's environment (PATH, XDG_DATA_DIRS…).
          ExecStart = "${pkgs.bash}/bin/bash -lc 'exec ${lib.getExe cfg.package} ${args}'";
          Restart = "on-failure";
          # Sessions outlive the server: PAM puts them in the login session's
          # own scope, which stopping this service leaves alone. (systemd
          # refuses "process" for a service with a PAM login.)
          KillMode = "mixed";
        };
      };
    })

    (mkIf (cfg.mode == "user") {
      systemd.user.services.webde = {
        description = "WebDE";
        wantedBy = [ "default.target" ];
        unitConfig.ConditionUser = cfg.user;
        inherit environment;
        serviceConfig = {
          ExecStart = "${pkgs.bash}/bin/bash -lc 'exec ${lib.getExe cfg.package} ${args}'";
          Restart = "on-failure";
          KillMode = "process";
        };
      };
    })
  ]);
}
