# The desktop's theme (`shell.theme`: web/packages/shell/src/shell/config.ts)
# from Stylix's options. All of it `mkDefault`, so `services.webde.settings`
# can say otherwise.
{ config, lib }:

let
  inherit (lib) mkDefault;
  inherit (config.stylix) cursor fonts icons image polarity;
  colors = config.lib.stylix.colors;

  # Text sizes are in points there, pixels here, and whole numbers within
  # what Settings offers (fonts.tsx).
  pixels = points: lib.max 11 (lib.min 18 (builtins.floor (points * 4 / 3.0 + 0.5)));

  # As Stylix's Home Manager module chooses one: by `polarity`, or the one
  # there is.
  iconTheme = lib.findFirst (name: name != null) null [ ({ inherit (icons) dark light; }.${polarity} or null) icons.dark icons.light ];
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
    appFont = mkDefault fonts.sansSerif.name;
    appFontSize = mkDefault fonts.sizes.applications;
  }
  (lib.mkIf (icons.enable && iconTheme != null) {
    iconTheme = mkDefault iconTheme;
  })
  (lib.mkIf (image != null) {
    # (As the page writes one: wallpaperUrl in the client library.)
    wallpaper = mkDefault "/api/wallpaper?path=${lib.strings.escapeURL "${image}"}";
  })
  (lib.mkIf (cursor != null) {
    cursorTheme = mkDefault cursor.name;
    cursorSize = mkDefault cursor.size;
  })
]
