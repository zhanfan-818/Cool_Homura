"""Status-classification, TTS guard and remote-tunnel toggle tests.

Zero real network: every upstream call goes through httpx.MockTransport, and
every SSH process is replaced by a FakeProc. Only stdlib + unittest + httpx +
fastapi.testclient are used.
"""
import asyncio
import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from backend.app import classify_upstream_exception, create_app
from backend.remote_tunnel import RemoteTunnelManager, _summarize_ssh_error
from backend.tts_service import HomuraTTSService

WAV = b"RIFF" + b"\0" * 60


def _raise_handler(exc_type):
    """MockTransport handler that always raises the given httpx exception."""
    def handler(request):
        raise exc_type("boom")
    return handler


class ClassifyUpstreamExceptionTests(unittest.TestCase):
    def test_01_connect_error_is_offline(self):
        self.assertEqual(classify_upstream_exception(httpx.ConnectError("boom")), "offline")

    def test_02_connect_timeout_is_offline(self):
        self.assertEqual(classify_upstream_exception(httpx.ConnectTimeout("boom")), "offline")

    def test_03_remote_protocol_error_is_not_ready(self):
        self.assertEqual(classify_upstream_exception(httpx.RemoteProtocolError("boom")), "not_ready")

    def test_04_read_timeout_is_not_ready(self):
        self.assertEqual(classify_upstream_exception(httpx.ReadTimeout("boom")), "not_ready")


class HealthUpstreamTests(unittest.TestCase):
    def _get_health(self, handler):
        transport = httpx.MockTransport(handler)
        app = create_app(demo=False, deployment="cloud", transport=transport)
        with TestClient(app) as client:
            return client.get("/api/health", params={"check_upstream": "true"})

    def test_05_connect_error_marks_upstream_offline(self):
        response = self._get_health(_raise_handler(httpx.ConnectError))
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertFalse(body["upstream_ok"])
        self.assertEqual(body["upstream_state"], "offline")
        self.assertEqual(body["deployment"], "cloud")
        self.assertTrue(body["upstream_checked"])

    def test_06_remote_protocol_error_marks_upstream_not_ready(self):
        body = self._get_health(_raise_handler(httpx.RemoteProtocolError)).json()
        self.assertFalse(body["upstream_ok"])
        self.assertEqual(body["upstream_state"], "not_ready")

    def test_07_ok_response_marks_upstream_ready(self):
        def handler(request):
            return httpx.Response(200, json={"status": "ok", "loaded": True})

        body = self._get_health(handler).json()
        self.assertTrue(body["upstream_ok"])
        self.assertEqual(body["upstream_state"], "ready")

    def test_ok_but_unloaded_or_mock_is_not_ready(self):
        for state in ({"loaded": False}, {"loaded": True, "mock": True}):
            with self.subTest(state=state):
                body = self._get_health(
                    lambda _: httpx.Response(200, json={"status": "ok", **state})
                ).json()
                self.assertEqual(body["upstream_state"], "not_ready")

    def test_08_503_response_marks_upstream_not_ready(self):
        body = self._get_health(lambda request: httpx.Response(503)).json()
        self.assertFalse(body["upstream_ok"])
        self.assertEqual(body["upstream_state"], "not_ready")


class ServiceCheckReadyTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.tmp.cleanup()

    def _check(self, handler, refs_dir):
        service = HomuraTTSService(
            tts_url="http://127.0.0.1:9880", emotion_refs_dir=str(refs_dir))
        transport = httpx.MockTransport(handler)

        async def run():
            async with httpx.AsyncClient(transport=transport) as client:
                return await service.check_ready(client)

        return asyncio.run(run())

    def test_09_connect_error_is_offline(self):
        status = self._check(_raise_handler(httpx.ConnectError), self.tmp.name)
        self.assertEqual(status["state"], "offline")
        self.assertFalse(status["ready"])

    def test_10_remote_protocol_error_is_not_ready(self):
        status = self._check(_raise_handler(httpx.RemoteProtocolError), self.tmp.name)
        self.assertEqual(status["state"], "not_ready")
        self.assertFalse(status["ready"])

    def test_11_ok_response_with_refs_is_ready(self):
        (Path(self.tmp.name) / "neutral.wav").write_bytes(WAV)
        status = self._check(lambda request: httpx.Response(200, json={"openapi": "3.0"}), self.tmp.name)
        self.assertEqual(status["state"], "ready")
        self.assertTrue(status["ready"])
        self.assertTrue(status["available"])

    def test_12_ok_response_without_refs_is_missing_refs(self):
        status = self._check(lambda request: httpx.Response(200, json={"openapi": "3.0"}), self.tmp.name)
        self.assertEqual(status["state"], "missing_refs")
        self.assertTrue(status["ready"])
        self.assertFalse(status["available"])


class RefAudioPathTests(unittest.TestCase):
    def test_13_empty_base_returns_local_absolute_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            wav = Path(tmp) / "neutral.wav"
            wav.write_bytes(WAV)
            service = HomuraTTSService(ref_audio_base="")
            self.assertEqual(service.ref_audio_path_for("neutral", wav), str(wav.resolve()))

    def test_14_windows_base_uses_windows_path(self):
        service = HomuraTTSService(ref_audio_base=r"E:\refs\emotion_refs")
        self.assertEqual(service.ref_audio_path_for("soft", Path("soft.wav")),
                         r"E:\refs\emotion_refs\soft.wav")

    def test_15_posix_base_uses_posix_path(self):
        service = HomuraTTSService(ref_audio_base="/srv/refs")
        self.assertEqual(service.ref_audio_path_for("soft", Path("soft.wav")),
                         "/srv/refs/soft.wav")


class FakeTTSService:
    def __init__(self):
        self.calls = []

    async def check_ready(self, client):
        return {"ready": True, "state": "ready"}

    async def synthesize(self, client, **kw):
        self.calls.append(kw)
        return {"wav_bytes": WAV, "speech_ja": "テスト",
                "ref_emotion": "neutral", "cached": False}


class CloudTtsAbuseGuardTests(unittest.TestCase):
    def test_16_cloud_rejects_arbitrary_text(self):
        fake = FakeTTSService()
        with TestClient(create_app(demo=True, deployment="cloud", tts_service=fake)) as client:
            response = client.post("/api/tts", json={"text": "随便一句不是她说的话"})
            self.assertEqual(response.status_code, 403)
            self.assertEqual(fake.calls, [])

    def test_17_cloud_accepts_own_reply_and_drops_client_speech_ja(self):
        fake = FakeTTSService()
        with TestClient(create_app(demo=True, deployment="cloud", tts_service=fake)) as client:
            reply = client.post("/api/chat", json={"message": "看向窗外"})
            self.assertEqual(reply.status_code, 200)
            text = reply.json()["text"]
            response = client.post("/api/tts", json={
                "text": text, "speech_ja": "任意日语テキスト"})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.content, WAV)
            self.assertEqual(len(fake.calls), 1)
            self.assertIsNone(fake.calls[0]["speech_ja"])

    def test_18_cloud_accepts_identity_greeting(self):
        fake = FakeTTSService()
        with TestClient(create_app(demo=True, deployment="cloud", tts_service=fake)) as client:
            response = client.post("/api/tts", json={"text": "……有事吗？"})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(len(fake.calls), 1)

    def test_19_local_preserves_client_speech_ja(self):
        fake = FakeTTSService()
        with TestClient(create_app(demo=True, deployment="local", tts_service=fake)) as client:
            response = client.post("/api/tts", json={
                "text": "随便一句不是她说的话", "speech_ja": "任意日语テキスト"})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(len(fake.calls), 1)
            self.assertEqual(fake.calls[0]["speech_ja"], "任意日语テキスト")


class FakeProc:
    def __init__(self, cmd, **kwargs):
        self.cmd = cmd
        self.code = None
        self.terminated = False

    def poll(self):
        return self.code

    def terminate(self):
        self.terminated = True
        self.code = 0

    def wait(self, timeout=None):
        return 0

    def kill(self):
        self.code = -9


class RemoteVoiceTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.log_dir = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def make_client(self, *, enabled_by_config=True):
        spawned = []

        def factory(cmd, **kwargs):
            proc = FakeProc(cmd, **kwargs)
            spawned.append(proc)
            return proc

        with patch.dict(os.environ, {"HOMURA_REMOTE_VOICE_DEFAULT": "1"}):
            support = RemoteTunnelManager(
                enabled_by_config=enabled_by_config, popen_factory=factory,
                connect_grace_sec=0.05, reconnect_delay_sec=0.1,
                log_dir=self.log_dir, local_port=8000, remote_port=28000)
            voice = RemoteTunnelManager(
                enabled_by_config=enabled_by_config, popen_factory=factory,
                connect_grace_sec=0.05, reconnect_delay_sec=0.1,
                log_dir=self.log_dir, local_port=9880, remote_port=29880,
                err_log_name="remote_tunnel_voice.err.log")
            app = create_app(demo=True, tunnel_manager=support,
                             voice_tunnel_manager=voice)
        return TestClient(app), spawned

    def test_20_initial_status(self):
        client, spawned = self.make_client()
        with client:
            body = client.get("/api/remote-voice").json()
            self.assertTrue(body["available"])
            self.assertTrue(body["wanted"])
            self.assertFalse(body["enabled"])
            self.assertFalse(body["support_enabled"])
        self.assertEqual(spawned, [])

    def test_21_voice_toggle_only_records_want_without_support(self):
        client, _ = self.make_client()
        with client:
            body = client.post("/api/remote-voice", json={"enabled": True}).json()
            self.assertFalse(body["enabled"])
            self.assertTrue(body["wanted"])
            self.assertFalse(body["support_enabled"])

    def test_22_support_on_auto_enables_voice(self):
        client, spawned = self.make_client()
        with client:
            client.post("/api/remote-voice", json={"enabled": True})
            support = client.post("/api/remote-support", json={"enabled": True}).json()
            self.assertTrue(support["enabled"])
            body = client.get("/api/remote-voice").json()
            self.assertTrue(body["enabled"])
            self.assertTrue(body["wanted"])
            self.assertTrue(body["support_enabled"])
            deadline = time.monotonic() + 2.0
            while len(spawned) < 2 and time.monotonic() < deadline:
                time.sleep(0.02)
            self.assertEqual(len(spawned), 2)

    def test_23_voice_off_survives_support_cycle(self):
        client, _ = self.make_client()
        with client:
            client.post("/api/remote-support", json={"enabled": True})
            off = client.post("/api/remote-voice", json={"enabled": False}).json()
            self.assertFalse(off["enabled"])
            self.assertFalse(off["wanted"])
            client.post("/api/remote-support", json={"enabled": False})
            client.post("/api/remote-support", json={"enabled": True})
            body = client.get("/api/remote-voice").json()
            self.assertFalse(body["enabled"])
            self.assertFalse(body["wanted"])
            self.assertTrue(body["support_enabled"])

    def test_24_support_off_disables_voice(self):
        client, _ = self.make_client()
        with client:
            client.post("/api/remote-support", json={"enabled": True})
            on = client.post("/api/remote-voice", json={"enabled": True}).json()
            self.assertTrue(on["enabled"])
            client.post("/api/remote-support", json={"enabled": False})
            body = client.get("/api/remote-voice").json()
            self.assertFalse(body["enabled"])
            self.assertFalse(body["support_enabled"])

    def test_25_both_unavailable_returns_403(self):
        client, spawned = self.make_client(enabled_by_config=False)
        with client:
            body = client.get("/api/remote-voice").json()
            self.assertFalse(body["available"])
            self.assertFalse(body["wanted"])
            response = client.post("/api/remote-voice", json={"enabled": True})
            self.assertEqual(response.status_code, 403)
        self.assertEqual(spawned, [])


class SshErrorSummaryTests(unittest.TestCase):
    def test_26_explicit_remote_port_in_message(self):
        self.assertIn("29880", _summarize_ssh_error(
            "remote port forwarding failed", 255, 29880))

    def test_27_default_remote_port_in_message(self):
        self.assertIn("28000", _summarize_ssh_error(
            "remote port forwarding failed", 255))


if __name__ == "__main__":
    unittest.main()
