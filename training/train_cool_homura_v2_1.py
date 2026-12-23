"""Train Cool_Homura v2.1 QLoRA adapter (v1 zero-OOC cold persona + v2 5-identity multi-turn memory)."""

import csv
import hashlib
import importlib.metadata
import json
from pathlib import Path
import sys
import time

V21_DIR = Path(__file__).resolve().parent
DATA_DIR = V21_DIR.parent / "local" / "v2_1_data"
OUTPUT = V21_DIR.parent / "local" / "outputs" / "cool_homura_v2_1_lora"

sys.path.insert(0, str(V21_DIR))
from homura_common import MAX_SEQ_LENGTH, MODEL, configure_tokenizer, render, setup_environment  # noqa: E402

setup_environment()
import unsloth  # noqa: E402, F401
from unsloth import FastLanguageModel  # noqa: E402
from unsloth.chat_templates import train_on_responses_only  # noqa: E402
import torch  # noqa: E402
from datasets import Dataset  # noqa: E402
from transformers import DataCollatorForSeq2Seq, TrainerCallback, set_seed  # noqa: E402
from trl import SFTConfig, SFTTrainer  # noqa: E402


def write_json(path: Path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2, default=str), encoding="utf-8")


class Progress(TrainerCallback):
    def on_log(self, args, state, control, logs=None, **kwargs):
        with (OUTPUT / "progress.jsonl").open("a", encoding="utf-8") as f:
            f.write(json.dumps({"step": state.global_step, **(logs or {})}) + "\n")
        print("PROGRESS", state.global_step, logs, flush=True)


def prepare(tokenizer, filename: str):
    path = DATA_DIR / filename
    rows = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
    records, lengths = [], []
    for row in rows:
        text = render(tokenizer, row["messages"])
        ids = tokenizer(text, add_special_tokens=False)["input_ids"]
        lengths.append(len(ids))
        records.append({
            "input_ids": ids[:MAX_SEQ_LENGTH],
            "attention_mask": [1] * min(len(ids), MAX_SEQ_LENGTH),
        })
    return Dataset.from_list(records), {
        "rows": len(rows),
        "max_tokens": max(lengths),
        "truncated_rows": sum(x > MAX_SEQ_LENGTH for x in lengths),
    }


def audit(tokenizer, dataset):
    header = tokenizer("<|im_start|>assistant\n", add_special_tokens=False)["input_ids"]
    eos = tokenizer.convert_tokens_to_ids("<|im_end|>")
    start = tokenizer.convert_tokens_to_ids("<|im_start|>")
    supervised = 0
    for row in dataset:
        ids, labels = row["input_ids"], row["labels"]
        expected = [-100] * len(ids)
        for i in range(len(ids)):
            if ids[i:i + len(header)] != header:
                continue
            j = i + len(header)
            while j < len(ids) and ids[j] != start:
                expected[j] = ids[j]
                if ids[j] == eos:
                    break
                j += 1
        assert labels == expected, "Assistant loss mask mismatch"
        assert any(x != -100 for x in labels), "Fully masked sample"
        supervised += sum(x != -100 for x in labels)
    return {"rows_checked": len(dataset), "supervised_tokens": supervised, "exact_mask_match": True}


def main():
    if (OUTPUT / "training_summary.json").exists():
        raise RuntimeError("Completed v2.1 output already exists; pick a new output directory.")
    OUTPUT.mkdir(parents=True, exist_ok=True)
    set_seed(42)
    started = time.time()
    torch.cuda.reset_peak_memory_stats()

    model, tokenizer = FastLanguageModel.from_pretrained(
        model_name=str(MODEL),
        max_seq_length=MAX_SEQ_LENGTH,
        dtype=torch.bfloat16,
        load_in_4bit=True,
        local_files_only=True,
    )
    configure_tokenizer(tokenizer)
    model = FastLanguageModel.get_peft_model(
        model,
        r=16,
        lora_alpha=32,
        lora_dropout=0,
        bias="none",
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
        use_gradient_checkpointing="unsloth",
        random_state=42,
    )

    train, train_stats = prepare(tokenizer, "cool_homura_v2_1_train.jsonl")
    evaluate, eval_stats = prepare(tokenizer, "cool_homura_v2_1_eval.jsonl")

    config = SFTConfig(
        output_dir=str(OUTPUT),
        max_length=MAX_SEQ_LENGTH,
        per_device_train_batch_size=2,
        per_device_eval_batch_size=1,
        gradient_accumulation_steps=8,
        num_train_epochs=3,
        learning_rate=1e-4,
        lr_scheduler_type="cosine",
        warmup_ratio=0.05,
        weight_decay=0.01,
        optim="adamw_8bit",
        bf16=True,
        fp16=False,
        eval_strategy="steps",
        eval_steps=15,
        save_strategy="steps",
        save_steps=15,
        save_total_limit=3,
        load_best_model_at_end=True,
        metric_for_best_model="eval_loss",
        greater_is_better=False,
        logging_steps=5,
        seed=42,
        data_seed=42,
        report_to="none",
        packing=False,
        padding_free=False,
        dataset_num_proc=1,
        dataset_kwargs={"skip_prepare_dataset": True},
        dataloader_num_workers=0,
        gradient_checkpointing=True,
        eval_accumulation_steps=1,
        prediction_loss_only=True,
        disable_tqdm=True,
    )
    trainer = SFTTrainer(
        model=model,
        processing_class=tokenizer,
        args=config,
        train_dataset=train,
        eval_dataset=evaluate,
        data_collator=DataCollatorForSeq2Seq(
            tokenizer=tokenizer, padding=True, label_pad_token_id=-100, pad_to_multiple_of=8
        ),
        callbacks=[Progress()],
    )
    trainer = train_on_responses_only(
        trainer,
        instruction_part="<|im_start|>user\n",
        response_part="<|im_start|>assistant\n",
        force_match=True,
        num_proc=1,
    )

    checks = {
        "train": train_stats | audit(tokenizer, trainer.train_dataset),
        "eval": eval_stats | audit(tokenizer, trainer.eval_dataset),
        "thinking_tags": 0,
    }
    batch = trainer.data_collator([trainer.train_dataset[0], trainer.train_dataset[1]])
    assert (batch["labels"][batch["attention_mask"] == 0] == -100).all()
    checks["padding_labels_masked"] = True
    write_json(OUTPUT / "data_audit.json", checks)

    provenance = {
        "base_model": str(MODEL),
        "versions": {n: importlib.metadata.version(n) for n in ["torch", "unsloth", "trl", "transformers", "peft", "datasets"]},
        "sha256": {
            str(p): hashlib.sha256(p.read_bytes()).hexdigest()
            for p in [DATA_DIR / "cool_homura_v2_1_train.jsonl", DATA_DIR / "cool_homura_v2_1_eval.jsonl", Path(__file__)]
        },
        "gpu": torch.cuda.get_device_name(),
        "config": config.to_dict(),
    }
    write_json(OUTPUT / "run_config.json", provenance)
    print("DATA_AUDIT", checks, flush=True)

    result = trainer.train()
    best = OUTPUT / "best_adapter"
    trainer.save_model(str(best))
    tokenizer.save_pretrained(str(best))
    (best / "system_prompt.txt").write_text(
        "你是《魔法少女小圆》中的晓美焰（v2.1 零OOC冷酷性格 + 5身份多轮记忆融合版）。", encoding="utf-8"
    )

    logs = trainer.state.log_history
    write_json(OUTPUT / "log_history.json", logs)
    with (OUTPUT / "metrics.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["step", "train_loss", "eval_loss"])
        by_step = {}
        for row in logs:
            if "step" in row:
                by_step.setdefault(row["step"], {}).update(row)
        for step in sorted(by_step):
            r = by_step[step]
            if "loss" in r or "eval_loss" in r:
                w.writerow([step, r.get("loss", ""), r.get("eval_loss", "")])

    summary = {
        "best_checkpoint": trainer.state.best_model_checkpoint,
        "best_step": next((r["step"] for r in logs if r.get("eval_loss") == trainer.state.best_metric), None),
        "best_eval_loss": trainer.state.best_metric,
        "total_steps": trainer.state.global_step,
        "peak_allocated_gib": torch.cuda.max_memory_allocated() / 1024**3,
        "peak_reserved_gib": torch.cuda.max_memory_reserved() / 1024**3,
        "elapsed_seconds": time.time() - started,
        "train_metrics": result.metrics,
        "best_adapter": str(best),
    }
    write_json(OUTPUT / "training_summary.json", summary)
    md = [
        "# Cool_Homura v2.1 Zero-OOC + Multi-Identity Multi-Turn LoRA",
        "",
        "```json",
        json.dumps(summary, ensure_ascii=False, indent=2),
        "```",
        "",
        "| step | train_loss | eval_loss |",
        "| --- | --- | --- |",
    ]
    for step in sorted(by_step):
        r = by_step[step]
        if "loss" in r or "eval_loss" in r:
            md.append(f"| {step} | {r.get('loss', '')} | {r.get('eval_loss', '')} |")
    (OUTPUT / "training_report.md").write_text("\n".join(md), encoding="utf-8")
    print("TRAINING_SUMMARY", json.dumps(summary, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
