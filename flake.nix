{
  description = "WebDE - a Wayland compositor whose window manager runs in the browser";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    flake-utils.url = "github:numtide/flake-utils";
  };

  outputs = { self, nixpkgs, flake-utils }:
    let
      # Which commit is built (`webde --version`, the page).
      rev = self.shortRev or self.dirtyShortRev or null;
    in
    {
      # services.webde (see nix/module.nix).
      nixosModules.default = import ./nix/module.nix { inherit self; };
      nixosModules.webde = self.nixosModules.default;
      # pkgs.webde
      overlays.default = final: prev: { webde = final.callPackage ./nix/package.nix { inherit rev; }; };
    }
    // flake-utils.lib.eachSystem [ "x86_64-linux" "aarch64-linux" ] (system:
      let
        pkgs = import nixpkgs {
          inherit system;
          # Steam is unfree; allow just it (and its parts), nothing else.
          config.allowUnfreePredicate = pkg:
            builtins.elem (nixpkgs.lib.getName pkg) [ "steam" "steam-unwrapped" "steam-original" "steam-run" ];
        };
        # libglvnd provides libEGL (loaded at runtime by smithay); libgbm and
        # libdrm are needed to allocate/import GPU buffers on the render node.
        # ffmpeg (with VAAPI) encodes busy windows as H.264 video;
        # libjpeg-turbo encodes lossy stills; PipeWire gives apps the camera.
        runtimeLibs = with pkgs; [ libxkbcommon wayland libglvnd libgbm libdrm ffmpeg libjpeg_turbo libva pipewire ];
        # Mesa: AMD, and Intel, whose video encoding is a driver of its own.
        drivers = pkgs.symlinkJoin {
          name = "webde-drivers";
          paths = [ pkgs.mesa ] ++ pkgs.lib.optional pkgs.stdenv.hostPlatform.isx86_64 pkgs.intel-media-driver;
        };
        # `extra`: programs only a person at the keyboard needs.
        shell = extra: pkgs.mkShell {
          # clang (via bindgenHook) generates the ffmpeg and PipeWire bindings; Node.js
          # builds the web client (build.rs runs npm).
          nativeBuildInputs = with pkgs; [ cargo rustc clippy pkg-config rustPlatform.bindgenHook nodejs ];
          buildInputs = runtimeLibs ++ [ pkgs.ffmpeg.dev ];
          # Wayland test clients to run inside the compositor
          # (gtk dev outputs carry gtk3/gtk4-widget-factory; mesa-demos has
          # eglgears_wayland and vulkan-tools vkcube for testing GPU clients;
          # pulseaudio provides pactl/parec/pacat, which WebDE uses for audio
          # with either PulseAudio or PipeWire)
          # Python with pytest for tests/wire, and with GTK and D-Bus for the
          # test apps in tests/apps; gtk-layer-shell for the layer-shell one;
          # openssl for the fake Tailscale's certificate (test_tailscale.py);
          # WirePlumber and GStreamer for the camera (test_camera.py).
          # mdbook builds the docs' website, actionlint checks CI's workflows,
          # cargo-audit the dependencies (tests/audit.sh).
          packages = extra ++ (with pkgs; [
            (python3.withPackages (p: [ p.pygobject3 p.dbus-next p.pytest p.pytest-xdist ]))
            foot weston chromium gtk3.dev gtk4.dev mesa-demos vulkan-tools wl-clipboard xwayland pulseaudio dbus gtk-layer-shell openssl
            wireplumber gst_all_1.gstreamer gst_all_1.gst-plugins-base gst_all_1.gst-plugins-good gst_all_1.gst-plugins-bad
            mdbook actionlint cargo-audit
          ]);
          # GStreamer plays an app that uses the camera (its PipeWire plugin
          # is in the pipewire package).
          GST_PLUGIN_SYSTEM_PATH_1_0 = pkgs.lib.makeSearchPathOutput "lib" "lib/gstreamer-1.0" (with pkgs; [ gst_all_1.gstreamer.out gst_all_1.gst-plugins-base gst_all_1.gst-plugins-good gst_all_1.gst-plugins-bad pipewire ]);
          # Where Python's GTK finds GTK 3's (and gtk-layer-shell's)
          # introspection data.
          GI_TYPELIB_PATH = pkgs.lib.makeSearchPath "lib/girepository-1.0" (with pkgs; [ gtk3 gtk-layer-shell pango.out gdk-pixbuf atk harfbuzz glib.out gobject-introspection ]);
          LD_LIBRARY_PATH = pkgs.lib.makeLibraryPath runtimeLibs;
          # Link the system libjpeg-turbo instead of building a copy.
          TURBOJPEG_SOURCE = "pkg-config";
          TURBOJPEG_DYNAMIC = "1";
          # SVG icon loader, needed by the GTK test apps (gtk4-widget-factory
          # aborts without it).
          GDK_PIXBUF_MODULE_FILE = "${pkgs.librsvg.out}/lib/gdk-pixbuf-2.0/2.10.0/loaders.cache";
        };
      in {
        packages.webde = pkgs.callPackage ./nix/package.nix { inherit rev; };
        # Without the shell built in, and the default shell on its own (for
        # `services.webde.shell`, or `--shell-dir`).
        packages.webde-server = pkgs.callPackage ./nix/package.nix { embedShell = false; inherit rev; };
        packages.webde-shell = self.packages.${system}.webde.web;
        packages.default = self.packages.${system}.webde;
        # `nix run`: on systems other than NixOS with GPU drivers from Nix, as Nix's libraries
        # can't use the system's (src/drivers.rs). Not in the package: it's twice the download.
        apps.default = flake-utils.lib.mkApp {
          drv = pkgs.writeShellScriptBin "webde" ''
            [ -e /run/opengl-driver ] || export WEBDE_DRIVERS="''${WEBDE_DRIVERS-${drivers}}"
            exec ${self.packages.${system}.webde}/bin/webde "$@"
          '';
        };

        # The NixOS module's `session` and `login` modes in virtual machines (tests/README.md).
        checks.session-mode = pkgs.callPackage ./nix/test-session-mode.nix { module = self.nixosModules.default; };
        checks.login-mode = pkgs.callPackage ./nix/test-login-mode.nix { module = self.nixosModules.default; };
        checks.stylix = pkgs.callPackage ./nix/test-stylix.nix { inherit (nixpkgs.lib) nixosSystem; inherit system; module = self.nixosModules.default; };

        # rust-analyzer and typescript-language-server: for editors and coding agents.
        # (The second line: for measuring, see tests/README.md.)
        devShells.default = shell (with pkgs; [
          rustfmt rust-analyzer typescript-language-server steam
          perf heaptrack strace sysstat
        ]);
        # What the build and the tests need: CI's (.github/workflows).
        # With the portal that apps ask for shortcuts through, which a desktop would have.
        devShells.ci = (shell [ ]).overrideAttrs {
          shellHook = ''
            export XDG_DATA_DIRS="${pkgs.xdg-desktop-portal}/share:''${XDG_DATA_DIRS:-/usr/local/share:/usr/share}"
          '';
        };
      });
}
