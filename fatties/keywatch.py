"""Whether Claude accepts the server's API key, and telling people when it doesn't.

A refused key shows up two ways: the regular free check (listing one model,
which costs no tokens) and any estimate that Claude refuses. Either one moves
the state to "refused"; a later success moves it back to "ok". Each move sends
one alert, a refused key gets a reminder once a day, and photos that waited
for the key are retried when it works again.

The state lives in the settings table, so reminders keep their schedule
across restarts.
"""

from __future__ import annotations

import json
import logging
import shlex
import subprocess
import threading
import time
from collections.abc import Callable
from datetime import datetime, timezone
from typing import Any

from .store import Store

logger = logging.getLogger(__name__)

CHECK_SECONDS = 6 * 3600
REMINDER_SECONDS = 24 * 3600
ALERT_TIMEOUT_SECONDS = 30
_STATE = "claude_key"


def send_alert(command: str | None, text: str) -> bool:
    """Run the alert command with the text as its last argument, e.g. `hermes send --to telegram`."""
    if not command:
        logger.warning("No FATTIES_ALERT_COMMAND set; not sent: %s", text)
        return False
    try:
        done = subprocess.run([*shlex.split(command), text], capture_output=True, text=True,
                              timeout=ALERT_TIMEOUT_SECONDS, check=False)
    except (OSError, ValueError, subprocess.TimeoutExpired) as exc:
        logger.warning("Alert command failed (%s); not sent: %s", exc, text)
        return False
    if done.returncode != 0:
        logger.warning("Alert command exited %s: %s", done.returncode, (done.stderr or done.stdout).strip()[-300:])
        return False
    return True


class KeyWatch:
    def __init__(
        self,
        store: Store,
        check: Callable[[], bool | None],
        *,
        alert: Callable[[str], Any],
        waiting: Callable[[], int],
        retry_waiting: Callable[[], int],
        clock: Callable[[], float] = time.time,
    ):
        self.store = store
        self.check_key = check
        self.alert = alert
        self.waiting = waiting  # how many photos are waiting for the key
        self.retry_waiting = retry_waiting  # starts retrying them; returns how many
        self.clock = clock
        self.lock = threading.RLock()

    def state(self) -> dict[str, Any]:
        raw = self.store.setting(_STATE)
        return json.loads(raw) if raw else {"state": "ok"}

    def public_state(self) -> dict[str, Any]:
        state = self.state()
        since = state.get("since")
        return {
            "state": state["state"],
            "since": datetime.fromtimestamp(since, timezone.utc).isoformat(timespec="seconds") if since else None,
        }

    def check(self) -> bool | None:
        accepted = self.check_key()
        if accepted is None:
            logger.info("Claude key check was inconclusive")
        else:
            self.record(accepted)
        return accepted

    def record(self, accepted: bool) -> None:
        with self.lock:
            state, now = self.state(), self.clock()
            if accepted:
                if state["state"] == "refused":
                    self._save({"state": "ok"})
                    retried = self.retry_waiting()
                    waiting = f" Estimating the {retried} photo(s) that waited for it." if retried else ""
                    self.alert(f"Fatties: Claude accepts the API key again.{waiting}")
                return
            if state["state"] != "refused":
                self._save({"state": "refused", "since": now, "alerted": now})
                self.alert(
                    "Fatties: Claude refused the server's API key, so photo estimates are paused. "
                    "Photos still upload and wait under Pending. Put a new key in ANTHROPIC_API_KEY in "
                    "the server's .env and restart Fatties; waiting photos are then estimated automatically."
                )
            elif now - state.get("alerted", 0) >= REMINDER_SECONDS:
                self._save({**state, "alerted": now})
                since = datetime.fromtimestamp(state["since"]).strftime("%-d %b")
                self.alert(f"Fatties: the Claude API key is still refused (since {since}). "
                           f"{self.waiting()} photo(s) are waiting for a new key.")

    def _save(self, state: dict[str, Any]) -> None:
        self.store.set_setting(_STATE, json.dumps(state))

    def run_every(self, seconds: float, stop: threading.Event) -> None:
        """Check now, then every `seconds` until stop is set. Meant for a daemon thread."""
        while True:
            try:
                self.check()
            except Exception:
                logger.exception("Claude key check failed")
            if stop.wait(seconds):
                return
