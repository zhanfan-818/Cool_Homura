# 自备数据训练

只体验网页可直接返回[首页](../README.md)。此目录包含研究脚本，演示环境不安装 GPU 依赖。请使用自己有权使用的模型、语料与录音。

## 文本模型

在单独的 CUDA 环境准备 PyTorch、Unsloth、Transformers、Datasets、TRL、PEFT 和 bitsandbytes。将基座放入 local/models/Qwen3-8B，准备 local/v2_1_data/cool_homura_v2_1_train.jsonl 与同目录的 cool_homura_v2_1_eval.jsonl。建议先按完整会话分组再切分，避免相邻轮次跨集合。

每行是一个 UTF-8 JSON 对象。例如以下为格式示意。

```json
{"messages":[{"role":"system","content":"请简短回答。"},{"role":"user","content":"现在能出门吗？"},{"role":"assistant","content":"带上伞。"}]}
```

从仓库根目录运行 `python training/train_cool_homura_v2_1.py`。脚本会检查回复掩码。检查截断统计，确保有效回复没有被截掉。最佳权重输出到 local/outputs/cool_homura_v2_1_lora/best_adapter，可传给 [模型服务](../docs/setup.md) 的 --adapter 参数。

chat_test.py 与 eval_suite.py 为早期 v1 调试工具，默认读取 local/outputs/cool_homura_v1_lora/best_adapter 和 local/homura_text_dataset/qwen3_lora/ 下的 cool_homura_train.jsonl、cool_homura_eval.jsonl。它们与下文实验记录的评测口径不同。

## 语音模型

train_cool_homura_v2pro.py 依赖外部 GPT-SoVITS 工程及已整理的语音数据，分别由 HOMURA_TTS_ROOT 和 HOMURA_TTS_DATA 指定。使用前核对脚本中的目录布局和配置样例。仓库没有附带原始语音、标注、训练环境或权重，无法直接复现原角色音色。

[查看历史实验和局限](../docs/experiments.md)
