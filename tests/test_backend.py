import json
import unittest
from pathlib import Path

import httpx
from fastapi.testclient import TestClient
from pydantic import ValidationError
from backend.app import (ALIASES, ChatResponse, DEFAULT_IDENTITY, GazeTarget, HistoryMessage,
                         IDENTITY_PROFILES, OOC_FALLBACKS, PerformanceScript, REPEAT_FALLBACKS,
                         SYSTEM_PROMPT, analyze_dialogue_performance, build_chat_messages,
                         build_patience_state_note, build_system_prompt, count_user_repeats,
                         create_app, demo_reply, is_ooc_reply, is_overly_patient_stranger_reply,
                         is_repetitive_reply, parse_actions)
from backend.qwen_server import BASE_SYSTEM_PROMPT, build_messages, trim_history_for_budget


class MessageTests(unittest.TestCase):
    def test_build_messages_with_incoming_system(self):
        incoming = [{"role": "system", "content": "client context"},
                    {"role": "user", "content": "hello"},
                    {"role": "assistant", "content": "hi"},
                    {"role": "user", "content": "again"}]
        result = build_messages(incoming, "base", "allowed actions")
        self.assertEqual(result[0]["role"], "system")
        self.assertEqual(result[0]["content"], "base\nclient context\nallowed actions")
        self.assertEqual(result[1:], incoming[1:])
        self.assertEqual(incoming[0]["content"], "client context")

    def test_build_messages_without_system(self):
        result = build_messages([{"role": "user", "content": "hello"}], "base", "actions")
        self.assertEqual(result, [{"role": "system", "content": "base\nactions"},
                                  {"role": "user", "content": "hello"}])

    def test_trim_history_drops_oldest_pair(self):
        class Tokenizer:
            def __call__(self, prompt, add_special_tokens=False):
                return {"input_ids": list(prompt)}

        def render(_tokenizer, messages, generation=False):
            self.assertTrue(generation)
            return "".join(item["content"] for item in messages)

        messages = [{"role": "system", "content": "s"},
                    {"role": "user", "content": "aaaa"},
                    {"role": "assistant", "content": "bbbb"},
                    {"role": "user", "content": "cc"}]
        trimmed = trim_history_for_budget(Tokenizer(), messages, render, 6, 2)
        self.assertEqual(trimmed, [messages[0], messages[-1]])
        self.assertEqual(len(messages), 4)

    def test_trim_history_rejects_oversized_latest_message(self):
        class Tokenizer:
            def __call__(self, prompt, add_special_tokens=False):
                return {"input_ids": list(prompt)}

        with self.assertRaises(ValueError):
            trim_history_for_budget(
                Tokenizer(), [{"role": "system", "content": "base"},
                              {"role": "user", "content": "long message"}],
                lambda _tokenizer, messages, generation=False:
                    "".join(item["content"] for item in messages), 8, 2)


class ParserTests(unittest.TestCase):
    def test_fullwidth_and_ascii(self):
        self.assertEqual(parse_actions("（沉默片刻）……"), ("……", "silent", ["沉默片刻"]))
        self.assertEqual(parse_actions("(移开视线)没事。"), ("没事。", "look_away", ["移开视线"]))

    def test_last_known_wins_and_all_removed(self):
        self.assertEqual(parse_actions("（沉默）我知道。（警惕）"),
                         ("我知道。", "serious", ["沉默", "警惕"]))

    def test_unknown_nested_mismatch_are_retained(self):
        for text in ["（挥手）你好", "（（沉默））", "（沉默)", "（我想（沉默）一下）", "（沉默", "普通（注释）"]:
            self.assertEqual(parse_actions(text), (text, "neutral", []))

    def test_no_semantic_guessing(self):
        self.assertEqual(parse_actions("这里很危险。"), ("这里很危险。", "neutral", []))

    def test_extended_lora_stage_cues_preserve_text_and_map_expression(self):
        self.assertEqual(
            parse_actions("（警觉地环顾四周）……嗯。"),
            ("（警觉地环顾四周）……嗯。", "serious", ["警觉地环顾四周"]),
        )
        self.assertEqual(
            parse_actions("（垂下眼帘）没什么。"),
            ("（垂下眼帘）没什么。", "silent", ["垂下眼帘"]),
        )
        self.assertEqual(
            parse_actions("（望向窗外）雨停了。"),
            ("（望向窗外）雨停了。", "look_away", ["望向窗外"]),
        )
        self.assertEqual(
            parse_actions("（微微点头）明白了。"),
            ("（微微点头）明白了。", "neutral", ["微微点头"]),
        )
        self.assertEqual(
            parse_actions("（略一迟疑）没什么特别的事……"),
            ("（略一迟疑）没什么特别的事……", "silent", ["略一迟疑"]),
        )


def beat(at_ratio=0.0, **overrides):
    data = {"at_ratio": at_ratio, "gesture": "nod", "expression": None, "gaze": None,
            "intensity": 0.5, "label": "轻点头"}
    data.update(overrides)
    return data


def script(**overrides):
    data = {"mood": "calm", "intensity": 0.5, "user_reaction": "attentive", "breath_rate": 1.0,
            "speech_cadence": "measured", "end_pose": "neutral", "beats": [beat()]}
    data.update(overrides)
    return data


class PerformanceSchemaTests(unittest.TestCase):
    def test_boundaries_are_inclusive(self):
        script(intensity=0.0, breath_rate=0.75, beats=[beat(
            0.0, intensity=0.2, label="点头", gaze={"x": -1.0, "y": 1.0}, expression="serious")])
        script(intensity=1.0, breath_rate=1.35, beats=[beat(
            1.0, intensity=1.0, label="轻轻点头示意", gaze={"x": 1.0, "y": -1.0}, expression=None)] * 4)
        self.assertEqual(len(GazeTarget(x=0.25, y=-0.25).model_dump()), 2)

    def test_out_of_range_values_are_rejected(self):
        invalid = [
            script(mood="angry"), script(user_reaction="angry"), script(speech_cadence="fast"),
            script(end_pose="warp"), script(intensity=-0.01), script(intensity=1.01),
            script(breath_rate=0.74), script(breath_rate=1.36), script(beats=[]),
            script(beats=[beat()] * 5),
            script(beats=[beat(-0.01)]), script(beats=[beat(1.01)]),
            script(beats=[beat(gesture="jump")]), script(beats=[beat(expression="smile")]),
            script(beats=[beat(intensity=0.19)]), script(beats=[beat(intensity=1.01)]),
            script(beats=[beat(label="头")]), script(beats=[beat(label="一个非常长的标签")]),
            script(beats=[beat(gaze={"x": 1.01, "y": 0.0})]), script(beats=[beat(gaze={"x": 0.0, "y": -1.01})]),
            script(beats=[beat(gaze={"x": 0.0})]),
        ]
        for data in invalid:
            with self.subTest(data=data), self.assertRaises(ValidationError):
                PerformanceScript(**data)

    def test_chat_response_requires_performance(self):
        base = {"request_id": "id", "text": "好的", "expression": "neutral",
                "expression_duration_ms": 0, "actions": [], "source": "demo"}
        with self.assertRaises(ValidationError):
            ChatResponse(**base)
        self.assertIsInstance(ChatResponse(**base, performance=script()).performance, PerformanceScript)


class PerformanceTests(unittest.TestCase):
    def direct(self, user_message, raw_reply):
        text, expression, actions = parse_actions(raw_reply)
        return analyze_dialogue_performance(user_message, raw_reply, text, expression, actions)

    def assertOrdered(self, result):
        ratios = [item.at_ratio for item in result.beats]
        self.assertEqual(ratios, sorted(ratios))
        self.assertEqual(len(set(ratios)), len(ratios))
        return ratios

    def test_alert_stage_cue_chains_scan_and_lean_in(self):
        raw = "（警觉地环顾四周）这里很危险，退后！"
        result = self.direct("前面好像有异常", raw)
        gestures = [item.gesture for item in result.beats]
        self.assertIn("scan", gestures)
        self.assertIn("lean_in", gestures)
        self.assertLess(gestures.index("scan"), gestures.index("lean_in"))
        self.assertEqual((result.mood, result.user_reaction, result.end_pose), ("alert", "alert_glance", "alert_hold"))
        self.assertGreater(result.breath_rate, 1.0)
        self.assertEqual(result.speech_cadence, "crisp")
        self.assertGreaterEqual(result.intensity, 0.8)
        self.assertEqual((result.beats[0].label, result.beats[0].gaze.x, result.beats[0].expression),
                         ("警觉环顾", -0.65, "serious"))
        self.assertOrdered(result)

    def test_lowered_eyes_and_silence_slow_the_breath(self):
        result = self.direct("我有点累了", "（垂下眼帘）……嗯，安静待一会儿吧。")
        self.assertIn(result.mood, ("pensive", "soft"))
        self.assertEqual(result.user_reaction, "soft_listen")
        self.assertTrue({"sigh", "blink_slow"} & {item.gesture for item in result.beats})
        self.assertNotIn("scan", {item.gesture for item in result.beats})
        self.assertLessEqual(result.breath_rate, 0.9)
        self.assertEqual((result.speech_cadence, result.end_pose), ("slow", "settle_sigh"))
        self.assertOrdered(result)

    def test_negation_shakes_head_with_guarded_mood(self):
        result = self.direct("让我来处理吧", "不要靠近，这不是你能处理的事。")
        self.assertIn("shake", [item.gesture for item in result.beats])
        self.assertEqual((result.mood, result.end_pose), ("guarded", "neutral"))
        self.assertGreaterEqual(result.breath_rate, 1.0)
        ratios = self.assertOrdered(result)
        self.assertLessEqual(ratios[0], 0.1)
        shake = next(item for item in result.beats if item.gesture == "shake")
        self.assertEqual((shake.label, shake.expression), ("轻摇头", "serious"))

    def test_plain_text_still_gets_opening_and_closing_beats(self):
        result = self.direct("可以开始了", "我明白了。继续吧。")
        ratios = self.assertOrdered(result)
        self.assertGreaterEqual(len(result.beats), 2)
        self.assertLessEqual(ratios[0], 0.18)
        self.assertEqual(ratios[-1], 1.0)
        self.assertEqual(result.beats[0].gesture, "nod")
        self.assertGreater(result.beats[-1].intensity, result.beats[0].intensity)
        self.assertEqual(result.mood, "calm")

        keyword_free = self.direct("可以开始了", "好的。收到。")
        self.assertEqual([(item.at_ratio, item.gesture, item.label) for item in keyword_free.beats],
                         [(0.0, "nod", "轻颔回应"), (1.0, "nod", "轻颔落定")])

    def test_user_message_sets_reaction_and_opener(self):
        alarm = self.direct("有魔女！快跑！", "听到了。先退后。")
        self.assertEqual((alarm.user_reaction, alarm.mood, alarm.end_pose), ("alert_glance", "alert", "alert_hold"))
        self.assertEqual([item.label for item in alarm.beats], ["警觉侧目", "凝神戒备"])
        self.assertEqual((alarm.beats[0].at_ratio, alarm.beats[0].expression), (0.0, "serious"))

        tired = self.direct("我好累，想哭", "……那个，也许吧……")
        self.assertEqual((tired.user_reaction, tired.mood), ("soft_listen", "soft"))
        self.assertEqual((tired.speech_cadence, tired.end_pose), ("hesitant", "settle_sigh"))
        soothed = self.direct("我好累，想哭", "那就休息吧。")
        self.assertEqual((soothed.beats[0].at_ratio, soothed.beats[0].label), (0.0, "倾听微倾"))

        probing = self.direct("你到底是谁？为什么骗我", "这件事你不需要知道。")
        self.assertEqual((probing.user_reaction, probing.beats[0].label), ("wary", "审视打量"))

        neutral = self.direct("今天天气不错", "嗯，确实。")
        self.assertEqual(neutral.user_reaction, "attentive")

    def test_glance_question_and_resolute_context(self):
        distant = self.direct("你在看什么？", "（望向窗外）雨停了吗？")
        self.assertEqual([item.gesture for item in distant.beats], ["glance", "tilt"])
        self.assertEqual((distant.mood, distant.end_pose), ("distant", "lingering_gaze"))
        self.assertEqual((distant.beats[0].at_ratio, distant.beats[0].gaze.x), (0.0, -0.75))
        self.assertEqual(distant.beats[1].gaze.x, 0.25)

        resolute = self.direct("约定好了", "放心吧，我绝对不会让任何人受伤。交给我。")
        self.assertEqual((resolute.mood, resolute.end_pose), ("resolute", "alert_hold"))
        self.assertEqual(resolute.beats[-1].label, "坚定确认")

    def test_stripped_alias_tags_map_onto_spoken_timeline(self):
        result = self.direct("你好", "（沉默）我知道。（警惕）")
        ratios = self.assertOrdered(result)
        self.assertEqual((ratios[0], ratios[-1]), (0.0, 1.0))
        self.assertEqual([item.label for item in result.beats], ["垂眸沉默", "警觉扫视"])

    def test_dense_cues_are_capped_at_four_spaced_beats(self):
        result = self.direct("", "（环顾）窗外？点头……摇头……叹气……交给我！")
        ratios = self.assertOrdered(result)
        self.assertEqual(len(ratios), 4)
        self.assertTrue(all(later - earlier >= 0.18 for earlier, later in zip(ratios, ratios[1:])))

    def test_compound_words_do_not_trigger_head_shake(self):
        for text in ["特别", "别人", "识别", "告别", "别急", "别怕", "我不会去"]:
            with self.subTest(text=text):
                self.assertNotIn("shake", [item.gesture for item in self.direct("", text).beats])


class ApiTests(unittest.TestCase):
    def test_health_checks_upstream_root(self):
        def handler(request):
            self.assertEqual(str(request.url), "http://127.0.0.1:8000/health")
            return httpx.Response(200, json={"status": "ok", "loaded": True})
        with TestClient(create_app(demo=False, transport=httpx.MockTransport(handler),
                                   deployment="local")) as client:
            self.assertEqual(client.get("/api/health?check_upstream=true").json(),
                             {"status": "ok", "protocol_version": "1.0", "source": "llm",
                              "upstream_checked": True, "upstream_ok": True,
                              "upstream_state": "ready", "deployment": "local"})

    def test_demo_health_skips_upstream(self):
        def handler(request):
            self.fail("Demo mode must not contact upstream")
        with TestClient(create_app(demo=True, transport=httpx.MockTransport(handler))) as client:
            data = client.get("/api/health?check_upstream=true").json()
            self.assertEqual((data["upstream_checked"], data["upstream_ok"]), (False, None))

    def test_demo_roundtrip_and_validation(self):
        with TestClient(create_app(demo=True)) as client:
            self.assertEqual(client.get("/api/health").json()["source"], "demo")
            reply = client.post("/api/chat", json={"message": "看向窗外"})
            self.assertEqual(reply.status_code, 200)
            self.assertEqual(reply.json()["expression"], "look_away")
            self.assertNotIn("（", reply.json()["text"])
            for payload in [{"message": " "}, {"message": "x", "history": [{"role": "system", "content": "bad"}]},
                            {"message": "x", "history": [{"role": "user", "content": "x"}] * 13}]:
                self.assertEqual(client.post("/api/chat", json=payload).status_code, 422)

    def test_llm_adapter_and_thinking_filter(self):
        def handler(request):
            self.assertTrue(str(request.url).endswith("/v1/chat/completions"))
            return httpx.Response(200, json={"choices": [{"message": {"content": "<think>hidden</think>（警惕）退后。"}}]})
        with TestClient(create_app(demo=False, transport=httpx.MockTransport(handler))) as client:
            reply = client.post("/api/chat", json={"message": "你好"}).json()
            self.assertEqual((reply["text"], reply["expression"], reply["source"]), ("退后。", "serious", "llm"))

    def test_performance_script_in_demo_and_llm_modes(self):
        def assert_well_formed(data, source):
            self.assertEqual(data["source"], source)
            performance = data["performance"]
            self.assertEqual(set(performance), {"mood", "intensity", "user_reaction", "breath_rate",
                                               "speech_cadence", "end_pose", "beats"})
            self.assertTrue(1 <= len(performance["beats"]) <= 4)
            ratios = [item["at_ratio"] for item in performance["beats"]]
            self.assertEqual(ratios, sorted(ratios))
            self.assertEqual(set(performance["beats"][0]), {"at_ratio", "gesture", "expression", "gaze", "intensity", "label"})

        with TestClient(create_app(demo=True)) as client:
            for message in ["你好", "沉默", "看向窗外", "危险"]:
                with self.subTest(message=message):
                    assert_well_formed(client.post("/api/chat", json={"message": message}).json(), "demo")
            performance = client.post("/api/chat", json={"message": "看向窗外"}).json()["performance"]
            self.assertEqual(performance["mood"], "distant")
            self.assertEqual(performance["beats"][0]["gesture"], "glance")

        def handler(request):
            return httpx.Response(200, json={"choices": [{"message": {
                "content": "（垂下眼帘）……嗯，安静待一会儿吧。"}}]})
        with TestClient(create_app(demo=False, transport=httpx.MockTransport(handler))) as client:
            performance = client.post("/api/chat", json={"message": "我有点累了"}).json()["performance"]
            self.assertEqual((performance["mood"], performance["user_reaction"]), ("pensive", "soft_listen"))
            self.assertEqual(performance["beats"][0]["gesture"], "blink_slow")

    def test_upstream_failure_never_falls_back(self):
        def handler(request):
            return httpx.Response(503)
        with TestClient(create_app(demo=False, transport=httpx.MockTransport(handler))) as client:
            self.assertEqual(client.post("/api/chat", json={"message": "你好"}).status_code, 502)

    def test_upstream_timeout(self):
        def handler(request):
            raise httpx.ReadTimeout("test timeout", request=request)
        with TestClient(create_app(demo=False, transport=httpx.MockTransport(handler))) as client:
            self.assertEqual(client.post("/api/chat", json={"message": "你好"}).status_code, 504)

    def test_serves_built_frontend_when_dist_present(self):
        from pathlib import Path
        dist_index = Path(__file__).parents[1] / "frontend" / "dist" / "index.html"
        if not dist_index.is_file():
            self.skipTest("frontend/dist/index.html not built yet")
        with TestClient(create_app(demo=True)) as client:
            root = client.get("/")
            self.assertEqual(root.status_code, 200)
            self.assertIn("Cool Homura", root.text)
            api = client.get("/api/health")
            self.assertEqual(api.status_code, 200)
            self.assertEqual(api.json()["source"], "demo")


class IdentityTests(unittest.TestCase):
    PUBLIC_FIELDS = {"id", "name", "subtitle", "badge", "speaker_label", "greeting",
                     "quick_prompts", "dialogue_turns", "switch_gesture", "switch_expression"}

    def test_identities_endpoint_lists_public_profiles_only(self):
        with TestClient(create_app(demo=True)) as client:
            data = client.get("/api/identities").json()
        self.assertEqual(data["default_identity"], "madoka")
        self.assertEqual([item["id"] for item in data["identities"]],
                         ["madoka", "kyoko", "mami", "sayaka", "stranger"])
        self.assertEqual(list(IDENTITY_PROFILES), [item["id"] for item in data["identities"]])
        self.assertEqual([item["name"] for item in data["identities"]],
                         ["鹿目圆", "佐仓杏子", "巴麻美", "美树沙耶香", "普通路人"])
        for item in data["identities"]:
            with self.subTest(identity=item["id"]):
                self.assertEqual(set(item), self.PUBLIC_FIELDS)
                self.assertNotIn("prompt_rules", item)
                self.assertNotIn("few_shot", item)
                self.assertEqual(item["badge"], "推荐" if item["id"] == "madoka" else "")
                self.assertEqual(item["speaker_label"], item["name"])
                self.assertEqual(len(item["quick_prompts"]), 4)
                self.assertEqual(len(item["dialogue_turns"]), 4)
                self.assertTrue(all(len(round_prompts) == 3 and all(p.strip() for p in round_prompts)
                                    for round_prompts in item["dialogue_turns"]))
                self.assertTrue(item["greeting"])

    def test_qwen_server_base_prompt_has_no_conflicting_constraints(self):
        self.assertIn("晓美焰", BASE_SYSTEM_PROMPT)
        for forbidden in ("不是鹿目圆", "少言", "纯台词"):
            self.assertNotIn(forbidden, BASE_SYSTEM_PROMPT)

    def test_chat_messages_match_v2_clean_history_format(self):
        for identity, profile in IDENTITY_PROFILES.items():
            with self.subTest(identity=identity):
                few_shot = profile["few_shot"]
                self.assertEqual(len(few_shot), 2)
                few_shot_users = {u for u, _ in few_shot}
                self.assertTrue(few_shot_users.isdisjoint(profile["quick_prompts"]))
                all_turn_prompts = {p for round_prompts in profile["dialogue_turns"] for p in round_prompts}
                self.assertTrue(few_shot_users.isdisjoint(all_turn_prompts))
                first_turn = build_chat_messages(identity, [], "first")
                self.assertEqual(first_turn, [
                    {"role": "system", "content": build_system_prompt(identity)},
                    {"role": "user", "content": "first"},
                ])
                later_turn = build_chat_messages(
                    identity,
                    [HistoryMessage(role="user", content="h1"), HistoryMessage(role="assistant", content="a1")],
                    "second",
                )
                self.assertEqual(later_turn, [
                    {"role": "system", "content": build_system_prompt(identity)},
                    {"role": "user", "content": "h1"},
                    {"role": "assistant", "content": "a1"},
                    {"role": "user", "content": "second"},
                ])

    def test_build_system_prompt_anchors_each_identity(self):
        anchors = {"madoka": "鹿目圆", "kyoko": "佐仓杏子", "mami": "巴麻美",
                   "sayaka": "美树沙耶香", "stranger": "普通路人"}
        for identity, anchor in anchors.items():
            with self.subTest(identity=identity):
                prompt = build_system_prompt(identity)
                self.assertIn(anchor, prompt)
                self.assertIn("晓美焰", prompt)
                self.assertIn("不输出思考过程", prompt)
                for action in ["（沉默）", "（沉默片刻）", "（看向窗外）", "（移开视线）",
                               "（微皱眉）", "（警惕）", "（凝视）", "（平静）"]:
                    self.assertIn(action, prompt)
                if identity == "stranger":
                    self.assertIn("不是鹿目圆", prompt)
                else:
                    self.assertNotIn("不是鹿目圆", prompt)
        self.assertEqual(len({build_system_prompt(identity) for identity in anchors}), len(anchors))
        self.assertEqual(SYSTEM_PROMPT, build_system_prompt(DEFAULT_IDENTITY))

    def test_build_system_prompt_rejects_unknown_identity(self):
        for identity in ["kyubey", "Madoka", "", "homura", None]:
            with self.subTest(identity=identity), self.assertRaises(ValueError):
                build_system_prompt(identity)

    def test_chat_defaults_to_madoka_identity(self):
        captured = []

        def handler(request):
            captured.append(json.loads(request.content)["messages"])
            return httpx.Response(200, json={"choices": [{"message": {"content": "嗯。"}}]})
        with TestClient(create_app(demo=False, transport=httpx.MockTransport(handler))) as client:
            reply = client.post("/api/chat", json={
                "message": "你好",
                "history": [{"role": "user", "content": "之前"},
                            {"role": "assistant", "content": "记得。"}]}).json()
        self.assertEqual(reply["identity"], "madoka")
        expected = build_chat_messages(
            "madoka",
            [HistoryMessage(role="user", content="之前"),
             HistoryMessage(role="assistant", content="记得。")],
            "你好",
        )
        self.assertEqual(captured, [expected])
        with TestClient(create_app(demo=True)) as client:
            self.assertEqual(client.post("/api/chat", json={"message": "你好"}).json()["identity"], "madoka")

    def test_chat_passes_identity_prompt_to_upstream_and_echoes_it(self):
        for identity in IDENTITY_PROFILES:
            captured = []

            def handler(request):
                captured.append(json.loads(request.content)["messages"])
                return httpx.Response(200, json={"choices": [{"message": {"content": "我知道了。"}}]})
            with self.subTest(identity=identity), TestClient(
                    create_app(demo=False, transport=httpx.MockTransport(handler))) as client:
                reply = client.post("/api/chat", json={"message": "你好", "identity": identity}).json()
            self.assertEqual(reply["identity"], identity)
            self.assertEqual(reply["source"], "llm")
            self.assertEqual(captured[0], build_chat_messages(identity, [], "你好"))

    def test_chat_rejects_unknown_identity(self):
        with TestClient(create_app(demo=True)) as client:
            for identity in ["kyubey", "Madoka", "homura", ""]:
                with self.subTest(identity=identity):
                    self.assertEqual(client.post("/api/chat", json={
                        "message": "你好", "identity": identity}).status_code, 422)

    def test_ellipsis_only_reply_triggers_single_retry_and_normal_reply_does_not(self):
        calls = []

        def handler(request):
            calls.append(json.loads(request.content)["messages"])
            if len(calls) == 1:
                return httpx.Response(200, json={"choices": [{"message": {"content": "（沉默片刻）……"}}]})
            return httpx.Response(200, json={"choices": [{"message": {"content": "（微皱眉）小圆，别离开我的视线。"}}]})

        with TestClient(create_app(demo=False, transport=httpx.MockTransport(handler))) as client:
            reply = client.post("/api/chat", json={"message": "怎么了？", "identity": "madoka"}).json()
        self.assertEqual(len(calls), 2)
        self.assertIn("不要只用省略号沉默", calls[1][0]["content"])
        self.assertEqual((reply["text"], reply["expression"]), ("小圆，别离开我的视线。", "serious"))

        for passive_id in ("stranger", "sayaka"):
            passive_calls = []

            def passive_handler(request):
                passive_calls.append(1)
                return httpx.Response(200, json={"choices": [{"message": {"content": "（沉默）……"}}]})

            with self.subTest(identity=passive_id), TestClient(
                    create_app(demo=False, transport=httpx.MockTransport(passive_handler))) as client:
                passive_reply = client.post("/api/chat", json={"message": "喂，说句话啊", "identity": passive_id}).json()
            self.assertEqual(len(passive_calls), 1)
            self.assertEqual((passive_reply["text"], passive_reply["expression"]), ("……", "silent"))

        normal_calls = []

        def normal_handler(request):
            normal_calls.append(1)
            return httpx.Response(200, json={"choices": [{"message": {"content": "嗯。"}}]})

        with TestClient(create_app(demo=False, transport=httpx.MockTransport(normal_handler))) as client:
            normal_reply = client.post("/api/chat", json={"message": "你好"}).json()
        self.assertEqual(len(normal_calls), 1)
        self.assertEqual(normal_reply["text"], "嗯。")

    def test_demo_keyword_branches_stay_fixed_and_fallback_depends_on_identity(self):
        fixed = {"沉默": "（沉默片刻）……我在听。",
                 "看向窗外": "（看向窗外）没什么。只是确认一下外面的情况。",
                 "移开视线": "（看向窗外）没什么。只是确认一下外面的情况。",
                 "警惕": "（警惕）别靠近。先确认周围是否安全。",
                 "危险": "（警惕）别靠近。先确认周围是否安全。",
                 "严肃": "（警惕）别靠近。先确认周围是否安全。"}
        for identity in IDENTITY_PROFILES:
            for message, expected in fixed.items():
                with self.subTest(identity=identity, message=message):
                    self.assertEqual(demo_reply(message, identity), expected)
        fallbacks = {identity: demo_reply("你好", identity) for identity in IDENTITY_PROFILES}
        self.assertEqual(len(set(fallbacks.values())), len(IDENTITY_PROFILES))
        self.assertEqual(fallbacks["madoka"], demo_reply("你好"))
        with TestClient(create_app(demo=True)) as client:
            for identity, text in fallbacks.items():
                with self.subTest(identity=identity):
                    reply = client.post("/api/chat", json={"message": "你好", "identity": identity}).json()
                    self.assertEqual((reply["identity"], reply["source"]), (identity, "demo"))
                    self.assertEqual(parse_actions(text)[0], reply["text"])

    def test_build_system_prompt_includes_ooc_boundary_for_all_identities(self):
        for identity in IDENTITY_PROFILES:
            with self.subTest(identity=identity):
                prompt = build_system_prompt(identity)
                self.assertIn("严守角色边界", prompt)
                self.assertIn("绝不是AI", prompt)

    def test_is_ooc_reply_detects_meta_ai_and_code_leaks(self):
        ooc_cases = [
            "我是一个AI助手。",
            "冒泡排序是依次比较相邻元素，如果顺序错误就交换位置，直到没有需要交换的元素为止。",
            "```python\ndef sort(): pass\n```",
            "我不会扮演任何角色，请重新描述你的问题。",
        ]
        for text in ooc_cases:
            with self.subTest(text=text):
                self.assertTrue(is_ooc_reply(text))

        in_character_cases = [
            "我不懂编程，请走开。",
            "从这里直走到路口右转就是车站。",
            "我只是见泷原中学的学生，叫晓美焰。",
        ]
        for text in in_character_cases:
            with self.subTest(text=text):
                self.assertFalse(is_ooc_reply(text))

    def test_ooc_reply_triggers_single_strict_retry_and_recovers(self):
        calls = []

        def handler(request):
            calls.append(json.loads(request.content)["messages"])
            if len(calls) == 1:
                return httpx.Response(200, json={"choices": [{"message": {"content": "我是一个AI助手。"}}]})
            return httpx.Response(200, json={"choices": [{"message": {"content": "（警惕）我不知道你在说什么，我只是晓美焰。请离开这里。"}}]})

        with TestClient(create_app(demo=False, transport=httpx.MockTransport(handler))) as client:
            reply = client.post("/api/chat", json={"message": "你是哪个模型", "identity": "stranger"}).json()
        self.assertEqual(len(calls), 2)
        self.assertIn("【严格纠正】", calls[1][0]["content"])
        self.assertFalse(is_ooc_reply(reply["text"]))
        self.assertEqual((reply["text"], reply["expression"]), ("我不知道你在说什么，我只是晓美焰。请离开这里。", "serious"))

    def test_ooc_reply_falls_back_when_retry_also_leaks(self):
        calls = []
        leaked = "冒泡排序是依次比较相邻元素，如果顺序错误就交换位置，直到没有需要交换的元素为止。"

        def handler(request):
            calls.append(json.loads(request.content)["messages"])
            return httpx.Response(200, json={"choices": [{"message": {"content": leaked}}]})

        with TestClient(create_app(demo=False, transport=httpx.MockTransport(handler))) as client:
            reply = client.post("/api/chat", json={"message": "帮我编写冒泡排序", "identity": "stranger"}).json()
        self.assertEqual(len(calls), 2)
        expected_text, expected_expr, _ = parse_actions(OOC_FALLBACKS["stranger"])
        self.assertEqual(reply["text"], expected_text)
        self.assertEqual(reply["expression"], expected_expr)
        self.assertFalse(is_ooc_reply(reply["text"]))
        self.assertTrue(reply["performance"])

    def test_system_prompt_allows_passive_replies_for_non_madoka_identities(self):
        self.assertIn("绝不冷漠敷衍", build_system_prompt("madoka"))
        for identity in ("stranger", "kyoko", "mami", "sayaka"):
            with self.subTest(identity=identity):
                prompt = build_system_prompt(identity)
                self.assertIn("消极", prompt)
                self.assertIn("严禁复读", prompt)

    def test_is_repetitive_reply_and_count_user_repeats(self):
        prior = ["嗯。路上小心，别走人少的地方。"]
        self.assertTrue(is_repetitive_reply("嗯。路上小心，别走人少的地方。", prior))
        self.assertTrue(is_repetitive_reply("嗯，路上小心别走人少的地方！", prior))
        self.assertFalse(is_repetitive_reply("那就快点走，别磨蹭。", prior))
        self.assertFalse(is_repetitive_reply("……", prior))
        self.assertTrue(is_repetitive_reply("……", [*prior, "……"]))

        history = [
            HistoryMessage(role="user", content="不好意思一直追问你这么多，我这就回车站去。"),
            HistoryMessage(role="assistant", content="嗯。路上小心，别走人少的地方。"),
            HistoryMessage(role="user", content="天色暗了，没事吗？"),
            HistoryMessage(role="assistant", content="与你无关。"),
            HistoryMessage(role="user", content="不好意思一直追问你这么多，我这就回车站去！"),
            HistoryMessage(role="assistant", content="走吧。"),
        ]
        self.assertEqual(count_user_repeats("不好意思一直追问你这么多，我这就回车站去。", history), 2)
        self.assertEqual(count_user_repeats("请问车站怎么走？", history), 0)

    def test_repeated_stranger_prompt_deduplicates_history_and_escalates_on_repeat(self):
        payloads = []
        repeated_msg = "不好意思一直追问你这么多，我这就回车站去。"
        repeated_ans = "嗯。路上小心，别走人少的地方。"

        def handler(request):
            payload = json.loads(request.content)
            payloads.append(payload)
            return httpx.Response(200, json={"choices": [{"message": {"content": repeated_ans}}]})

        history = [
            {"role": "user", "content": repeated_msg},
            {"role": "assistant", "content": repeated_ans},
        ]
        with TestClient(create_app(demo=False, transport=httpx.MockTransport(handler))) as client:
            reply = client.post("/api/chat", json={
                "message": repeated_msg, "identity": "stranger", "history": history}).json()

        self.assertEqual(len(payloads), 2)
        self.assertGreater(payloads[0]["repetition_penalty"], 1.1)
        self.assertGreater(payloads[1]["temperature"], payloads[0]["temperature"])
        self.assertIn("【严禁重复说话】", payloads[0]["messages"][0]["content"])
        # Exact prior (user, assistant) duplicate loop is stripped before sending upstream.
        self.assertEqual(len(payloads[0]["messages"]), 2)
        fallback_text, fallback_expr, _ = parse_actions(REPEAT_FALLBACKS["stranger"][0])
        self.assertEqual((reply["text"], reply["expression"]), (fallback_text, fallback_expr))

    def test_patience_state_note_decays_monotonically_for_non_madoka_only(self):
        hist_1 = [
            HistoryMessage(role="user", content="u1"),
            HistoryMessage(role="assistant", content="a1"),
        ]
        hist_2 = [
            *hist_1,
            HistoryMessage(role="user", content="u2"),
            HistoryMessage(role="assistant", content="a2"),
        ]
        self.assertEqual(build_patience_state_note("madoka", hist_2, 3), "")
        self.assertEqual(build_patience_state_note("stranger", [], 0), "")
        for identity in ("stranger", "kyoko", "mami", "sayaka"):
            with self.subTest(identity=identity):
                self.assertIn("耐心下降", build_patience_state_note(identity, hist_1, 0))
                self.assertIn("耐心耗尽", build_patience_state_note(identity, hist_2, 0))
                self.assertIn("耐心耗尽", build_patience_state_note(identity, hist_1, 1))
                recall_note = build_patience_state_note(
                    identity, hist_2, 0, "刚才我说我叫什么、丢了什么东西、在哪个位置？"
                )
                self.assertIn("【记忆核对】", recall_note)
                self.assertNotIn("耐心耗尽", recall_note)

    def test_is_overly_patient_stranger_reply_blocks_warm_cliches_only(self):
        self.assertTrue(is_overly_patient_stranger_reply(
            "stranger", "不好意思一直追问你这么多，我这就回车站去。", "嗯。路上小心，早点回去。", 2, 0))
        self.assertTrue(is_overly_patient_stranger_reply(
            "stranger", "好吧，再见。", "嗯……那就好。", 3, 0))
        self.assertTrue(is_overly_patient_stranger_reply(
            "stranger", "不好意思一直追问你这么多，我这就回车站去。", "嗯，车站方向走左转第二条路。天黑之前到。", 4, 3))
        self.assertFalse(is_overly_patient_stranger_reply(
            "madoka", "再见", "嗯。路上小心，早点回去。", 2, 0))
        self.assertFalse(is_overly_patient_stranger_reply(
            "stranger", "刚才我说我叫什么、丢了什么东西、在哪个位置？", "你叫林川，丢了蓝色伞。", 3, 0))

    def test_warm_stranger_reply_triggers_cold_retry_and_escalating_fallback(self):
        payloads = []
        warm_reply = "（平静）嗯。路上小心，别在路上逗留太久。"

        def handler(request):
            payload = json.loads(request.content)
            payloads.append(payload)
            return httpx.Response(200, json={"choices": [{"message": {"content": warm_reply}}]})

        history = [
            {"role": "user", "content": "同学，你经常站在这里吗？"},
            {"role": "assistant", "content": "与你无关。"},
        ]
        with TestClient(create_app(demo=False, transport=httpx.MockTransport(handler))) as client:
            reply = client.post("/api/chat", json={
                "message": "不好意思一直追问你这么多，我这就回车站去。",
                "identity": "stranger",
                "history": history,
            }).json()

        self.assertEqual(len(payloads), 2)
        self.assertIn("耐心下降", payloads[0]["messages"][0]["content"])
        self.assertIn("【冷淡纠偏】", payloads[1]["messages"][0]["content"])
        fallback_text, fallback_expr, _ = parse_actions(REPEAT_FALLBACKS["stranger"][0])
        self.assertEqual((reply["text"], reply["expression"]), (fallback_text, fallback_expr))

    def test_remote_support_disabled_by_default(self):
        with TestClient(create_app(demo=True)) as client:
            status = client.get("/api/remote-support")
            self.assertEqual(status.status_code, 200)
            body = status.json()
            self.assertFalse(body["available"])
            self.assertFalse(body["enabled"])
            self.assertEqual(body["status"], "unavailable")

            denied = client.post("/api/remote-support", json={"enabled": True})
            self.assertEqual(denied.status_code, 403)

    def test_remote_support_toggle_lifecycle_and_shutdown(self):
        import time
        from backend.remote_tunnel import RemoteTunnelManager, _summarize_ssh_error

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

        spawned: list[FakeProc] = []

        def fake_popen(cmd, **kwargs):
            proc = FakeProc(cmd, **kwargs)
            spawned.append(proc)
            return proc

        mgr = RemoteTunnelManager(
            enabled_by_config=True,
            server_host="example.invalid",
            popen_factory=fake_popen,
            connect_grace_sec=0.05,
            reconnect_delay_sec=0.1,
        )
        with TestClient(create_app(demo=True, tunnel_manager=mgr)) as client:
            r0 = client.get("/api/remote-support").json()
            self.assertTrue(r0["available"])
            self.assertFalse(r0["enabled"])
            self.assertEqual(r0["status"], "off")

            r1 = client.post("/api/remote-support", json={"enabled": True}).json()
            self.assertTrue(r1["enabled"])
            self.assertIn(r1["status"], ("connecting", "connected"))

            deadline = time.monotonic() + 2.0
            while time.monotonic() < deadline:
                cur = client.get("/api/remote-support").json()
                if cur["status"] == "connected":
                    break
                time.sleep(0.05)
            self.assertEqual(cur["status"], "connected")
            self.assertEqual(len(spawned), 1)
            self.assertIn("127.0.0.1:28000:127.0.0.1:8000", spawned[0].cmd)

            r2 = client.post("/api/remote-support", json={"enabled": False}).json()
            self.assertFalse(r2["enabled"])
            self.assertEqual(r2["status"], "off")
            self.assertTrue(spawned[0].terminated)

        self.assertIn("28000", _summarize_ssh_error("Warning: remote port forwarding failed for listen port 28000", 255))


class ExtendedExpressionTests(unittest.TestCase):
    EXPECTED = ("neutral", "silent", "look_away", "serious", "soft", "uneasy", "resolve")

    def test_public_rig_layers(self):
        assets = Path(__file__).resolve().parents[1] / "frontend/public/assets/live2d/Cool_Homura"
        for name, count in [("magical", 35), ("magical_flip", 37)]:
            folder = assets / name
            spec = json.loads((folder / "rig_spec.json").read_text(encoding="utf-8"))
            self.assertEqual(spec["model_id"], name)
            self.assertEqual(len(spec["layers"]), count)
            for layer in spec["layers"]:
                self.assertTrue((folder / layer["file"]).is_file(), layer["file"])

    def test_seven_expressions_consistent_across_contract_model_and_files(self):
        root = Path(__file__).resolve().parents[1]
        assets = root / "frontend/public/assets/live2d/Cool_Homura"
        protocol = json.loads((root / "contracts/protocol.json").read_text(encoding="utf-8"))
        if not (assets / "Cool_Homura.model3.json").exists():
            self.skipTest("Optional Cubism model not installed")
        model = json.loads((assets / "Cool_Homura.model3.json").read_text(encoding="utf-8"))
        contract = protocol["expressions"]
        model_files = {item["Name"]: item["File"] for item in model["FileReferences"]["Expressions"]}
        self.assertEqual(sorted(contract), sorted(self.EXPECTED))
        self.assertEqual(sorted(model_files), sorted(self.EXPECTED))
        for name in self.EXPECTED:
            self.assertEqual(contract[name]["file"], model_files[name])
            path = assets / model_files[name]
            self.assertTrue(path.is_file(), f"missing expression file: {path}")
            data = json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual(data["Type"], "Live2D Expression")
            self.assertTrue(data["Parameters"])
            self.assertTrue(all(param["Blend"] == "Overwrite" for param in data["Parameters"]))
        resets = ("ParamCheek", "ParamEyeLSmile", "ParamEyeRSmile", "ParamBrowLForm", "ParamBrowRForm")
        for name in self.EXPECTED[:4]:
            values = {param["Id"]: param["Value"] for param in
                      json.loads((assets / contract[name]["file"]).read_text(encoding="utf-8"))["Parameters"]}
            self.assertTrue(all(values.get(reset) == 0 for reset in resets), f"stale params in {name}")

    def test_new_alias_tags_parse_and_map_to_moods(self):
        cases = (("轻柔", "soft", "soft"), ("忧虑", "uneasy", "pensive"),
                 ("坚定", "resolve", "resolute"))
        for alias, expression, mood in cases:
            with self.subTest(alias=alias):
                raw = f"（{alias}）好。"
                text, parsed_expression, actions = parse_actions(raw)
                self.assertEqual((text, parsed_expression, actions), ("好。", expression, [alias]))
                script = analyze_dialogue_performance("你好", raw, text, parsed_expression, actions)
                self.assertEqual(script.mood, mood)


if __name__ == "__main__":
    unittest.main()
