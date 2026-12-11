"""Initialization should not trigger a challenge request or repeated auth."""
from types import SimpleNamespace
import aaspas.proxy_server as proxy


def test_challenge_waits_for_active_doctor_session():
    now = [100.0]
    session = [{"status": "INITIALIZING", "initialization_remaining_seconds": 8.0}]
    get_calls = []
    post_calls = []
    originals = {"time": proxy.time, "jwt": proxy._jwt, "get": proxy._http_get, "post": proxy._http_post}
    try:
        proxy.time = SimpleNamespace(monotonic=lambda: now[0])
        proxy._jwt = "doctor-token"
        proxy._http_get = lambda url, token=None: (get_calls.append(url) or (200, session[0]))
        proxy._http_post = lambda *args, **kwargs: (post_calls.append(args[0]) or (200, {"challenge_id": "c1", "nonce": "n"}))

        assert proxy._request_challenge() is False
        assert not post_calls, "must not ask backend to issue a challenge during initialization"

        # Backoff is observed locally; it should not repeatedly query or authenticate.
        calls_after_first_attempt = len(get_calls)
        assert proxy._request_challenge() is False
        assert len(get_calls) == calls_after_first_attempt

        now[0] += 10
        session[0] = {"status": "ACTIVE", "initialization_remaining_seconds": 0}
        assert proxy._request_challenge() is True
        assert len(post_calls) == 1
    finally:
        proxy.time, proxy._jwt, proxy._http_get, proxy._http_post = originals.values()


if __name__ == "__main__":
    test_challenge_waits_for_active_doctor_session()
    print("PASS proxy initialization backoff")
