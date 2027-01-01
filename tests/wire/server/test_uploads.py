"""Files sent to the server (/api/upload), as the file dialog does."""

import os
from concurrent.futures import ThreadPoolExecutor


def test_uploads_of_one_name_at_the_same_time(webde, tmp_path):
    """Each gets a file of its own."""
    def upload(n):
        reply = webde.request("POST", "/api/upload", f"from {n} ".encode() * 20_000, cookie=webde.owner,
                              headers={"X-Dir": str(tmp_path), "X-Name": "same.txt"})
        assert reply.status == 200, reply
        return n, reply.body["path"]

    for _ in range(5):
        with ThreadPoolExecutor(12) as pool:
            made = list(pool.map(upload, range(12)))
        assert len({path for _, path in made}) == len(made), "no two in the same file"
        for n, path in made:
            with open(path) as f:
                assert f.read() == f"from {n} " * 20_000
            os.remove(path)
