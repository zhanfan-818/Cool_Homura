"""Shared, strictly non-thinking ChatML format for the v1 adapter."""
import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "local"
MODEL = ROOT / "models/Qwen3-8B"
DATA = ROOT / "homura_text_dataset/qwen3_lora"
OUTPUT = ROOT / "outputs/cool_homura_v1_lora"
MAX_SEQ_LENGTH = 2048
# The upstream Qwen3 template injects empty think blocks even when disabled.
# This task-specific template supports the dataset's system/user/assistant roles.
CHAT_TEMPLATE = """{%- for message in messages %}
{%- if message['role'] not in ['system', 'user', 'assistant'] %}{{ raise_exception('Unsupported role') }}{% endif -%}
{{- '<|im_start|>' + message['role'] + '\n' + message['content'] + '<|im_end|>\n' }}
{%- endfor %}
{%- if add_generation_prompt %}{{- '<|im_start|>assistant\n' }}{% endif %}"""

def setup_environment():
    for name, rel in {'HF_HOME': '.cache/huggingface', 'TORCH_HOME': '.cache/torch',
                      'TRITON_CACHE_DIR': '.cache/triton', 'TEMP': '.cache/tmp',
                      'TMP': '.cache/tmp'}.items():
        path = ROOT / rel
        path.mkdir(parents=True, exist_ok=True)
        os.environ[name] = str(path)
    os.environ['HF_HUB_OFFLINE'] = '1'
    os.environ['TRANSFORMERS_OFFLINE'] = '1'
    os.environ['TOKENIZERS_PARALLELISM'] = 'false'

def read_rows(split):
    return [json.loads(line) for line in (DATA / f'cool_homura_{split}.jsonl').read_text(encoding='utf-8').splitlines() if line.strip()]

def get_system_prompt():
    systems = {r['messages'][0]['content'] for s in ('train', 'eval') for r in read_rows(s)}
    assert len(systems) == 1
    return systems.pop()

def configure_tokenizer(tokenizer):
    tokenizer.chat_template = CHAT_TEMPLATE
    tokenizer.padding_side = 'right'
    return tokenizer

def render(tokenizer, messages, generation=False):
    text = tokenizer.apply_chat_template(messages, tokenize=False,
        add_generation_prompt=generation, enable_thinking=False)
    assert '<think>' not in text and '</think>' not in text, 'Thinking tag detected'
    return text
