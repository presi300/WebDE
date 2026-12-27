# The module's `login` mode, in a virtual machine: a display manager logs
# alice in to "WebDE", the kiosk shows it on the screen, logged in, and
# it ends with the login.
{ testers, module }:

testers.runNixOSTest {
  name = "webde-login-mode";
  enableOCR = true;

  nodes.machine = { pkgs, ... }: {
    imports = [ module ];
    virtualisation.memorySize = 3072;
    virtualisation.cores = 4;
    # (Its plain VGA has no driver a compositor can use.)
    virtualisation.qemu.options = [ "-vga none -device virtio-gpu-pci" ];
    users.users.alice.isNormalUser = true;
    services.displayManager = {
      sddm.enable = true;
      sddm.wayland.enable = true;
      autoLogin = { enable = true; user = "alice"; };
      defaultSession = "webde";
    };
    services.webde = {
      enable = true;
      # With a space: each option has to stay whole.
      extraArgs = [ "--set" "assistants.instructions=a b" ];
      settings.shell.theme.mode = "light";
      logLevel = "debug";
    };
  };

  testScript = ''
    # (The package's wrapper starts it under this name.)
    webde = r"pgrep -u alice -x '\.webde-wrapped'"

    with subtest("the login starts WebDE"):
        machine.wait_until_succeeds("curl -fs http://127.0.0.1:8080/api/ping", timeout=120)

    with subtest("the module's options reach it"):
        started = f"tr '\\0' '\\n' < /proc/$({webde} | head -n 1)/environ"
        machine.succeed(f"{started} | grep -x WEBDE_LOG=debug")
        machine.succeed(f"grep 'mode = \"light\"' $({started} | sed -n 's/^WEBDE_DEFAULTS=//p')")

    with subtest("its screen shows it, logged in"):
        machine.wait_until_succeeds("pgrep -u alice -x sway", timeout=60)
        machine.wait_for_text("Set a password for WebDE", timeout=120)
        machine.screenshot("kiosk")

    with subtest("it ends with the login"):
        machine.succeed(webde)
        machine.succeed("systemctl stop display-manager")
        machine.wait_until_fails(webde, timeout=60)
  '';
}
