# What the module takes from Stylix, with a stand-in for it that has the
# options it reads: nothing is fetched. Evaluated only.
{ lib, runCommand, nixosSystem, system, module }:

let
  settings = webde: (nixosSystem {
    inherit system;
    modules = [
      module
      {
        options.stylix = lib.genAttrs [ "enable" "autoEnable" "image" "cursor" "fonts" "icons" "polarity" ] (_: lib.mkOption { type = lib.types.anything; });
        config = {
          stylix = {
            enable = true;
            autoEnable = true;
            polarity = "either";
            image = "/pictures/two words.jpg";
            cursor = { name = "Ice"; size = 32; };
            icons = { enable = true; dark = "Papirus-Dark"; light = "Papirus-Light"; };
            fonts = { sansSerif.name = "Inter"; sizes = { desktop = 10; applications = 12; }; };
          };
          lib.stylix.colors = lib.listToAttrs (map (n: lib.nameValuePair "base0${n}" "${n}${n}${n}${n}${n}${n}") (lib.stringToCharacters "0123456789ABCDEF"));
          services.webde = { enable = true; } // webde;
        };
      }
    ];
  }).config.services.webde.settings;

  theme = (settings { settings.shell.theme.fontFamily = "Mine"; }).shell.theme;
in
assert theme.scheme.name == "Stylix" && lib.length theme.scheme.colors == 16 && lib.elemAt theme.scheme.colors 13 == "#DDDDDD";
assert theme.accent == "#DDDDDD";
assert theme.wallpaper == "/api/wallpaper?path=%2Fpictures%2Ftwo%20words.jpg";
assert theme.cursorTheme == "Ice" && theme.cursorSize == 32 && theme.fontSize == 13;
assert theme.fontFamily == "Mine" && theme.appFont == "Inter" && theme.appFontSize == 12;
assert theme.iconTheme == "Papirus-Dark";
assert settings { stylix.enable = false; } == { };
runCommand "webde-stylix" { } "touch $out"
