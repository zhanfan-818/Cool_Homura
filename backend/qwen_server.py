"""Small OpenAI-compatible HTTP server for the local Cool_Homura adapter."""

import argparse
from pathlib import Path
from contextlib import nullcontext
import json
import os
import re
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Lock


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_ADAPTER = str(ROOT / "local" / "best_adapter")
TRANSLATE_JA_SYSTEM_PROMPT = (
    "你是《魔法少女小圆》中冷焰（暁美ほむら）的日文台词翻译。"
    "将用户的中文台词忠实、自然、简短地翻译为晓美焰口吻的日语："
    "冷静克制的女性语气，第一人称用「私」，第二人称用「あなた」（对小圆直接称「まどか」），"
    "句尾自然使用女性冷淡口吻（如「〜わ」「〜の」「〜よ」「〜ないで」「〜なさい」），"
    "严禁使用「君」「僕」「俺」「〜くれ」「〜だぞ」等男性用语；"
    "专有名词用：小圆→まどか、沙耶香→さやか、巴麻美→マミ、佐仓杏子→杏子、丘比→キュゥべえ、"
    "见泷原→見滝原、魔女之夜→ワルプルギスの夜、灵魂宝石→ソウルジェム、悲叹之种→グリーフシード。"
    "只输出最终日文台词本身，严禁输出任何解释、罗马音、上标符号、括号舞台动作、引号或多余换行。"
)
BASE_SYSTEM_PROMPT = (
    "你是《魔法少女小圆》中的晓美焰，是见泷原中学的学生与魔法少女，绝不是AI助手、模型或程序。"
    "你冷静、克制、理智，始终严守角色本色，根据当前对话对象的身份自然且有内容地回应。"
)
ACTION_PROMPT = (
    "请结合语境在回答开头使用以下一个动作：（沉默）、（沉默片刻）、（看向窗外）、"
    "（移开视线）、（微皱眉）、（警惕）、（凝视）、（平静），再接自然克制的台词。"
    "不要输出其他动作或思考过程。"
)


def build_messages(incoming_messages, base_system_prompt, action_prompt):
    """Place the adapter's system prompt first and keep only chat history roles."""
    systems = [item["content"] for item in incoming_messages if item["role"] == "system"]
    system_parts = [base_system_prompt, *systems, action_prompt]
    result = [{"role": "system", "content": "\n".join(part for part in system_parts if part)}]
    result.extend(
        {"role": item["role"], "content": item["content"]}
        for item in incoming_messages if item["role"] in ("user", "assistant")
    )
    return result


def trim_history_for_budget(tokenizer, messages, render_fn, max_seq_length, max_new_tokens):
    """Drop oldest completed turns until the prompt and reply fit the context."""
    trimmed = [dict(message) for message in messages]
    while True:
        prompt = render_fn(tokenizer, trimmed, generation=True)
        token_ids = tokenizer(prompt, add_special_tokens=False)["input_ids"]
        if len(token_ids) + max_new_tokens <= max_seq_length:
            return trimmed
        pair = next((index for index in range(1, len(trimmed) - 2)
                     if trimmed[index]["role"] == "user"
                     and trimmed[index + 1]["role"] == "assistant"), None)
        if pair is None:
            raise ValueError("The latest message exceeds the context budget")
        del trimmed[pair:pair + 2]


def strip_thinking(reply):
    """Remove any leaked thinking block and fail closed on incomplete tags."""
    while "<think>" in reply:
        start = reply.index("<think>")
        end = reply.find("</think>", start)
        if end < 0:
            reply = reply[:start]
            break
        reply = reply[:start] + reply[end + len("</think>"):]
    return reply.replace("</think>", "").strip()


def make_handler(model, tokenizer, system_prompt, render_fn, generation_parameters,
                 max_seq_length, max_tokens, mock):
    inference_lock = Lock()

    class Handler(BaseHTTPRequestHandler):
        def send_json(self, status, payload):
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if self.path == "/health":
                self.send_json(200, {"status": "ok", "model": "Cool_Homura",
                                     "loaded": model is not None, "mock": mock})
            elif self.path == "/v1/models":
                self.send_json(200, {"object": "list", "data": [
                    {"id": "Cool_Homura", "object": "model", "owned_by": "local"}]})
            else:
                self.send_json(404, {"error": "Not found"})

        def do_POST(self):
            if self.path == "/v1/translate":
                self._handle_translate()
                return
            if self.path != "/v1/chat/completions":
                self.send_json(404, {"error": "Not found"})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                request = json.loads(self.rfile.read(length))
                incoming = request["messages"]
                if not isinstance(incoming, list) or not incoming:
                    raise ValueError("messages must be a nonempty list")
                if any(not isinstance(item, dict) or item.get("role") not in
                       ("system", "user", "assistant") or
                       not isinstance(item.get("content"), str) for item in incoming):
                    raise ValueError("Invalid message")
                if incoming[-1]["role"] != "user":
                    raise ValueError("Last message must be from user")
                requested_tokens = int(request.get("max_tokens", max_tokens))
                if requested_tokens < 1:
                    raise ValueError("max_tokens must be positive")
                requested_tokens = min(requested_tokens, max_tokens)
                req_temp = request.get("temperature")
                if req_temp is not None:
                    req_temp = min(max(float(req_temp), 0.1), 1.5)
                req_rep = request.get("repetition_penalty")
                if req_rep is not None:
                    req_rep = min(max(float(req_rep), 1.0), 1.5)
            except (ValueError, TypeError, KeyError, json.JSONDecodeError) as exc:
                self.send_json(400, {"error": str(exc)})
                return

            if mock:
                reply = "我在听。"
                completion_tokens = 0
                prompt_tokens = 0
            else:
                try:
                    messages = build_messages(incoming, system_prompt, ACTION_PROMPT)
                    messages = trim_history_for_budget(
                        tokenizer, messages, render_fn, max_seq_length, requested_tokens)
                    prompt = render_fn(tokenizer, messages, generation=True)
                    gen_params = dict(generation_parameters)
                    if req_temp is not None:
                        gen_params["temperature"] = req_temp
                    if req_rep is not None:
                        gen_params["repetition_penalty"] = req_rep
                    with inference_lock:
                        inputs = tokenizer(prompt, return_tensors="pt",
                                           add_special_tokens=False).to("cuda")
                        output = model.generate(**inputs, max_new_tokens=requested_tokens,
                                                **gen_params)
                        prompt_tokens = inputs.input_ids.shape[1]
                        completion_tokens = output.shape[1] - prompt_tokens
                        reply = tokenizer.decode(output[0, prompt_tokens:],
                                                 skip_special_tokens=True).strip()
                    reply = strip_thinking(reply)
                    if not reply:
                        raise ValueError("Model returned no visible answer")
                except ValueError as exc:
                    self.send_json(400, {"error": str(exc)})
                    return
                except Exception as exc:
                    self.send_json(500, {"error": str(exc)})
                    return

            self.send_json(200, {
                "id": "chatcmpl-" + os.urandom(8).hex(),
                "object": "chat.completion", "model": "Cool_Homura",
                "choices": [{"index": 0, "message": {"role": "assistant", "content": reply},
                             "finish_reason": "stop"}],
                "usage": {"prompt_tokens": prompt_tokens,
                          "completion_tokens": completion_tokens,
                          "total_tokens": prompt_tokens + completion_tokens},
            })

        def _handle_translate(self):
            try:
                length = int(self.headers.get("Content-Length", "0"))
                request = json.loads(self.rfile.read(length))
                source_text = request.get("text")
                if not isinstance(source_text, str) or not source_text.strip():
                    raise ValueError("text must be a nonempty string")
                if len(source_text) > 1000:
                    raise ValueError("text exceeds 1000 chars")
                source_text = source_text.strip()
            except (ValueError, TypeError, KeyError, json.JSONDecodeError) as exc:
                self.send_json(400, {"error": str(exc)})
                return

            if mock:
                self.send_json(200, {"text": "聞いているわ。", "lang": "ja"})
                return

            try:
                messages = [
                    {"role": "system", "content": TRANSLATE_JA_SYSTEM_PROMPT},
                    {"role": "user", "content": source_text},
                ]
                prompt = render_fn(tokenizer, messages, generation=True)
                if hasattr(model, "disable_adapter"):
                    # Base Qwen3 expects an empty think block when adapter is disabled.
                    prompt += "<think>\n\n</think>\n\n"
                gen_params = dict(generation_parameters)
                gen_params["temperature"] = 0.25
                gen_params["top_p"] = 0.85
                gen_params["repetition_penalty"] = 1.05
                disable_ctx = (
                    model.disable_adapter()
                    if hasattr(model, "disable_adapter")
                    else nullcontext()
                )
                with inference_lock:
                    inputs = tokenizer(
                        prompt, return_tensors="pt", add_special_tokens=False
                    ).to("cuda")
                    with disable_ctx:
                        output = model.generate(
                            **inputs, max_new_tokens=160, **gen_params
                        )
                    prompt_tokens = inputs.input_ids.shape[1]
                    translated = tokenizer.decode(
                        output[0, prompt_tokens:], skip_special_tokens=True
                    ).strip()
                translated = strip_thinking(translated)
                translated = re.sub(r"[（(][^）)]*[）)]", "", translated)
                translated = translated.strip().strip("「」『』\"'“”")
                translated = re.sub(
                    r"[^\u3040-\u30ff\u4e00-\u9fff\u3000-\u303f\uff01-\uff5e0-9A-Za-z…!?.,、。ー・]",
                    "",
                    translated,
                )
                translated = re.sub(r"^[A-Za-z0-9.,;:_+\-=/\\|*#@~`^\s]+", "", translated)
                translated = re.sub(r"\s+", "", translated)
                if not translated:
                    raise ValueError("Translator returned empty output")
            except ValueError as exc:
                self.send_json(400, {"error": str(exc)})
                return
            except Exception as exc:
                self.send_json(500, {"error": str(exc)})
                return

            self.send_json(200, {"text": translated, "lang": "ja"})

    return Handler


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--adapter", default=DEFAULT_ADAPTER)
    parser.add_argument("--max-tokens", type=int, default=256)
    parser.add_argument("--mock", action="store_true")
    args = parser.parse_args()
    if args.max_tokens < 1:
        parser.error("--max-tokens must be positive")

    model = tokenizer = system_prompt = render_fn = generation_parameters = None
    max_seq_length = 0
    if not args.mock:
        sys.path.insert(0, str(ROOT / "training"))
        from chat_test import load_chat_model, generation_kwargs
        from homura_common import MAX_SEQ_LENGTH, render
        model, tokenizer = load_chat_model(args.adapter)
        system_prompt = BASE_SYSTEM_PROMPT
        render_fn = render
        generation_parameters = generation_kwargs(tokenizer)
        max_seq_length = MAX_SEQ_LENGTH

    handler = make_handler(model, tokenizer, system_prompt, render_fn,
                           generation_parameters, max_seq_length,
                           args.max_tokens, args.mock)
    server = ThreadingHTTPServer((args.host, args.port), handler)
    print(f"Cool_Homura listening on http://{args.host}:{args.port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
