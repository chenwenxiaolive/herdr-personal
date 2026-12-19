"""Read quota on the selected machine. Only display fields go back to Herdr."""
import json
import math
import os
import shutil
import subprocess
import threading
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path


def executable(name):
    return shutil.which(name) or str(Path.home() / ".local/bin" / name)


def cli_json(name, *args):
    return json.loads(subprocess.check_output([executable(name), *args], timeout=15,
                                              stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL))


def window(label, used, reset):
    if not isinstance(used, (int, float)) or not math.isfinite(used) or not 0 <= used <= 100:
        raise ValueError("Invalid quota percentage")
    if isinstance(reset, str) and reset:
        reset = datetime.fromisoformat(reset.replace("Z", "+00:00")).timestamp()
    return {"label": label, "used": round(used), "reset": reset or None}


def codex():
    binary = executable("codex")
    env = os.environ.copy()
    # A managed standalone install keeps its active login beside packages/.
    managed = Path.home() / ".local/codex"
    if (managed / "packages") in Path(binary).resolve().parents:
        env.setdefault("CODEX_HOME", str(managed))
    proc = subprocess.Popen([binary, "app-server"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, text=True, env=env)

    def request(seq, method, params):
        proc.stdin.write(json.dumps({"id": seq, "method": method, "params": params}) + "\n")
        proc.stdin.flush()
        for line in proc.stdout:
            msg = json.loads(line)
            if msg.get("id") == seq:
                return msg["result"]
        raise ValueError("No response")

    timeout = threading.Timer(15, proc.kill)
    timeout.start()
    try:
        request(1, "initialize", {"clientInfo": {"name": "herdr_quota", "version": "1"}})
        limits = request(2, "account/rateLimits/read", {})["rateLimits"]
    finally:
        timeout.cancel()
        proc.stdin.close()
        try:
            proc.wait(timeout=1)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        proc.stdout.close()
    rows = []
    for key in ("primary", "secondary"):
        item = limits.get(key)
        if item and item.get("usedPercent") is not None:
            mins = item.get("windowDurationMins")
            label = {300: "5小时", 10080: "7天"}.get(mins, f"{mins}分钟" if mins else key)
            rows.append(window(label, item["usedPercent"], item.get("resetsAt")))
    return {"name": "Codex", "plan": limits.get("planType"), "rows": rows}


def antigravity():
    data = cli_json("agy", "usage", "--json")["command"]["data"]
    rows = []
    for group in data["groups"]:
        name = group["name"].removesuffix(" Models").removesuffix(" models").replace(" and ", "/")
        for item in group["buckets"]:
            fraction = item.get("remaining_fraction")
            if fraction is None:
                continue
            period = {"weekly": "7天", "5h": "5小时"}.get(item["window"], item["window"])
            rows.append(window(f"{name} {period}", (1 - fraction) * 100, item.get("reset_time")))
    return {"name": "Antigravity", "rows": rows}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def claude():
    status = cli_json("claude", "auth", "status")
    if not status.get("loggedIn") or status.get("authMethod") != "claude.ai":
        return {}
    directory = Path(status.get("configDirectory") or Path.home() / ".claude")
    # Use Claude Code's file-backed login on this machine only.
    auth = json.loads((directory / ".credentials.json").read_text())["claudeAiOauth"]
    req = urllib.request.Request("https://api.anthropic.com/api/oauth/usage", headers={
        "Authorization": "Bearer " + auth["accessToken"], "anthropic-beta": "oauth-2025-04-20",
    })
    with urllib.request.build_opener(NoRedirect).open(req, timeout=8) as response:
        usage = json.load(response)
    rows = []
    for key, label in (("five_hour", "5小时"), ("seven_day", "7天")):
        item = usage.get(key)
        if item and item.get("utilization") is not None:
            rows.append(window(label, item["utilization"], item.get("resets_at")))
    return {"name": "Claude", "plan": status.get("planTier") or status.get("subscriptionType"), "rows": rows}


def available(reader):
    try:
        return reader()
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
        return {}


if __name__ == "__main__":
    with ThreadPoolExecutor(max_workers=3) as pool:
        print(json.dumps([s for s in pool.map(available, (claude, codex, antigravity)) if s.get("rows")]))
