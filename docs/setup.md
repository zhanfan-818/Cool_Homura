# 从预设演示切换到自由对话

先运行 `python demo.py --setup-only`，准备独立的 .venv 和网页。已经打开演示窗口时先用 Ctrl+C 退出。demo.py 每次都会启用演示模式，连接真实模型时请直接启动 API。

## 接入已有的聊天服务

以下命令在仓库根目录的 PowerShell 中运行。把地址和模型名改成你的 OpenAI 兼容服务所使用的值。接口需支持 /v1/chat/completions。

```powershell
$env:HOMURA_DEMO="0"
$env:QWEN_BASE_URL="http://127.0.0.1:8000/v1"
$env:QWEN_MODEL="Cool_Homura"
.\.venv\Scripts\python.exe -m uvicorn backend.app:app --host 127.0.0.1 --port 8001
```

浏览器打开 http://127.0.0.1:8001/ 。需要认证时在启动前设置环境变量 QWEN_API_KEY，不要写入仓库。输入会发往所配置的地址。默认仅供本机使用，请勿将本机服务直接暴露到公网。

## 用自己的 Qwen3 权重

在单独的 GPU 环境中准备兼容的 PyTorch、Unsloth 和 Transformers。将 Qwen3-8B 放在 local/models/Qwen3-8B，适配器放在 local/best_adapter。在另一个终端启动 `python backend/qwen_server.py`，也可以用 `--adapter` 指定适配器目录。这个进程监听 8000 端口。模型使用离线加载，缺文件时不会自动下载。普通聊天接口可以替代它的聊天功能，专用日语翻译接口需要另行适配。

## 加上日语朗读

单独准备 GPT-SoVITS v2Pro 服务和有权使用的音频。默认服务地址为 http://127.0.0.1:9880，可用 HOMURA_TTS_URL 更改。在 local/emotion_refs 下准备 neutral、serious、silent、look_away、soft 五组同名 .wav 和 .txt 日语参考录音及对应文字。配置样例见 [语音配置](../training/tts_cool_homura_v2pro.yaml)，权重路径须与实际文件一致。

[Windows 桌面启动器](../app_launcher.py) 供本地全套服务使用，依赖 Edge 或 Chrome。通过 HOMURA_MODEL_PYTHON 指向模型环境的 python.exe，通过 HOMURA_TTS_ROOT 指向语音工程，配置文件放在该目录的 _deploy/tts_cool_homura_v2pro.yaml。首次体验请使用演示入口。

## 调试和测试

- 端口被占用时可运行 `python demo.py --port 8010`。禁止自动打开浏览器可加 `--no-browser`。
- 修改网页后执行 `npm --prefix frontend run build` 并刷新。演示压缩包用户需要先安装 Node.js 并执行 `npm --prefix frontend ci`。
- 前端测试运行 `npm --prefix frontend test`，后端在已安装依赖的虚拟环境中运行 `python -m unittest discover -s tests`。部分测试依赖可选的旧版 Cubism 文件，未提供时会跳过。
- 报告问题时请附系统、浏览器、复现步骤和已脱敏的报错。不要附密钥、私聊记录或语音样本。
