#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Reproducible CLI runner for Cool_Homura GPT-SoVITS v2Pro training & evaluation.

Runs the exact official webui.py v2Pro stages:
  --stage prep   : 1a (1-get-text) + 1b (2-get-hubert-wav32k + 2-get-sv) + 1c (3-get-semantic)
  --stage sovits : s2_train.py (v2Pro, 8 epochs, batch_size=8, save_every=4)
  --stage gpt    : s1_train.py (s1v3.ckpt, 15 epochs, batch_size=8, save_every=5)
  --stage eval   : Synthesize 5 emotion-ref Japanese test lines + audio/ASR verification
"""
import argparse
import glob
import json
import os
import subprocess
import sys
import time
import wave

import numpy as np
import yaml

REPO = os.path.abspath(os.environ["HOMURA_TTS_ROOT"])
PY = sys.executable

EXP_NAME = "cool_homura_v2pro"
VERSION = "v2Pro"
OPT_DIR = os.path.join(REPO, "logs", EXP_NAME)
TMP_DIR = os.path.join(REPO, "TEMP")

DS_DIR = os.environ["HOMURA_TTS_DATA"]
INP_TEXT = os.path.join(DS_DIR, "labels", "cool_homura_v2pro.list")
INP_WAV_DIR = os.path.join(DS_DIR, "sliced_cool_homura")

BERT_DIR = "GPT_SoVITS/pretrained_models/chinese-roberta-wwm-ext-large"
SSL_DIR = "GPT_SoVITS/pretrained_models/chinese-hubert-base"
SV_PATH = "GPT_SoVITS/pretrained_models/sv/pretrained_eres2netv2w24s4ep4.ckpt"
PRETRAINED_S2G = "GPT_SoVITS/pretrained_models/v2Pro/s2Gv2Pro.pth"
PRETRAINED_S2D = "GPT_SoVITS/pretrained_models/v2Pro/s2Dv2Pro.pth"
PRETRAINED_S1 = "GPT_SoVITS/pretrained_models/s1v3.ckpt"

SOVITS_SAVE_DIR = "SoVITS_weights_v2Pro"
GPT_SAVE_DIR = "GPT_weights_v2Pro"


def base_env(extra=None):
    env = os.environ.copy()
    path_prefix = os.pathsep.join([
        REPO,
        os.path.join(REPO, "runtime"),
        os.path.join(REPO, ".conda"),
        os.path.join(REPO, ".conda", "Library", "bin"),
        os.path.join(REPO, ".conda", "Scripts"),
    ])
    env["PATH"] = path_prefix + os.pathsep + env.get("PATH", "")
    env["PYTHONPATH"] = REPO
    env["PYTHONUTF8"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    env["G2PW"] = "0"
    env["NLTK_DATA"] = os.path.join(REPO, "runtime", "nltk_data")
    env["version"] = VERSION
    env["is_half"] = "True"
    if extra:
        env.update({k: str(v) for k, v in extra.items()})
    return env


def run_cmd(cmd, env, label):
    print(f"\n===== [{label}] =====", flush=True)
    print("CMD:", " ".join(cmd), flush=True)
    t0 = time.time()
    r = subprocess.run(cmd, cwd=REPO, env=env)
    dt = time.time() - t0
    print(f"===== [{label}] rc={r.returncode} elapsed={dt:.1f}s =====", flush=True)
    if r.returncode != 0:
        raise RuntimeError(f"{label} failed with exit code {r.returncode}")
    return dt


def stage_prep():
    os.makedirs(OPT_DIR, exist_ok=True)
    common = {
        "inp_text": INP_TEXT,
        "inp_wav_dir": INP_WAV_DIR,
        "exp_name": EXP_NAME,
        "opt_dir": OPT_DIR,
        "i_part": "0",
        "all_parts": "1",
        "_CUDA_VISIBLE_DEVICES": "0",
    }

    # 1a: text / phoneme
    path_text = os.path.join(OPT_DIR, "2-name2text.txt")
    part_text = os.path.join(OPT_DIR, "2-name2text-0.txt")
    if os.path.exists(part_text):
        os.remove(part_text)
    if os.path.exists(path_text):
        os.remove(path_text)
    run_cmd(
        [PY, "-s", "GPT_SoVITS/prepare_datasets/1-get-text.py"],
        base_env({**common, "bert_pretrained_dir": BERT_DIR}),
        "1a-get-text",
    )
    with open(part_text, "r", encoding="utf-8") as fh:
        lines = [ln for ln in fh.read().strip("\n").split("\n") if ln.strip()]
    os.remove(part_text)
    with open(path_text, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("\n".join(lines) + "\n")
    print(f"[1a] 2-name2text.txt lines = {len(lines)}", flush=True)
    assert len(lines) >= 280, f"Unexpectedly few 1a lines: {len(lines)}"

    # 1b-1: cnhubert + wav32k
    run_cmd(
        [PY, "-s", "GPT_SoVITS/prepare_datasets/2-get-hubert-wav32k.py"],
        base_env({**common, "cnhubert_base_dir": SSL_DIR, "sv_path": SV_PATH}),
        "1b-get-hubert-wav32k",
    )
    n_hub = len(glob.glob(os.path.join(OPT_DIR, "4-cnhubert", "*.pt")))
    n_wav = len(glob.glob(os.path.join(OPT_DIR, "5-wav32k", "*.wav")))
    print(f"[1b-1] 4-cnhubert={n_hub}, 5-wav32k={n_wav}", flush=True)
    assert n_hub >= 280 and n_wav >= 280

    # 1b-2: v2Pro speaker embedding (sv)
    run_cmd(
        [PY, "-s", "GPT_SoVITS/prepare_datasets/2-get-sv.py"],
        base_env({**common, "cnhubert_base_dir": SSL_DIR, "sv_path": SV_PATH}),
        "1b-get-sv-v2Pro",
    )
    n_sv = len(glob.glob(os.path.join(OPT_DIR, "7-sv_cn", "*.pt")))
    print(f"[1b-2] 7-sv_cn={n_sv}", flush=True)
    assert n_sv >= 280

    # 1c: semantic tokens
    path_sem = os.path.join(OPT_DIR, "6-name2semantic.tsv")
    part_sem = os.path.join(OPT_DIR, "6-name2semantic-0.tsv")
    if os.path.exists(part_sem):
        os.remove(part_sem)
    if os.path.exists(path_sem):
        os.remove(path_sem)
    run_cmd(
        [PY, "-s", "GPT_SoVITS/prepare_datasets/3-get-semantic.py"],
        base_env({
            **common,
            "pretrained_s2G": PRETRAINED_S2G,
            "s2config_path": "GPT_SoVITS/configs/s2v2Pro.json",
        }),
        "1c-get-semantic",
    )
    with open(part_sem, "r", encoding="utf-8") as fh:
        sem_lines = [ln for ln in fh.read().strip("\n").split("\n") if ln.strip()]
    os.remove(part_sem)
    with open(path_sem, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("item_name\tsemantic_audio\n" + "\n".join(sem_lines) + "\n")
    print(f"[1c] 6-name2semantic.tsv data rows = {len(sem_lines)}", flush=True)
    assert len(sem_lines) >= 280
    print("STAGE PREP PASSED!", flush=True)


def stage_sovits(epochs=8, batch_size=8, save_every=4):
    os.makedirs(TMP_DIR, exist_ok=True)
    os.makedirs(os.path.join(OPT_DIR, f"logs_s2_{VERSION}"), exist_ok=True)
    os.makedirs(os.path.join(REPO, SOVITS_SAVE_DIR), exist_ok=True)

    cfg_src = os.path.join(REPO, "GPT_SoVITS", "configs", "s2v2Pro.json")
    data = json.load(open(cfg_src, encoding="utf-8"))
    data["train"]["batch_size"] = batch_size
    data["train"]["epochs"] = epochs
    data["train"]["text_low_lr_rate"] = 0.4
    data["train"]["pretrained_s2G"] = PRETRAINED_S2G
    data["train"]["pretrained_s2D"] = PRETRAINED_S2D
    data["train"]["if_save_latest"] = True
    data["train"]["if_save_every_weights"] = True
    data["train"]["save_every_epoch"] = save_every
    data["train"]["gpu_numbers"] = "0"
    data["train"]["grad_ckpt"] = False
    data["train"]["lora_rank"] = 32
    data["train"]["fp16_run"] = True
    data["model"]["version"] = VERSION
    data["data"]["exp_dir"] = data["s2_ckpt_dir"] = OPT_DIR
    data["save_weight_dir"] = SOVITS_SAVE_DIR
    data["name"] = EXP_NAME
    data["version"] = VERSION

    cfg_path = os.path.join(TMP_DIR, f"{EXP_NAME}_s2.json")
    with open(cfg_path, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2)

    dt = run_cmd(
        [PY, "-s", "GPT_SoVITS/s2_train.py", "--config", cfg_path],
        base_env({"_CUDA_VISIBLE_DEVICES": "0"}),
        f"SoVITS-v2Pro-{epochs}ep",
    )
    weights = sorted(glob.glob(os.path.join(REPO, SOVITS_SAVE_DIR, f"{EXP_NAME}*.pth")))
    print("SoVITS saved weights:", weights, flush=True)
    assert weights, "No SoVITS weights saved!"
    return dt, weights


def stage_gpt(epochs=15, batch_size=8, save_every=5):
    os.makedirs(TMP_DIR, exist_ok=True)
    os.makedirs(os.path.join(OPT_DIR, f"logs_s1_{VERSION}"), exist_ok=True)
    os.makedirs(os.path.join(REPO, GPT_SAVE_DIR), exist_ok=True)

    cfg_src = os.path.join(REPO, "GPT_SoVITS", "configs", "s1longer-v2.yaml")
    data = yaml.load(open(cfg_src, encoding="utf-8"), Loader=yaml.FullLoader)
    data["train"]["batch_size"] = batch_size
    data["train"]["epochs"] = epochs
    data["train"]["precision"] = "16-mixed"
    data["pretrained_s1"] = PRETRAINED_S1
    data["train"]["save_every_n_epoch"] = save_every
    data["train"]["if_save_every_weights"] = True
    data["train"]["if_save_latest"] = True
    data["train"]["if_dpo"] = False
    data["train"]["half_weights_save_dir"] = GPT_SAVE_DIR
    data["train"]["exp_name"] = EXP_NAME
    data["train_semantic_path"] = os.path.join(OPT_DIR, "6-name2semantic.tsv")
    data["train_phoneme_path"] = os.path.join(OPT_DIR, "2-name2text.txt")
    data["output_dir"] = os.path.join(OPT_DIR, f"logs_s1_{VERSION}")

    cfg_path = os.path.join(TMP_DIR, f"{EXP_NAME}_s1.yaml")
    with open(cfg_path, "w", encoding="utf-8") as fh:
        yaml.dump(data, fh, default_flow_style=False, allow_unicode=True)

    dt = run_cmd(
        [PY, "-s", "GPT_SoVITS/s1_train.py", "--config_file", cfg_path],
        base_env({"_CUDA_VISIBLE_DEVICES": "0", "hz": "25hz"}),
        f"GPT-s1-{epochs}ep",
    )
    weights = sorted(glob.glob(os.path.join(REPO, GPT_SAVE_DIR, f"{EXP_NAME}*.ckpt")))
    print("GPT saved weights:", weights, flush=True)
    assert weights, "No GPT weights saved!"
    return dt, weights


def pick_latest_weight(pattern):
    files = glob.glob(pattern)
    assert files, f"No weights matching {pattern}"
    files.sort(key=os.path.getmtime)
    return files[-1]


def stage_eval():
    sovits_w = pick_latest_weight(os.path.join(REPO, SOVITS_SAVE_DIR, f"{EXP_NAME}*.pth"))
    gpt_w = pick_latest_weight(os.path.join(REPO, GPT_SAVE_DIR, f"{EXP_NAME}*.ckpt"))
    print(f"Evaluating:\n  SoVITS: {sovits_w}\n  GPT:    {gpt_w}", flush=True)

    eval_root = os.path.join(REPO, "_deploy", "eval_cool_homura_v2pro")
    os.makedirs(eval_root, exist_ok=True)

    tests = [
        ("neutral", "見滝原市で起きていることは、あなたが思っているほど単純ではないわ。"),
        ("serious", "私が何度時間を繰り返しても、まどかだけは必ず守り抜いてみせる。"),
        ("silent", "……そう。これ以上、あなたに話すことはないわ。"),
        ("look_away", "忠告はしたはずよ。これ以上関わらない方がいい。"),
        ("soft", "まどか、無理はしないで。あなたのそばには、私がいるから。"),
    ]

    results = []
    for emo, target_text in tests:
        ref_wav = os.path.join(DS_DIR, "emotion_refs", f"{emo}.wav")
        ref_txt = os.path.join(DS_DIR, "emotion_refs", f"{emo}.txt")
        out_dir = os.path.join(eval_root, emo)
        os.makedirs(out_dir, exist_ok=True)
        tgt_txt = os.path.join(out_dir, "target.txt")
        with open(tgt_txt, "w", encoding="utf-8") as fh:
            fh.write(target_text)

        env = base_env({
            "sovits_path": sovits_w,
            "gpt_path": gpt_w,
            "_CUDA_VISIBLE_DEVICES": "0",
        })
        dt = run_cmd(
            [
                PY,
                "GPT_SoVITS/inference_cli.py",
                "--gpt_model", gpt_w,
                "--sovits_model", sovits_w,
                "--ref_audio", ref_wav,
                "--ref_text", ref_txt,
                "--ref_language", "日文",
                "--target_text", tgt_txt,
                "--target_language", "日文",
                "--output_path", out_dir,
            ],
            env,
            f"eval-{emo}",
        )
        out_wav = os.path.join(out_dir, "output.wav")
        assert os.path.isfile(out_wav), f"Missing output wav: {out_wav}"
        with wave.open(out_wav, "rb") as wf:
            ch = wf.getnchannels()
            sw = wf.getsampwidth()
            sr = wf.getframerate()
            nf = wf.getnframes()
            dur = nf / float(sr)
            raw = np.frombuffer(wf.readframes(nf), dtype=np.int16).astype(np.float32) / 32768.0
            rms = float(np.sqrt(np.mean(raw ** 2))) if raw.size else 0.0
            peak = float(np.max(np.abs(raw))) if raw.size else 0.0
        results.append({
            "emotion": emo,
            "target_ja": target_text,
            "wav": out_wav,
            "sr": sr,
            "channels": ch,
            "duration_s": round(dur, 2),
            "rms": round(rms, 4),
            "peak": round(peak, 4),
            "synth_s": round(dt, 2),
        })

    # Round-trip Whisper large-v3 intelligibility check
    from faster_whisper import WhisperModel
    model_dir = os.path.join(REPO, "tools", "asr", "models", "faster-whisper-large-v3")
    wm = WhisperModel(model_dir, device="cuda", compute_type="float16")
    for r in results:
        segs, _ = wm.transcribe(
            r["wav"], language="ja", beam_size=5, vad_filter=True,
            condition_on_previous_text=False, temperature=0.0,
            initial_prompt="鹿目まどか、暁美ほむら、見滝原市、魔法少女。",
        )
        segs = list(segs)
        r["roundtrip_asr_ja"] = "".join(s.text for s in segs).strip()
        r["roundtrip_lp"] = round(sum(s.avg_logprob for s in segs) / len(segs), 3) if segs else -9.0
        print(f"[EVAL {r['emotion']}] dur={r['duration_s']}s rms={r['rms']} lp={r['roundtrip_lp']} | tgt={r['target_ja']} | asr={r['roundtrip_asr_ja']}", flush=True)

    meta = {
        "sovits_weight": sovits_w,
        "gpt_weight": gpt_w,
        "samples": results,
    }
    meta_path = os.path.join(eval_root, "eval_results.json")
    with open(meta_path, "w", encoding="utf-8") as fh:
        json.dump(meta, fh, ensure_ascii=False, indent=2)
    print(f"Saved eval results -> {meta_path}", flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--stage", choices=["prep", "sovits", "gpt", "eval"], required=True)
    args = ap.parse_args()
    if args.stage == "prep":
        stage_prep()
    elif args.stage == "sovits":
        stage_sovits()
    elif args.stage == "gpt":
        stage_gpt()
    elif args.stage == "eval":
        stage_eval()


if __name__ == "__main__":
    main()
