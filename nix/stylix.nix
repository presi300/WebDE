# The desktop's theme (`shell.theme`: web/packages/shell/src/shell/config.ts)
# from Stylix's options. All of it `mkDefault`, so `services.webde.settings`
# can say otherwise.
{ config, lib }:

let
  inherit (lib) mkDefault;
  inherit (config.stylix) cursor fonts image;
  colors = config.lib.stylix.colors;

  # Text sizes are in points there, pixels here, and whole numbers within
  # what Settings offers (fonts.tsx).
  pixels = points: lib.max 11 (lib.min 18 (builtins.floor (points * 4 / 3.0 + 0.5)));
in
lib.mkMerge [
  {
    scheme = mkDefault {
      name = "Stylix";
      colors = map (n: "#" + colors."base0${n}") (lib.stringToCharacters "0123456789ABCDEF");
    };
    accent = mkDefault "#${colors.base0D}";
    fontFamily = mkDefault fonts.sansSerif.name;
    fontSize = mkDefault (pixels fonts.sizes.desktop);
  }
  (lib.mkIf (image != null) {
    # (As the page writes one: wallpaperUrl in the client library.)
    wallpaper = mkDefault "/api/wallpaper?path=${lib.strings.escapeURL "${image}"}";
  })
  (lib.mkIf (cursor != null) {
    cursorTheme = mkDefault cursor.name;
    cursorSize = mkDefault cursor.size;
  })
]
