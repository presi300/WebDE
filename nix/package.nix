# WebDE: the web client (the client library and the default shell, npm
# workspaces built with npm, dependencies pinned by hash) and the
# server/compositor binary that embeds it.
{
  lib,
  rustPlatform,
  buildNpmPackage,
  pkg-config,
  makeWrapper,
  installShellFiles,
  addDriverRunpath,
  libxkbcommon,
  wayland,
  libglvnd,
  libgbm,
  libdrm,
  ffmpeg,
  pipewire,
  libjpeg_turbo,
  libva,
  xwayland,
  dbus,
  pulseaudio,
  fontconfig,
  curl,
  gnutar,
  gzip,
  bzip2,
  bash,
  # Build the default shell into the binary. Without it (`webde-server`),
  # WebDE serves a shell from `shell_dir` (the module's `shell` option).
  embedShell ? true,
  # The commit built (the flake's `shortRev`, `-dirty` for uncommitted
  # changes): shown by `webde --version` and the page (build.rs).
  rev ? null,
}:

let
  version = (lib.importTOML ../Cargo.toml).package.version;

  # Only what the build reads (not target/, node_modules/, results…).
  src = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      ../Cargo.toml
      ../Cargo.lock
      ../build.rs
      ../build
      ../src
      ../crates
      ../vendor
      ../web/package.json
      ../web/package-lock.json
      ../web/tsconfig.base.json
      ../web/packages/client/package.json
      ../web/packages/client/tsconfig.json
      ../web/packages/client/src
      ../web/packages/kit/package.json
      ../web/packages/kit/tsconfig.json
      ../web/packages/kit/src
      ../web/packages/shell/package.json
      ../web/packages/shell/tsconfig.json
      ../web/packages/shell/src
      ../web/packages/shell/public
      ../web/packages/shell/index.html
      ../web/packages/shell/vite.config.ts
      # Listed in the workspaces; only their package.json is needed.
      ../web/examples/minimal-shell/package.json
      ../web/packages/site/package.json
    ];
  };

  web = buildNpmPackage {
    pname = "webde-web";
    inherit version;
    src = "${src}/web";
    npmDepsHash = "sha256-fz3gpTGOBM/hg95N3iMSnSADaHYhSTom3eaKAp0e6eU=";
    installPhase = ''
      runHook preInstall
      cp -r packages/shell/dist $out
      runHook postInstall
    '';
  };
in
rustPlatform.buildRustPackage {
  pname = if embedShell then "webde" else "webde-server";
  inherit version src;
  buildNoDefaultFeatures = !embedShell;

  cargoLock.lockFile = ../Cargo.lock;

  nativeBuildInputs = [
    pkg-config
    makeWrapper
    installShellFiles
    rustPlatform.bindgenHook # ffmpeg and PipeWire bindings
    addDriverRunpath
  ];
  buildInputs = [
    libxkbcommon
    wayland
    libglvnd
    libgbm
    libdrm
    ffmpeg
    libjpeg_turbo
    libva
    pipewire
  ];

  env = lib.optionalAttrs embedShell {
    # The web client, built above (build.rs embeds it instead of running npm).
    WEBDE_WEB_DIST = "${web}";
  } // {
    # Link the system libjpeg-turbo instead of building a copy.
    TURBOJPEG_SOURCE = "pkg-config";
    TURBOJPEG_DYNAMIC = "1";
  } // lib.optionalAttrs (rev != null) {
    WEBDE_REV = rev;
  };

  # There are no tests, and `cargo test` would also build the benchmarks in
  # examples/, which need extra crates.
  doCheck = false;

  # The manual page: WebDE writes it from its options.
  postInstall = ''
    $out/bin/webde --man > webde.1
    installManPage webde.1
  '';

  postFixup = ''
    # EGL is loaded at run time (by smithay); the GPU drivers (and VAAPI's)
    # live in /run/opengl-driver on NixOS. On the binary's search path rather
    # than in LD_LIBRARY_PATH, which would leak into every app it starts.
    patchelf --add-rpath ${lib.makeLibraryPath [ libglvnd ]} $out/bin/webde
    addDriverRunpath $out/bin/webde
    # What WebDE runs itself: Xwayland, the sessions' D-Bus, the PulseAudio
    # tools it uses for sound (with PulseAudio or PipeWire), and fc-list for
    # the fonts to choose from. After the user's own PATH, which apps keep.
    wrapProgram $out/bin/webde \
      --suffix PATH : ${lib.makeBinPath [ xwayland dbus pulseaudio fontconfig bash curl gnutar gzip bzip2 ]}
  '';

  # `web`: the default shell's files (the `webde-shell` package).
  passthru = { inherit web embedShell; };

  meta = {
    description = "A Wayland compositor whose desktop runs in the browser";
    license = lib.licenses.agpl3Plus;
    mainProgram = "webde";
    platforms = lib.platforms.linux;
  };
}
