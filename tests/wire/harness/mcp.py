"""The test acting as an AI assistant's program: MCP over /mcp."""

import base64
import http.client
import json

from .assistant import Picture

NEW, OLD = "2026-07-28", "2025-11-25"
VERSION = "io.modelcontextprotocol/protocolVersion"


class Mcp:
    """An assistant's connection, by its key, over plain HTTP on this machine
    (as its address in the settings is)."""

    def __init__(self, webde, key):
        self.webde, self.key, self.picture = webde, key, None

    def post(self, body, headers=None, method="POST"):
        """(status, headers, answer) to exactly this."""
        send = {"Host": self.webde.host, "Content-Type": "application/json", "Accept": "application/json, text/event-stream"}
        if self.key:
            send["Authorization"] = f"Bearer {self.key}"
        connection = http.client.HTTPConnection("127.0.0.1", self.webde.port, timeout=80)
        try:
            connection.request(method, "/mcp", body=body if isinstance(body, (str, bytes)) else json.dumps(body), headers=send | (headers or {}))
            reply = connection.getresponse()
            data = reply.read()
            return reply.status, reply.headers, json.loads(data) if data.startswith(b"{") else data
        finally:
            connection.close()

    def ask(self, method, params=None, new=True, headers=None):
        """A request as clients of the new protocol make it, or older ones."""
        params = dict(params or {})
        send = {"MCP-Protocol-Version": NEW if new else OLD}
        if new:
            params["_meta"] = {VERSION: NEW, "io.modelcontextprotocol/clientCapabilities": {}}
            send["Mcp-Method"] = method
            if method == "tools/call":
                send["Mcp-Name"] = params["name"]
        return self.post({"jsonrpc": "2.0", "id": 7, "method": method, "params": params}, send | (headers or {}))

    def call(self, tool, **args):
        """Use a tool: (its text, whether it failed). Its picture is kept."""
        status, _, answer = self.ask("tools/call", {"name": tool, "arguments": args})
        assert status == 200 and answer["id"] == 7, answer
        result = answer["result"]
        assert result["resultType"] == "complete"
        for part in result["content"]:
            if part["type"] == "image":
                assert part["mimeType"] == "image/png"
                self.picture = Picture(base64.b64decode(part["data"]))
        return result["content"][0]["text"], result["isError"]

    def do(self, tool, **args):
        """Use a tool that has to work; its text."""
        text, failed = self.call(tool, **args)
        assert not failed, f"{tool}: {text}"
        return text


def add(webde, name="Helper", **what):
    """Turn assistants on, and add one: (its id, its connection)."""
    from .server import PASSWORD
    reply = webde.request("PATCH", "/api/config", {"assistants": {"enabled": True, "wait_secs": 0}}, cookie=webde.owner)
    assert reply.status == 200, reply
    reply = webde.post("/api/assistants", {"name": name, "password": PASSWORD}, cookie=webde.owner)
    assert reply.status == 200, reply
    if what:
        assert webde.post(f"/api/assistants/{reply.body['id']}", what, cookie=webde.owner).status == 200
    return reply.body["id"], Mcp(webde, reply.body["key"])
