"""Remote access from end to end, in a network namespace of its own: a
WebDE served on a dummy Tailscale network (`ts0`), with a fake Tailscale.
The machine's own network and Tailscale are never touched. The checks run
inside the namespace (netns_run.py)."""

import os
import subprocess
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))


@pytest.fixture
def netns():
    """`unshare -rn` (an unprivileged user and network namespace), if
    the system allows it."""
    try:
        ok = subprocess.run(["unshare", "-rn", "ip", "link", "add", "x0", "type", "dummy"], capture_output=True, timeout=10).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        ok = False
    if not ok:
        pytest.skip("no unprivileged network namespaces (or no `ip`) here")


def test_served_on_the_tailnet_with_its_name_and_whose_device(netns, request):
    binary = request.config.getoption("binary")
    run = subprocess.run(["unshare", "-rn", sys.executable, os.path.join(HERE, "netns_run.py"), binary], capture_output=True, text=True, timeout=180)
    assert run.returncode == 0 and run.stdout.strip().endswith("ok"), f"{run.stdout[-2000:]}\n{run.stderr[-6000:]}"
