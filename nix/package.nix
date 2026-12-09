# WebDE: the web client (built with npm, dependencies pinned by hash) and
# the server/compositor binary that embeds it.
{
  lib,
  rustPlatform,
  buildNpmPackage,
  pkg-config,
  makeWrapper,
  addDriverRunpath,
  libxkbcommon,
  wayland,
  libglvnd,
  libgbm,
  libdrm,
  ffmpeg,
  libjpeg_turbo,
  libva,
  xwayland,
  dbus,
  pulseaudio,
  bash,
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
      ../src
      ../crates
      ../web/index.html
      ../web/package.json
      ../web/package-lock.json
      ../web/tsconfig.json
      ../web/vite.config.ts
      ../web/src
      ../web/public
    ];
  };

  web = buildNpmPackage {
    pname = "webde-web";
    inherit version;
    src = "${src}/web";
    npmDepsHash = "sha256-qDjq5YoSA1oYmpWzUmOCAI8R41+18Al49Co/7fxiLCA=";
    installPhase = ''
      runHook preInstall
      cp -r dist $out
      runHook postInstall
    '';
  };
in
rustPlatform.buildRustPackage {
  pname = "webde";
  inherit version src;

  cargoLock.lockFile = ../Cargo.lock;

  nativeBuildInputs = [
    pkg-config
    makeWrapper
    rustPlatform.bindgenHook # ffmpeg bindings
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
  ];

  env = {
    # The web client, built above (build.rs embeds it instead of running npm).
    WEBDE_WEB_DIST = "${web}";
    # Link the system libjpeg-turbo instead of building a copy.
    TURBOJPEG_SOURCE = "pkg-config";
    TURBOJPEG_DYNAMIC = "1";
  };

  # There are no tests, and `cargo test` would also build the benchmarks in
  # examples/, which need extra crates.
  doCheck = false;

  postFixup = ''
    # EGL is loaded at run time (by smithay); the GPU drivers (and VAAPI's)
    # live in /run/opengl-driver on NixOS. On the binary's search path rather
    # than in LD_LIBRARY_PATH, which would leak into every app it starts.
    patchelf --add-rpath ${lib.makeLibraryPath [ libglvnd ]} $out/bin/webde
    addDriverRunpath $out/bin/webde
    # What WebDE runs itself: Xwayland, the sessions' D-Bus, and the
    # PulseAudio tools it uses for sound (with PulseAudio or PipeWire). After
    # the user's own PATH, which apps keep.
    wrapProgram $out/bin/webde \
      --suffix PATH : ${lib.makeBinPath [ xwayland dbus pulseaudio bash ]}
  '';

  passthru = { inherit web; };

  meta = {
    description = "A Wayland compositor whose desktop runs in the browser";
    mainProgram = "webde";
    platforms = lib.platforms.linux;
  };
}
