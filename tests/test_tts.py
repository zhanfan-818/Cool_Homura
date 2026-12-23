"""TTS bridge tests: zero GPU, zero external network (MockTransport only)."""
import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from urllib.parse import unquote

import httpx
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.tts_service import (
    EXPRESSION_TO_REF_EMOTION, DEFAULT_JA_FALLBACK, HomuraTTSService,
    TTSUnavailableError, clean_text_for_tts, is_japanese_text,
    resolve_ref_emotion, translate_to_homura_ja,
)

TTS_URL = "http://127.0.0.1:9880"
QWEN_URL = "http://127.0.0.1:8000/v1"
WAV = b"RIFF" + b"\x00" * 128
REF_EMOTIONS = ("neutral", "serious", "silent", "look_away", "soft")
GREETINGS = (
    "……你来了，小圆。今天没有什么不对劲吧？",
    "……是你啊。有魔女的情报就说。",
    "……巴麻美前辈。找我有事？",
    "……美树沙耶香。有话就直说。",
    "……有事吗？",
)


def make_refs(root: str | Path) -> Path:
    root = Path(root)
    root.mkdir(parents=True, exist_ok=True)
    for emotion in REF_EMOTIONS:
        (root / f"{emotion}.wav").write_bytes(WAV)
        (root / f"{emotion}.txt").write_text(f"{emotion} 参考音频", encoding="utf-8")
    return root


def empty_state() -> dict:
    return {"translate": [], "tts": [], "probe": []}


def make_handler(state: dict, *, translate_text: str = "……承知した。",
                 openapi_ok: bool = True, tts_ok: bool = True):
    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.endswith("/translate"):
            state["translate"].append(json.loads(request.content))
            return httpx.Response(200, json={"text": translate_text})
        if path.endswith("/openapi.json"):
            state["probe"].append(str(request.url))
            return httpx.Response(200, json={"openapi": "3.0"}) if openapi_ok else httpx.Response(503)
        if path.endswith("/tts"):
            state["tts"].append(json.loads(request.content))
            return httpx.Response(200, content=WAV) if tts_ok else httpx.Response(500)
        raise AssertionError(f"unexpected request: {request.url}")
    return handler


class ServiceTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.refs = make_refs(self.tmp.name)
        self.service = HomuraTTSService(tts_url=TTS_URL, emotion_refs_dir=str(self.refs))

    def tearDown(self):
        self.tmp.cleanup()

    def test_seven_expressions_map_to_five_reference_emotions(self):
        self.assertEqual(EXPRESSION_TO_REF_EMOTION, {
            "neutral": "neutral", "serious": "serious", "resolve": "serious",
            "silent": "silent", "uneasy": "silent", "look_away": "look_away", "soft": "soft",
        })
        self.assertEqual(set(EXPRESSION_TO_REF_EMOTION.values()), set(REF_EMOTIONS))
        for expression, emotion in EXPRESSION_TO_REF_EMOTION.items():
            with self.subTest(expression=expression):
                self.assertEqual(resolve_ref_emotion(expression), emotion)
        for unknown in ("happy", "", "NEUTRAL", None):
            with self.subTest(unknown=unknown):
                self.assertEqual(resolve_ref_emotion(unknown), "neutral")

    def test_clean_text_strips_actions_compacts_space_and_normalizes_ellipsis(self):
        self.assertEqual(clean_text_for_tts("（沉默）……我在  听。"), "…我在 听。")
        self.assertEqual(clean_text_for_tts("(移开视线)没事。"), "没事。")
        self.assertEqual(clean_text_for_tts("（凝视）嗯......好。"), "嗯…好。")
        self.assertEqual(clean_text_for_tts("  （沉默） \n  好的\t呀  "), "好的 呀")
        self.assertEqual(clean_text_for_tts(""), "")

    def test_japanese_text_is_detected_and_passed_through_without_upstream(self):
        def handler(_request):
            self.fail("Japanese text must be passed through without translation")

        async def run():
            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
                self.assertTrue(is_japanese_text("（沉默）そうですね。"))
                self.assertFalse(is_japanese_text("我在听。"))
                self.assertEqual(await translate_to_homura_ja(
                    client, "（沉默）……そうですね。", QWEN_URL), "…そうですね。")
                self.assertEqual(await translate_to_homura_ja(client, "", QWEN_URL), "")

        asyncio.run(run())

    def test_five_identity_greetings_hit_builtin_map_with_zero_latency(self):
        def handler(_request):
            self.fail("Built-in greetings must not contact the translation upstream")

        async def run():
            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
                for greeting in GREETINGS:
                    with self.subTest(greeting=greeting):
                        ja = await translate_to_homura_ja(client, greeting, QWEN_URL)
                        self.assertTrue(is_japanese_text(ja), ja)
                        self.assertNotEqual(ja, greeting)

        asyncio.run(run())

    def test_translation_calls_local_qwen_translate_endpoint(self):
        state = empty_state()
        source = "今天天气不错，我们去散步吧。"

        async def run():
            async with httpx.AsyncClient(
                    transport=httpx.MockTransport(make_handler(state))) as client:
                return await translate_to_homura_ja(client, source, QWEN_URL)

        ja = asyncio.run(run())
        self.assertEqual(ja, "……承知した。")
        self.assertEqual(len(state["translate"]), 1)
        self.assertEqual(state["translate"][0], {"text": source, "target_lang": "ja"})
        self.assertEqual(len(state["tts"]), 0)

    def test_translation_failure_and_demo_mode_fall_back_without_raising(self):
        def broken(_request):
            raise httpx.ConnectError("offline")

        async def run():
            async with httpx.AsyncClient(transport=httpx.MockTransport(broken)) as client:
                failed = await translate_to_homura_ja(client, "随机的一句话。", QWEN_URL)
                demo = await translate_to_homura_ja(client, "随机的一句话。", QWEN_URL, demo_mode=True)
            return failed, demo

        failed, demo = asyncio.run(run())
        self.assertEqual((failed, demo), (DEFAULT_JA_FALLBACK, DEFAULT_JA_FALLBACK))
        self.assertTrue(is_japanese_text(failed))

    def test_lru_cache_evicts_oldest_after_32_entries(self):
        state = empty_state()

        async def run():
            async with httpx.AsyncClient(
                    transport=httpx.MockTransport(make_handler(state))) as client:
                for index in range(33):
                    await self.service.synthesize(
                        client, text="unused", speech_ja=f"台詞{index}。", expression="neutral")
                await self.service.synthesize(
                    client, text="unused", speech_ja="台詞0。", expression="neutral")

        asyncio.run(run())
        self.assertEqual(len(state["tts"]), 34)
        self.assertEqual(len(self.service._cache), 32)
        self.assertNotIn(("台詞1。", "neutral", 1.0), self.service._cache)

    def test_missing_reference_audio_raises_unavailable(self):
        (self.refs / "neutral.wav").unlink()

        def handler(_request):
            self.fail("No HTTP request should be made when the reference is missing")

        async def run():
            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
                await self.service.synthesize(client, text="你好", speech_ja="こんにちは。")

        with self.assertRaises(TTSUnavailableError):
            asyncio.run(run())


class ApiTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.refs = make_refs(self.tmp.name)
        self.service = HomuraTTSService(tts_url=TTS_URL, emotion_refs_dir=str(self.refs))

    def tearDown(self):
        self.tmp.cleanup()

    def client(self, state, **kwargs):
        app = create_app(
            demo=kwargs.pop("demo", True),
            transport=httpx.MockTransport(make_handler(state, **kwargs)),
            tts_service=self.service,
        )
        return TestClient(app)

    def test_health_does_not_probe_tts(self):
        state = empty_state()
        with self.client(state) as client:
            response = client.get("/api/health")
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()["source"], "demo")
        self.assertEqual((state["probe"], state["tts"], state["translate"]), ([], [], []))

    def test_status_reports_ready_and_reference_availability(self):
        state = empty_state()
        with self.client(state, demo=False) as client:
            response = client.get("/api/tts/status")
            self.assertEqual(response.status_code, 200)
            body = response.json()
            self.assertTrue(body["ready"])
            self.assertTrue(body["available"])
            self.assertEqual(body["url"], TTS_URL)
            self.assertEqual(body["emotions"], list(REF_EMOTIONS))
            self.assertIn("gpt", body["weights"])
        self.assertEqual(len(state["probe"]), 1)
        self.assertTrue(state["probe"][0].endswith("/openapi.json"))

        (self.refs / "neutral.wav").unlink()
        with self.client(empty_state()) as client:
            body2 = client.get("/api/tts/status").json()
            self.assertTrue(body2["ready"])
            self.assertFalse(body2["available"])

    def test_post_tts_returns_wav_with_headers_and_full_payload(self):
        state = empty_state()
        with self.client(state) as client:
            response = client.post("/api/tts", json={
                "text": "你好", "speech_ja": "こんにちは世界。", "expression": "resolve", "speed": 1.2})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.content, WAV)
        self.assertEqual(response.headers["content-type"], "audio/wav")
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(unquote(response.headers["x-homura-speech-ja"]), "こんにちは世界。")
        self.assertEqual(response.headers["x-homura-tts-emotion"], "serious")
        self.assertEqual(response.headers["x-homura-tts-cached"], "0")
        self.assertEqual(len(state["tts"]), 1)
        payload = state["tts"][0]
        self.assertEqual(payload["text"], "こんにちは世界。")
        self.assertEqual(payload["text_lang"], "ja")
        self.assertEqual(payload["prompt_lang"], "ja")
        self.assertEqual(payload["prompt_text"], "serious 参考音频")
        self.assertEqual(payload["ref_audio_path"], str((self.refs / "serious.wav").resolve()))
        self.assertEqual(payload["text_split_method"], "cut5")
        self.assertEqual(payload["media_type"], "wav")
        self.assertEqual((payload["top_k"], payload["top_p"], payload["temperature"]), (15, 1.0, 1.0))
        self.assertEqual((payload["speed_factor"], payload["repetition_penalty"]), (1.2, 1.35))
        self.assertIs(payload["parallel_infer"], True)

    def test_repeated_post_hits_lru_cache(self):
        state = empty_state()
        payload = {"text": "你好", "speech_ja": "また会ったね。", "expression": "silent"}
        with self.client(state) as client:
            first = client.post("/api/tts", json=payload)
            second = client.post("/api/tts", json=payload)
        self.assertEqual(first.headers["x-homura-tts-cached"], "0")
        self.assertEqual(second.headers["x-homura-tts-cached"], "1")
        self.assertEqual(second.content, first.content)
        self.assertEqual(len(state["tts"]), 1)

    def test_chinese_text_is_translated_before_synthesis(self):
        state = empty_state()
        with self.client(state, demo=False) as client:
            response = client.post("/api/tts", json={"text": "今天天气不错，我们去散步吧。"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(unquote(response.headers["x-homura-speech-ja"]), "……承知した。")
        self.assertEqual(len(state["translate"]), 1)
        self.assertEqual(state["tts"][0]["text"], "……承知した。")

    def test_post_validation_errors_return_422(self):
        state = empty_state()
        with self.client(state) as client:
            for payload in (
                {"text": "   "},
                {"text": "你好", "speed": 2.0},
                {"text": "你好", "speed": 0.5},
                {"text": "你好" * 600},
                {"text": "你好", "speech_ja": "（沉默）"},
                {},
            ):
                with self.subTest(payload=str(payload)[:40]):
                    self.assertEqual(client.post("/api/tts", json=payload).status_code, 422)
        self.assertEqual((state["tts"], state["translate"]), ([], []))

    def test_post_returns_503_when_tts_unavailable(self):
        (self.refs / "neutral.wav").unlink()
        with self.client(empty_state()) as client:
            self.assertEqual(client.post("/api/tts", json={"text": "你好"}).status_code, 503)

        make_refs(self.tmp.name)
        self.service.clear_cache()
        state = empty_state()
        with self.client(state, tts_ok=False) as client:
            response = client.post("/api/tts", json={"text": "你好", "speech_ja": "こんにちは。"})
            self.assertEqual(response.status_code, 503)
            self.assertIn("TTS", response.text)


if __name__ == "__main__":
    unittest.main()
