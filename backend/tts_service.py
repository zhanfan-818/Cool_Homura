"""GPT-SoVITS v2Pro TTS bridge for Cool_Homura.

Uses only stdlib + httpx. No model is loaded here: synthesis is delegated to the
local GPT-SoVITS HTTP API, and the 5 Wiki gold-standard Japanese reference clips
are resolved from ``emotion_refs``.
"""
from __future__ import annotations

import os
import re
from collections import OrderedDict
from pathlib import Path, PurePosixPath, PureWindowsPath
from typing import Any

import httpx

DEFAULT_TTS_URL = os.getenv("HOMURA_TTS_URL", "http://127.0.0.1:9880").rstrip("/")
DEFAULT_EMOTION_REFS_DIR = os.getenv(
    "HOMURA_EMOTION_REFS_DIR",
    str(Path(__file__).resolve().parents[1] / "local" / "emotion_refs"),
)
# Path of the reference clips *as seen by the GPT-SoVITS host*. Empty = same machine
# as this API (local desktop). The cloud gateway sets it to the owner's Windows path,
# because synthesis runs on the owner's PC through the SSH reverse tunnel.
DEFAULT_REF_AUDIO_BASE = os.getenv("HOMURA_TTS_REF_AUDIO_BASE", "").strip()
WEIGHT_INFO = {
    "gpt": "cool_homura_v2pro-e10.ckpt",
    "sovits": "cool_homura_v2pro_e8_s296.pth",
}

# 7 Live2D expressions -> 5 Wiki gold-standard Japanese reference emotions.
EXPRESSION_TO_REF_EMOTION: dict[str, str] = {
    "neutral": "neutral",
    "serious": "serious",
    "resolve": "serious",
    "silent": "silent",
    "uneasy": "silent",
    "look_away": "look_away",
    "soft": "soft",
}
REF_EMOTIONS = ("neutral", "serious", "silent", "look_away", "soft")
CACHE_LIMIT = 32

_ACTION_RE = re.compile(r"[（(][^（）()\r\n]{0,40}[）)]")
_ELLIPSIS_RE = re.compile(r"(?:…{2,}|\.{3,}|．{3,}|·{3,})")
_WHITESPACE_RE = re.compile(r"\s+")
_KANA_RE = re.compile(r"[\u3040-\u30ff]")
_LEADING_LABEL_RE = re.compile(r"^(?:翻译|译文|翻訳|Translation)\s*[:：]\s*", re.IGNORECASE)
_QUOTES_RE = re.compile(r"^[「『\"'`]+|[」』\"'`]+$")
_TRAILING_NOTE_RE = re.compile(r"[（(][^（）()]*[）)]\s*$")


class TTSUnavailableError(RuntimeError):
    """TTS backend, reference assets or returned audio is not usable."""


def resolve_ref_emotion(expression: str | None) -> str:
    """Map any (possibly unknown) Live2D expression to a reference emotion."""
    return EXPRESSION_TO_REF_EMOTION.get(expression or "", "neutral")


def clean_text_for_tts(text: str) -> str:
    """Strip stage directions, normalize ellipses and collapse whitespace."""
    cleaned = _ACTION_RE.sub("", text or "")
    cleaned = _ELLIPSIS_RE.sub("…", cleaned)
    return _WHITESPACE_RE.sub(" ", cleaned).strip()


def is_japanese_text(text: str) -> bool:
    """Any hiragana or katakana means the text is already Japanese."""
    return bool(_KANA_RE.search(text or ""))


# Zero-latency, in-character exact translations (5 identity greetings + common lines).
_COMMON_TO_JA: dict[str, str] = {
    "……你来了，小圆。今天没有什么不对劲吧？": "……来たのね、まどか。今日は何もおかしいことはない？",
    "……是你啊。有魔女的情报就说。": "……あなたね。魔女の情報があるなら教えて。",
    "……巴麻美前辈。找我有事？": "……巴マミ。何か用かしら？",
    "……美树沙耶香。有话就直说。": "……美樹さやか。言いたいことがあるなら言いなさい。",
    "……有事吗？": "……何か用？",
    "我在听。": "聞いてるわ。",
    "我在听": "聞いてるわ。",
    "……我在听。": "……聞いてるわ。",
    "嗯。": "うん。",
    "嗯": "うん。",
    "好。": "いいわ。",
    "我知道了。": "分かった。",
    "你好。": "こんにちは。",
    "你好": "こんにちは。",
    "谢谢。": "ありがとう。",
    "没事。": "大丈夫。",
    "说吧。": "言いなさい。",
    "别靠近。": "近づかないで。",
    "危险。": "危ないわ。離れていて。",
    "快跑。": "逃げて。",
    "为什么？": "なぜ？",
    "……": "……",
}
# Keys are stored in their cleaned form so "……" / "..." variants hit the same entry.
COMMON_TRANSLATIONS: dict[str, str] = {}
for _source, _ja in _COMMON_TO_JA.items():
    COMMON_TRANSLATIONS[clean_text_for_tts(_source)] = _ja
    COMMON_TRANSLATIONS[_source.strip()] = _ja
COMMON_TRANSLATIONS["...你来了，小圆。今天没有什么不对劲吧？"] = _COMMON_TO_JA["……你来了，小圆。今天没有什么不对劲吧？"]

_KEYWORD_JA_FALLBACKS: tuple[tuple[tuple[str, ...], str], ...] = (
    (("魔女", "结界", "危险", "警惕"), "……魔女の気配ね。離れていて。"),
    (("小圆", "鹿目圆"), "……まどかのことなら、私が守る。"),
    (("谢谢", "感谢"), "……礼は要らない。"),
    (("抱歉", "对不起"), "……詫びる必要はない。"),
)
DEFAULT_JA_FALLBACK = "……何か用？用がないなら、離れていて。"


def _extract_japanese(payload: Any) -> str:
    """Strip common translation boilerplate; return "" unless Japanese remains."""
    if not isinstance(payload, dict):
        return ""
    candidate = payload.get("text")
    if not isinstance(candidate, str):
        return ""
    candidate = _LEADING_LABEL_RE.sub("", candidate.strip())
    candidate = _QUOTES_RE.sub("", candidate).strip()
    candidate = _TRAILING_NOTE_RE.sub("", candidate).strip()
    candidate = _QUOTES_RE.sub("", candidate).strip()
    return candidate if candidate and is_japanese_text(candidate) else ""


def _fallback_ja(cleaned: str) -> str:
    for keywords, ja in _KEYWORD_JA_FALLBACKS:
        if any(keyword in cleaned for keyword in keywords):
            return ja
    return DEFAULT_JA_FALLBACK


async def translate_to_homura_ja(
    client: httpx.AsyncClient,
    text: str,
    qwen_base_url: str,
    demo_mode: bool = False,
) -> str:
    """Translate Chinese into coolHomura-style Japanese, never raising on failure."""
    cleaned = clean_text_for_tts(text)
    if not cleaned:
        return ""
    if is_japanese_text(cleaned):
        return cleaned
    exact = COMMON_TRANSLATIONS.get(cleaned)
    if exact:
        return exact
    if not demo_mode:
        try:
            response = await client.post(
                qwen_base_url.rstrip("/") + "/translate",
                json={"text": cleaned, "target_lang": "ja"},
                timeout=15.0,
            )
            if response.status_code == 200:
                translated = _extract_japanese(response.json())
                if translated:
                    return translated
        except (httpx.HTTPError, ValueError, TypeError, AttributeError, KeyError):
            pass
    return _fallback_ja(cleaned)


class HomuraTTSService:
    """Async TTS facade with a small in-memory LRU replay cache."""

    def __init__(
        self,
        tts_url: str | None = None,
        emotion_refs_dir: str | Path | None = None,
        cache_limit: int = CACHE_LIMIT,
        ref_audio_base: str | None = None,
    ) -> None:
        self.tts_url = (tts_url or DEFAULT_TTS_URL).rstrip("/")
        self.emotion_refs_dir = Path(emotion_refs_dir or DEFAULT_EMOTION_REFS_DIR)
        self.cache_limit = max(1, cache_limit)
        self.ref_audio_base = (DEFAULT_REF_AUDIO_BASE if ref_audio_base is None else ref_audio_base).strip()
        self._cache: OrderedDict[tuple[str, str, float], bytes] = OrderedDict()

    def ref_audio_path_for(self, ref_emotion: str, local_wav: Path) -> str:
        """Reference clip path to send to GPT-SoVITS (may live on another host)."""
        if not self.ref_audio_base:
            return str(local_wav.resolve())
        name = f"{ref_emotion}.wav"
        if "\\" in self.ref_audio_base or re.match(r"^[A-Za-z]:", self.ref_audio_base):
            return str(PureWindowsPath(self.ref_audio_base) / name)
        return str(PurePosixPath(self.ref_audio_base) / name)

    def clear_cache(self) -> None:
        self._cache.clear()

    async def check_ready(self, client: httpx.AsyncClient) -> dict[str, Any]:
        """Fast port probe plus reference-asset availability, with no GPU work.

        ``state`` is honest about *why* TTS is not usable:
        ``ready`` / ``offline`` (nothing listening — e.g. the owner's PC has not
        opened the voice tunnel) / ``not_ready`` (port reachable but GPT-SoVITS
        not answering yet) / ``missing_refs``.
        """
        ready = False
        state = "offline"
        try:
            response = await client.get(self.tts_url + "/openapi.json", timeout=2.5)
            ready = response.status_code == 200
            state = "ready" if ready else "not_ready"
        except (httpx.ConnectError, httpx.ConnectTimeout):
            state = "offline"
        except (httpx.HTTPError, ValueError, TypeError):
            state = "not_ready"
        if self.ref_audio_base:
            available = all(
                (self.emotion_refs_dir / f"{emotion}.txt").is_file() for emotion in REF_EMOTIONS
            )
        else:
            available = (self.emotion_refs_dir / "neutral.wav").is_file()
        if ready and not available:
            state = "missing_refs"
        return {
            "ready": ready,
            "available": available,
            "state": state,
            "url": self.tts_url,
            "weights": dict(WEIGHT_INFO),
            "emotions": list(REF_EMOTIONS),
        }

    async def synthesize(
        self,
        client: httpx.AsyncClient,
        *,
        text: str,
        expression: str = "neutral",
        speech_ja: str | None = None,
        speed: float = 1.0,
        qwen_base_url: str = "http://127.0.0.1:8000/v1",
        demo_mode: bool = False,
    ) -> dict[str, Any]:
        ref_emotion = resolve_ref_emotion(expression)
        ref_wav = self.emotion_refs_dir / f"{ref_emotion}.wav"
        if not self.ref_audio_base and not ref_wav.is_file():
            raise TTSUnavailableError(f"缺少参考音频: {ref_wav.name}")
        ref_txt = self.emotion_refs_dir / f"{ref_emotion}.txt"
        if self.ref_audio_base and not ref_txt.is_file():
            raise TTSUnavailableError(f"缺少参考台词: {ref_txt.name}")
        prompt_text = ref_txt.read_text(encoding="utf-8").strip() if ref_txt.is_file() else ""

        if speech_ja is not None and speech_ja.strip():
            speech_ja_final = clean_text_for_tts(speech_ja)
        else:
            speech_ja_final = await translate_to_homura_ja(client, text, qwen_base_url, demo_mode)
        if not speech_ja_final:
            raise ValueError("待合成文本为空")

        clamped_speed = min(1.6, max(0.6, float(speed)))
        key = (speech_ja_final, ref_emotion, round(clamped_speed, 2))
        cached = self._cache.get(key)
        if cached is not None:
            self._cache.move_to_end(key)
            return {"wav_bytes": cached, "speech_ja": speech_ja_final,
                    "ref_emotion": ref_emotion, "cached": True}

        payload = {
            "text": speech_ja_final,
            "text_lang": "ja",
            "ref_audio_path": self.ref_audio_path_for(ref_emotion, ref_wav),
            "prompt_text": prompt_text,
            "prompt_lang": "ja",
            "text_split_method": "cut5",
            "media_type": "wav",
            "top_k": 15,
            "top_p": 1.0,
            "temperature": 1.0,
            "speed_factor": clamped_speed,
            "repetition_penalty": 1.35,
            "parallel_infer": True,
        }
        max_reasonable_bytes = int(max(14.0, len(speech_ja_final) * 0.65) * 64000) + 44
        wav_bytes = b""
        for attempt in range(2):
            req_payload = payload if attempt == 0 else {**payload, "seed": 42 + len(speech_ja_final)}
            try:
                response = await client.post(self.tts_url + "/tts", json=req_payload, timeout=60.0)
            except httpx.HTTPError as exc:
                raise TTSUnavailableError(f"TTS 服务不可用: {exc}") from exc
            if response.status_code != 200:
                raise TTSUnavailableError(f"TTS 服务返回 HTTP {response.status_code}")
            wav_bytes = response.content
            if not (wav_bytes.startswith(b"RIFF") and len(wav_bytes) > 44):
                raise TTSUnavailableError("TTS 返回的音频内容无效")
            if len(wav_bytes) <= max_reasonable_bytes:
                break

        self._cache[key] = wav_bytes
        if len(self._cache) > self.cache_limit:
            self._cache.popitem(last=False)
        return {"wav_bytes": wav_bytes, "speech_ja": speech_ja_final,
                "ref_emotion": ref_emotion, "cached": False}
