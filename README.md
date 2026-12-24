# Cool Homura · 晓美焰互动桌面

一个可以和晓美焰对话的非官方同人项目。移动鼠标，她会跟随你的视线。发一句「窗外有什么？」，看看她的目光如何移开，再慢慢转回来。

**[下载本地演示包](https://github.com/zhanfan-818/Cool_Homura/releases/latest/download/Cool_Homura-demo.zip)**　·　[在线体验](https://zhanfan-dsh.top/homura/)　·　[接入自己的模型](docs/setup.md)　·　[训练与实验结果](docs/experiments.md)

![本地演示实拍，左侧是撩发立绘，右侧是以普通路人身份发起的对话](docs/preview.png)

**[v1.1.3 眨眼与发尾对照](docs/blink.png)**　左侧为调整前，右侧为调整后。转头时刘海尖端跟随眼角，闭眼时收起残留的虹膜颜色。

**[v1.1.2 发丝纹理对照](docs/tuck-ink.png)**　加载画面与动态立绘共用指间的发丝和阴影。原始 PNG 保持不变。

**[v1.1.1 撩发细节对照](docs/pinch.png)**　转头时，指尖和夹住的发丝一起移动，发尾仍可独立摆动。

**v1.1.0 立绘对照**　[撩发](docs/magical_flip-compare.png) · [站姿](docs/magical-compare.png)

三栏对照图从左到右依次是静态底图、改动前和改动后。对照时固定了视线、头部角度和镜头尺寸。实际运行时，眨眼、发梢摆动和说话口型仍由独立图层驱动。

## 第一次玩

1. 安装 [Python](https://www.python.org/downloads/)（建议 3.11 或更新版本），Windows 安装时勾选将 Python 加入 PATH。
2. 下载上面的 **Cool_Homura-demo.zip** 并完整解压到可写目录。Windows 双击 **start_demo.bat**，其他系统在解压目录运行 `python3 demo.py`。
3. 首次启动需联网安装 Python 依赖。浏览器自动打开 [本地页面](http://127.0.0.1:8001/)，使用期间保留终端窗口，按 Ctrl+C 退出。

先用「普通路人」发送「你好」，再切换为「鹿目圆」说同一句话。切换身份会清空对话。点击立绘上方的姿势名称可在撩发和自然站姿间切换。还可以试试「有危险吗？」或「沉默」。

| 入口 | 能体验什么 | 需要准备什么 |
| --- | --- | --- |
| 本地演示包 | 两套立绘、五种身份、表情与预设对话 | Python，无需独立显卡 |
| 在线网页 | 网页展示与远程服务状态 | 模型和语音取决于制作人的主机是否在线 |
| 自建服务 | 自由对话、可选日语朗读和口型联动 | 自己的对话接口，语音另配 |

**看到 DEMO 时，回复由预设规则生成。** 演示包没有模型权重、训练语料或参考音频，语音显示未就绪属正常现象。在线网页会将输入发到远程服务，请勿输入私人信息。

## 想读代码或自己改

从源码运行需要 Python 和 Node.js（建议 22 或更新版本）。首次启动会自动安装项目依赖并构建网页。

```sh
git clone https://github.com/zhanfan-818/Cool_Homura.git
cd Cool_Homura
python demo.py
```

- **角色为什么会动？** [前端控制器](frontend/src/controller.js) 把表情、视线和动作组合起来，[分层渲染器](frontend/src/magical_rig.js) 用 PixiJS 驱动 PNG 图层。两套立绘使用自定义绑定，无需 Cubism SDK。
- **一句话怎么变成声音？** [对话服务](backend/app.py) 处理身份与历史，[语音模块](backend/tts_service.py) 对接翻译与 GPT-SoVITS。[接入和排错](docs/setup.md) 说明了每个端口的用途。
- **模型能记住什么？** [实验记录](docs/experiments.md) 对比了基座与三版微调模型，也列出了记错人物的反例类型。[训练目录](training/) 提供脚本和数据格式。

## 授权

自有源码按 [GPL-3.0-only](LICENSE) 开源。分发修改版时请按许可证提供相应源码。**两套立绘、图标和预览图另有[素材使用说明](ASSETS.md)**。角色与原作相关权利归各自权利人所有，本项目与原作官方无关联。
