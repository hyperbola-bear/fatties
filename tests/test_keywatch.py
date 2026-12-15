import shlex
import sys
import time
from types import SimpleNamespace

import anthropic
import httpx
import pytest
from fastapi.testclient import TestClient
from test_app import JPEG, PASSWORD, settings
from test_upgrade import MemoryPhotos, png

from fatties.analysis import KEY_REFUSED, AnalysisError, ClaudeAnalyzer, FakeAnalyzer, check_photo
from fatties.app import create_app, set_password
from fatties.keywatch import REMINDER_SECONDS, KeyWatch, send_alert
from fatties.store import Store


def refused():
    response = httpx.Response(401, request=httpx.Request("POST", "https://api.anthropic.com/v1/messages"))
    return anthropic.AuthenticationError("invalid x-api-key", response=response, body=None)


def client_raising(error):
    def fail(**_):
        raise error

    models = SimpleNamespace(list=fail)
    return SimpleNamespace(beta=SimpleNamespace(messages=SimpleNamespace(create=fail)),
                           with_options=lambda **_: SimpleNamespace(models=models))


def test_a_refused_key_is_told_apart_from_other_failures():
    with pytest.raises(AnalysisError) as caught:
        ClaudeAnalyzer("key", model="m", client=client_raising(refused())).analyze(
            check_photo("image/jpeg", JPEG), meal_type=None, note=None)
    assert caught.value.key_refused and not caught.value.retryable and str(caught.value) == KEY_REFUSED

    assert ClaudeAnalyzer("key", model="m", client=client_raising(refused())).check_key() is False
    offline = anthropic.APIConnectionError(request=httpx.Request("GET", "https://api.anthropic.com/v1/models"))
    assert ClaudeAnalyzer("key", model="m", client=client_raising(offline)).check_key() is None
    assert ClaudeAnalyzer(None, model="m").check_key() is False
    fine = SimpleNamespace(with_options=lambda **_: SimpleNamespace(models=SimpleNamespace(list=lambda **_: [])))
    assert ClaudeAnalyzer("key", model="m", client=fine).check_key() is True


def test_alerts_once_reminds_daily_and_reports_recovery(tmp_path):
    alerts, now, retried = [], [1_000_000.0], []
    watch = KeyWatch(Store(tmp_path / "db.sqlite"), lambda: None, alert=alerts.append, waiting=lambda: 3,
                     retry_waiting=lambda: retried.append(1) or 3, clock=lambda: now[0])
    assert watch.check() is None and watch.public_state() == {"state": "ok", "since": None}
    watch.record(False)
    watch.record(False)
    assert len(alerts) == 1 and "refused the server's API key" in alerts[0]
    assert watch.public_state()["state"] == "refused" and watch.public_state()["since"]
    now[0] += REMINDER_SECONDS
    watch.record(False)
    assert len(alerts) == 2 and "still refused" in alerts[1] and "3 photo(s) are waiting" in alerts[1]
    watch.record(True)
    watch.record(True)
    assert len(alerts) == 3 and "accepts the API key again" in alerts[2] and "3 photo(s)" in alerts[2]
    assert retried == [1] and watch.public_state()["state"] == "ok"
    # The state is in the database, so a restart keeps the reminder schedule.
    assert KeyWatch(watch.store, lambda: None, alert=alerts.append, waiting=lambda: 0,
                    retry_waiting=lambda: 0).public_state()["state"] == "ok"


def test_photos_that_waited_for_the_key_are_estimated_when_it_works_again(tmp_path):
    class RevokedKey(FakeAnalyzer):
        works = False

        def check_key(self):
            return self.works

        def analyze(self, photo, **kwargs):
            if not self.works:
                raise AnalysisError(KEY_REFUSED, key_refused=True)
            return super().analyze(photo, **kwargs)

    cfg = settings(tmp_path)
    store = Store(cfg.db_path)
    store.ensure_people(cfg.people)
    set_password(store, "Polar", PASSWORD)
    alerts, analyzer = [], RevokedKey()
    app = create_app(cfg, analyzer=analyzer, store=store, photo_storage=MemoryPhotos(), alert=alerts.append)
    client = TestClient(app)
    client.post("/api/login", json={"name": "Polar", "password": PASSWORD})
    assert client.get("/api/estimator").json()["state"] == "ok"

    for _ in range(2):
        assert client.post("/api/drafts", files={"photo": ("m.png", png(), "image/png")}).status_code == 202
    drafts = client.get("/api/drafts").json()
    assert [(d["status"], d["error"]) for d in drafts] == [("failed", KEY_REFUSED)] * 2
    assert client.get("/api/estimator").json()["state"] == "refused"
    assert len(alerts) == 1  # one alert, not one per photo

    analyzer.works = True
    assert app.state.keywatch.check() is True
    for _ in range(100):
        if all(d["status"] == "ready" for d in client.get("/api/drafts").json()):
            break
        time.sleep(0.02)
    assert [d["status"] for d in client.get("/api/drafts").json()] == ["ready", "ready"]
    assert client.get("/api/estimator").json()["state"] == "ok"
    assert len(alerts) == 2 and "Estimating the 2 photo(s)" in alerts[1]


def test_send_alert_runs_the_command_with_the_text(tmp_path):
    out = tmp_path / "alert.txt"
    script = f"import sys, pathlib; pathlib.Path({str(out)!r}).write_text(sys.argv[1])"
    assert send_alert(f"{shlex.quote(sys.executable)} -c {shlex.quote(script)}", "key refused")
    assert out.read_text() == "key refused"
    assert not send_alert(f"{shlex.quote(sys.executable)} -c 'raise SystemExit(3)'", "x")
    assert not send_alert("/nonexistent/hermes send", "x")
    assert not send_alert(None, "x")
