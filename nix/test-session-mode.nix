# The module's `session` mode, in a virtual machine: the service starts at
# boot, in a login session of its own, and its sessions outlive a restart.
{ testers, module }:

testers.runNixOSTest {
  name = "webde-session-mode";

  nodes.machine = { pkgs, ... }: {
    imports = [ module ];
    virtualisation.memorySize = 2048;
    virtualisation.cores = 2;
    users.users.alice.isNormalUser = true;
    environment.systemPackages = [ pkgs.foot ];
    # What a desktop's configuration may set for its own sessions.
    environment.sessionVariables.WAYLAND_DISPLAY = "wayland-0";
    services.webde = {
      enable = true;
      mode = "session";
      user = "alice";
      extraArgs = [ "foot" ];
    };
  };

  testScript = ''
    def answers():
        machine.wait_until_succeeds("curl -fs http://127.0.0.1:8080/api/ping", timeout=60)

    def server():
        return machine.succeed("systemctl show webde -P MainPID").strip()

    machine.wait_for_unit("webde.service")
    answers()
    machine.wait_until_succeeds("pgrep -u alice -x foot", timeout=60)
    app = machine.succeed("pgrep -u alice -x foot").strip()
    first = server()

    with subtest("a login session of its own, with its password prompts"):
        machine.succeed(f"grep -E 'session-[^/]+[.]scope' /proc/{first}/cgroup")
        machine.wait_until_succeeds("grep -r 'Password prompts for login session .* appear in WebDE' /home/alice/.local/state/webde/logs", timeout=30)

    with subtest("pkexec is setuid root, and what apps find"):
        machine.succeed("test -u /run/wrappers/bin/pkexec")
        machine.succeed(f"tr '\\0' '\\n' </proc/{app}/environ | grep '^PATH=' | grep -q /run/wrappers/bin")
        said = machine.fail("su alice -c 'pkexec --disable-internal-agent true' 2>&1")
        assert "setuid" not in said, said

    with subtest("connections keep their speed over a pause"):
        assert machine.succeed("cat /proc/sys/net/ipv4/tcp_slow_start_after_idle").strip() == "0"

    with subtest("sessions outlive a restart"):
        machine.succeed("systemctl restart webde")
        answers()
        assert server() != first, "the server didn't restart"
        assert machine.succeed("pgrep -u alice -x foot").strip() == app, "the app was restarted"

    with subtest("and a stop and start"):
        machine.succeed("systemctl stop webde")
        machine.fail("curl -fs http://127.0.0.1:8080/api/ping")
        machine.succeed("systemctl start webde")
        answers()
        assert machine.succeed("pgrep -u alice -x foot").strip() == app, "the app was restarted"
  '';
}
