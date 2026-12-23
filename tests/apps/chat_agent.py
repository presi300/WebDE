#!/usr/bin/env python3
"""A stand-in for an agent program the chat talks to (src/server/chat/): the
Agent Client Protocol over stdin and stdout, without any AI behind it.

What it's told decides what it does: "say X", "run" (asks for permission), "tool NAME
JSON" (one of WebDE's, over MCP), "wait" (until it's cancelled), "hang" (even
then), "die", "echo" (what it was sent).

    chat_agent.py FILE [--no-tools] [--logged-out] [--system-prompt] [--resume | --load]

FILE: where it keeps which sessions it had, and writes what it was asked.
"""

import json
import os
import sys
import threading
import time
import urllib.request

path, flags = sys.argv[1], sys.argv[2:]
waiting, cancelled, sessions, lock = {}, set(), {}, threading.Lock()
asked = 0


def note(what):
    with open(path, "a") as f:
        f.write(json.dumps(what) + "\n")


def send(msg):
    with lock:
        sys.stdout.write(json.dumps({"jsonrpc": "2.0", **msg}) + "\n")
        sys.stdout.flush()


def update(session, kind, /, **what):
    send({"method": "session/update", "params": {"sessionId": session, "update": {"sessionUpdate": kind, **what}}})


def say(session, text, message="m1"):
    update(session, "agent_message_chunk", messageId=message, content={"type": "text", "text": text})


def ask(method, params):
    global asked
    asked += 1
    answer = waiting[asked] = {"done": threading.Event()}
    send({"id": asked, "method": method, "params": params})
    answer["done"].wait()
    return answer["result"]


def permission(session, call, options=("allow_once", "allow_always", "reject_once")):
    names = {"allow_once": "Yes", "allow_always": "Yes, and don't ask again for this", "reject_once": "No"}
    outcome = ask("session/request_permission", {
        "sessionId": session, "toolCall": call, "options": [{"optionId": f"o-{k}", "name": names[k], "kind": k} for k in options]})["outcome"]
    return outcome.get("optionId", outcome["outcome"])


def use(server, tool, args):
    """One of WebDE's tools: its answer's text."""
    headers = {h["name"]: h["value"] for h in server["headers"]} | {"Content-Type": "application/json", "MCP-Protocol-Version": "2025-11-25"}
    body = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": tool, "arguments": args}}
    try:
        with urllib.request.urlopen(urllib.request.Request(server["url"], json.dumps(body).encode(), headers), timeout=80) as reply:
            return json.load(reply)["result"]["content"][0]["text"]
    except OSError as e:
        return f"failed: {e}"


def turn(id, params):
    session, blocks = params["sessionId"], [b["text"] for b in params["prompt"]]
    word, _, rest = blocks[-1].partition(" ")
    reason = "end_turn"
    if word == "say":
        update(session, "agent_thought_chunk", content={"type": "text", "text": "hm"})
        for part in rest.split("|"):
            say(session, part)
    elif word == "echo":
        say(session, json.dumps(blocks))
    elif word == "run":
        call = {"toolCallId": "c1", "title": "Tidy up", "kind": "execute", "rawInput": {"command": "rm -r old"}}
        update(session, "tool_call", status="pending", **call)
        chosen = permission(session, call)
        update(session, "tool_call_update", toolCallId="c1", status="completed" if "allow" in chosen else "failed")
        say(session, chosen)
        reason = "cancelled" if chosen == "cancelled" else reason
    elif word == "tool":
        tool, _, args = rest.partition(" ")
        args = json.loads(args or "{}")
        call = {"toolCallId": f"t{time.monotonic()}", "title": f"mcp__webde__{tool}", "kind": "other", "rawInput": args}
        update(session, "tool_call", status="pending", **call)
        chosen = permission(session, call)
        say(session, f"{chosen}: " + (use(sessions[session][0], tool, args) if "allow" in chosen else ""))
    elif word in ("wait", "hang"):
        say(session, "working")
        while session not in cancelled or word == "hang":
            time.sleep(0.02)
        cancelled.discard(session)
        reason = "cancelled"
    elif word == "die":
        print("out of luck", file=sys.stderr, flush=True)
        os._exit(1)
    send({"id": id, "result": {"stopReason": reason}})


def answer(id, method, params):
    if method == "initialize":
        can = {"mcpCapabilities": {"http": "--no-tools" not in flags}, "loadSession": "--load" in flags}
        can["sessionCapabilities"] = {name: {} for name, flag in (("resume", "--resume"), ("systemPrompt", "--system-prompt")) if flag in flags}
        return send({"id": id, "result": {"protocolVersion": 1, "agentCapabilities": can, "authMethods": []}})
    if method == "session/prompt":
        return threading.Thread(target=turn, args=(id, params), daemon=True).start()
    note({"method": method, "cwd": params.get("cwd"), "sessionId": params.get("sessionId"), "systemPrompt": params.get("systemPrompt")})
    if "--logged-out" in flags:
        return send({"id": id, "error": {"code": -32000, "message": "Authentication required"}})
    session = params.get("sessionId") or f"s{os.getpid()}-{len(sessions)}"
    if method == "session/new":
        note({"had": session})
    elif not any(json.loads(line).get("had") == session for line in open(path)):
        return send({"id": id, "error": {"code": -32002, "message": "Resource not found"}})
    sessions[session] = params["mcpServers"]
    if method == "session/load":
        say(session, "what was said before")
    send({"id": id, "result": {"sessionId": session} if method == "session/new" else {}})


# (Some programs greet where only messages belong.)
print("chat agent 1.0", flush=True)
for line in sys.stdin:
    msg = json.loads(line)
    if msg.get("method") == "session/cancel":
        cancelled.add(msg["params"]["sessionId"])
    elif "method" in msg:
        answer(msg["id"], msg["method"], msg["params"])
    else:
        waiting[msg["id"]]["result"] = msg["result"]
        waiting[msg["id"]]["done"].set()
