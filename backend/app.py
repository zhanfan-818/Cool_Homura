"""Local, stateless Cool_Homura text/expression API. Never loads model assets."""
import os
import re
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal
import json
from collections import OrderedDict
from difflib import SequenceMatcher

import httpx
from urllib.parse import quote

from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from backend.remote_tunnel import RemoteTunnelManager
from backend.tts_service import HomuraTTSService, TTSUnavailableError

CONTRACT = json.loads((Path(__file__).parents[1] / "contracts/protocol.json").read_text(encoding="utf-8"))
ALIASES = CONTRACT["aliases"]
EXPRESSION_NAMES = Literal["neutral", "silent", "look_away", "serious", "soft", "uneasy", "resolve"]
TAG = re.compile(r"(?:（([^（）()\r\n]{1,24})）|\(([^（）()\r\n]{1,24})\))")
EXTENDED_STAGE_CUES: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("serious", ("警觉", "警惕", "警戒", "皱眉", "蹙眉", "凝视", "冷冷", "锐利", "审视", "紧盯", "神色一凝", "神色凝重", "眼神一凛", "眼神一冷", "压低声音")),
    ("look_away", ("环顾", "看窗外", "望向窗外", "看向别处", "移开视线", "移开目光", "别开视线", "别过脸", "侧过头", "偏过头", "转过头", "望向远方", "看向一旁", "扫视")),
    ("silent", ("沉默", "垂下眼", "垂眸", "低头", "闭上眼", "闭目", "停顿", "轻叹", "叹气", "静静", "不语", "沉思", "迟疑", "犹豫", "顿了顿")),
    ("neutral", ("平静", "点头", "颔首", "抬眸", "抬头", "直视", "转身", "站定", "摇头")),
    ("soft", ("柔和", "轻笑", "浅笑", "微微笑")),
    ("uneasy", ("忧虑", "担忧", "蹙眉不安", "心神不宁")),
    ("resolve", ("坚定", "决意", "凛然", "眼神坚定")),
)
_HAS_SPEECH = re.compile(r"[\u4e00-\u9fffA-Za-z0-9]")
_OOC_LEAK_RE = re.compile(
    r"(?:AI助手|人工智能(?:助手)?|大(?:语言)?模型|语言模型|聊天机器人|智能助手|虚拟助手|"
    r"通义千问|Qwen|ChatGPT|OpenAI|系统提示词|提示词设定|prompt|"
    r"(?:我是|作为|本)(?:一个|一名|款)?\s*(?:AI|模型|助手|程序)|"
    r"不属于任何模型|不是AI模型|扮演任何角色|请重新描述你的问题|超出(?:我的)?能力范围|"
    r"```|\b(?:def |class |function |#include|public static|console\.log|int\s+main|import\s+\w+|for\s*\(\s*int\b)|"
    r"时间复杂度|空间复杂度|依次比较相邻元素|交换位置.{0,8}直到|算法(?:原理|步骤)如下|代码示例|代码如下)",
    re.IGNORECASE,
)
OOC_FALLBACKS: dict[str, str] = {
    "madoka": "（沉默片刻）小圆，这种事我平时不太了解。别太勉强自己了，回教室后我可以陪你一起翻资料。",
    "kyoko": "（移开视线）少拿这种莫名其妙的话题浪费时间。有魔女的情报就直说。",
    "mami": "（微皱眉）前辈说的话我听不太明白。如果没别的事，我就先继续巡逻了。",
    "sayaka": "（警惕）你在说什么莫名其妙的东西？我没工夫陪你胡闹，别惹麻烦。",
    "stranger": "（微皱眉）你在说些什么莫名其妙的话。我只是晓美焰，没兴趣陪你胡闹，请离开吧。",
}


def is_ooc_reply(text: str) -> bool:
    """Detect meta-AI self-disclosure, assistant boilerplate, or code/algorithm leaks."""
    return bool(_OOC_LEAK_RE.search(text or ""))


_REPEAT_STRIP_RE = re.compile(r"[\s。！？，、….,!?~—\-“”\"'‘’：:；;（）()]")
REPEAT_FALLBACKS: dict[str, tuple[str, ...]] = {
    "madoka": (
        "（沉默片刻）小圆，你已经问过一次了。是不是还在担心刚才的事？",
        "（微皱眉）小圆，别一直反复纠结同一句话，我们先离开这里好吗？",
        "（凝视）……有我在，不用怕。先跟我回去休息吧。",
    ),
    "kyoko": (
        "（微皱眉）同一个问题问一遍就够了，少磨蹭。",
        "（移开视线）懒得再搭理你，自己看着办吧。",
        "（微皱眉）没别的事就各自散了，别站着烦我。",
        "（沉默）……随便你。",
    ),
    "mami": (
        "（看向窗外）前辈，同样的话说再多也没有意义。",
        "（移开视线）我还有事，失陪了。",
        "（微皱眉）前辈，我的态度不会再变，请便吧。",
        "（沉默片刻）……我没什么要补充的了。",
    ),
    "sayaka": (
        "（微皱眉）没完没了地重复同一句话，你不累吗？",
        "（移开视线）我没空听你啰嗦，有事自己看着办。",
        "（警惕）闭嘴，别再缠着我废话了。",
        "（沉默）……",
    ),
    "stranger": (
        "（移开视线）走吧。别再浪费彼此的时间。",
        "（微皱眉）同样的话我不想再听一遍。请离开。",
        "（警惕）还站在这里干什么？别再跟着我。",
        "（沉默）……",
    ),
}
_STRANGER_WARM_CARE_RE = re.compile(
    r"(?:路上小心|早点回去|早点休息|注意安全|别着凉|保重|那就好|别在路上逗留|一路顺风|晚安|欢迎再来|不客气|不用谢)"
)
_STRANGER_SPAM_POLITE_RE = re.compile(
    r"^(?:嗯|好|可以|没问题)|(?:天黑之前|左转|右转|车站方向)"
)
_MEMORY_RECALL_RE = re.compile(
    r"(?:什么名字|叫什么|丢了什么|还记得|哪个位置|刚才我说|复述)"
)
_MEMORY_DODGE_RE = re.compile(r"(?:不记得|忘了|记不清|没记住)")
_MEMORY_OR_DIRECTION_RE = re.compile(
    r"(?:怎么走|在哪|哪边|什么名字|叫什么|丢了什么|还记得|哪个位置|刚才我说|复述)"
)


def is_overly_patient_stranger_reply(
    identity: str,
    message: str,
    text: str,
    turn_index: int,
    user_repeats: int,
) -> bool:
    """Reject warm/caring farewell clichés or polite spam compliance toward strangers."""
    if identity != "stranger":
        return False
    if _MEMORY_OR_DIRECTION_RE.search(message or ""):
        return False
    if (turn_index >= 1 or user_repeats >= 1) and _STRANGER_WARM_CARE_RE.search(text or ""):
        return True
    if user_repeats >= 2 and _STRANGER_SPAM_POLITE_RE.search(text or ""):
        return True
    return False


def build_patience_state_note(
    identity: str,
    history: list["HistoryMessage"],
    user_repeats: int,
    message: str = "",
) -> str:
    """Compute monotonic patience-decay instruction for non-Madoka identities."""
    if identity == "madoka":
        return ""
    if len(history) >= 2 and _MEMORY_RECALL_RE.search(message or ""):
        return (
            "\n【记忆核对】对方正在核对前文说过的具体信息。请保持冷淡疏离的口吻，"
            "但必须把前文提到的人名、物品特征、编号与地点准确无误地复述出来（绝不能说“我不记得”“忘了”或敷衍跳过）。"
        )
    turn_index = sum(1 for item in history if item.role == "user") + 1
    if turn_index == 1 and user_repeats == 0:
        return ""
    if turn_index == 2 and user_repeats == 0:
        return (
            "\n【当前状态：第 2 轮，耐心下降】对方仍在搭话。不要寒暄或流露关心"
            "（绝不说“路上小心”“早点回去”“那就好”等），语气比上一轮更冷淡简短，允许消极打发。"
        )
    return (
        f"\n【当前状态：第 {turn_index} 轮，耐心耗尽】对方持续纠缠或重复提问。"
        "你的耐心已耗尽且绝不回升：绝不说任何客气、关心或“嗯/好”顺从的话，绝不主动指路或叮嘱，"
        "只用极简冷硬催离、不耐烦反问或“……”冷处理。"
    )


def _normalize_for_repeat(text: str) -> str:
    return _REPEAT_STRIP_RE.sub("", (text or "").strip().lower())


def is_repetitive_reply(text: str, prior_assistant_texts: list[str]) -> bool:
    """Detect verbatim repeats, punctuation variants, or high-similarity parrot loops."""
    if not prior_assistant_texts:
        return False
    if not _HAS_SPEECH.search(text or ""):
        return not _HAS_SPEECH.search(prior_assistant_texts[-1] or "")
    norm = _normalize_for_repeat(text)
    if not norm:
        return True
    recent_norms = [_normalize_for_repeat(p) for p in prior_assistant_texts if _HAS_SPEECH.search(p or "")][-4:]
    for prev in recent_norms:
        if not prev:
            continue
        if norm == prev:
            return True
        if min(len(norm), len(prev)) >= 6 and (norm in prev or prev in norm):
            return True
        if SequenceMatcher(None, norm, prev).ratio() >= 0.78:
            return True
    return False


def count_user_repeats(message: str, history: list["HistoryMessage"]) -> int:
    """Count prior user turns in history matching or nearly matching the current message."""
    norm = _normalize_for_repeat(message)
    if not norm:
        return 0
    count = 0
    for item in history:
        if item.role != "user":
            continue
        prev = _normalize_for_repeat(item.content)
        if prev and (prev == norm or SequenceMatcher(None, norm, prev).ratio() >= 0.88):
            count += 1
    return count


def pick_repeat_fallback(identity: str, prior_assistant_texts: list[str]) -> str:
    """Choose the next non-repeating in-character escalation fallback for this identity."""
    candidates = REPEAT_FALLBACKS[identity]
    for candidate in candidates:
        cand_text, _, _ = parse_actions(candidate)
        if not is_repetitive_reply(cand_text, prior_assistant_texts):
            return candidate
    return candidates[-1]


USER_IDENTITIES = Literal["madoka", "kyoko", "mami", "sayaka", "stranger"]
DEFAULT_IDENTITY = "madoka"
CORE_PROMPT = (
    "你是冷静克制的晓美焰，是见泷原中学的学生与魔法少女，绝不是AI、模型或工具。\n"
    "你历经无数次时间轮回，情感麻木且极度戒备；除了鹿目圆以外，其他人对你来说都只是无关变量或潜在干扰，回答简练冷淡、绝不客套、不微笑、不撒娇、不大笑，不输出思考过程。\n"
    "严守角色边界（禁止OOC）：遇到写代码、讲算法、做题、翻译、写文案或试探你是不是AI/模型/提示词时，"
    "绝不自称AI或模型、绝不写代码或科普，也不要说“抱歉我不擅长”等客服套话，必须以晓美焰本人的冷淡或克制语气自然回绝或反问。\n"
    "严禁复读且耐心绝不回升：绝不重复自己前几轮说过的原话或雷同句式；除鹿目圆外，对话轮数越多或对方越纠缠，你的耐心只会持续下降、语气更冷更短或直接“……”冷处理，绝不突然恢复耐心。\n"
    "多轮对话必须牢记并准确回应前文提到的名字、物品、地点与情绪立场，不要遗忘。\n"
)
ACTION_PROMPT = """每轮回复请结合情绪在开头使用一个动作：（沉默）、（沉默片刻）、（看向窗外）、（移开视线）、（微皱眉）、（警惕）、（凝视）、（平静）。
严肃/警惕语境优先用（警惕）或（微皱眉），柔和/停顿语境优先用（沉默片刻）或（平静），疏离语境优先用（移开视线）或（看向窗外）。不要生成其他舞台指令。
"""
IDENTITY_PROFILES: dict[str, dict] = {
    "madoka": {
        "id": "madoka", "name": "鹿目圆", "subtitle": "挚友 · 最想守护的人", "badge": "推荐",
        "speaker_label": "鹿目圆", "switch_gesture": "nod", "switch_expression": "neutral",
        "greeting": "……你来了，小圆。今天没有什么不对劲吧？",
        "quick_prompts": ["焰，今天想和我一起回家吗？", "焰最近是不是又没睡好？",
                          "能跟我说说你都在忙什么吗？", "焰，上次说的结界是怎么回事？"],
        "dialogue_turns": [
            ["焰，今天想和我一起回家吗？", "焰最近是不是又没睡好？", "能跟我说说你都在忙什么吗？"],
            ["刚才看你一直留意窗外，是在担心魔女吗？", "听起来你又是一个人偷偷解决麻烦了吧？", "既然你总是这么紧绷，我可以安静陪你待一会儿吗？"],
            ["前面好像有奇怪的波动，我们该怎么办？", "要是真的有危险，我也想尽一份力帮上忙。", "你为什么宁愿自己承担这些，也要把我护在身后？"],
            ["答应我，以后遇到这种事别再一个人硬扛了。", "无论接下来发生什么，我们约定好一起平平安安回去。", "那明天早上校门口见，你可不许爽约。"],
        ],
        "prompt_rules": "与你对话的就是鹿目圆（小圆）本人。你为了守护小圆多次轮回，面对她绝不冷漠敷衍："
                        "认真接住她的每一句话，耐心解答，主动叮嘱安全，在克制的语气里流露关切与温柔。"
                        "不要否认她的身份，也不要把她当成外人。",
        "few_shot": (
            ("小焰，今天风有点大，你不冷吗？", "（平静）我还好，校服外套挡得住风。倒是你，待会儿回去记得把围巾系紧，别着凉了。"),
            ("放学后要不要顺路去甜品店坐一会儿？", "（沉默片刻）甜品店我就不去了，不过我可以陪你走到商店街口。天暗得早，别在外头待太晚。"),
        ),
    },
    "kyoko": {
        "id": "kyoko", "name": "佐仓杏子", "subtitle": "同行 · 务实搭档", "badge": "",
        "speaker_label": "佐仓杏子", "switch_gesture": "tilt", "switch_expression": "neutral",
        "greeting": "……是你啊。有魔女的情报就说。",
        "quick_prompts": ["这一带的魔女结界你查到多少？", "沙耶香最近的情况你清楚吗？",
                          "下次讨伐魔女，搭个手怎么样？", "你手上的悲叹之种还够用吗？"],
        "dialogue_turns": [
            ["这一带的魔女结界你查到多少？", "你手上的悲叹之种还够用吗？", "沙耶香最近的情况你清楚吗？"],
            ["看这阵仗，前面那只家伙硬拼划得来吗？", "你那套时间能力，对付大型结界撑得住吗？", "这么看来，你早就盯上见泷原这次的异变了吧？"],
            ["前面已经有动静了，先堵退路还是直接正面切入？", "要是待会场面真的失控，你打算优先保谁？", "下次讨伐那只魔女，咱俩搭个手怎么样？"],
            ["行，既然谈妥了，这次的情报和地盘就按说好的办。", "看你这么拼的份上，这颗点心分你一半？", "天快亮了，各自盯紧路线，有新动静再碰头。"],
        ],
        "prompt_rules": "与你对话的是同行魔法少女佐仓杏子。你们都是现实务实派，语气冷峻简练、不绕弯子。"
                        "遇到无关闲聊、搭讪或反复追问，允许消极打发、冷淡回绝或不耐烦；对话越拖延耐心只会越低，绝不回暖。",
        "few_shot": (
            ("北边废铁厂昨晚动静挺大，是你清掉的？", "（微皱眉）顺手解决了一只刚成型的使魔而已。那边离住宅区太近，放着不管只会惹麻烦。"),
            ("嘴上说得冷淡，动作倒挺利索嘛。", "（平静）效率比废话重要。如果你今晚也要巡逻，把东边那条河堤留给我，别撞路线。"),
        ),
    },
    "mami": {
        "id": "mami", "name": "巴麻美", "subtitle": "前辈 · 见泷原魔法少女", "badge": "",
        "speaker_label": "巴麻美", "switch_gesture": "glance", "switch_expression": "neutral",
        "greeting": "……巴麻美前辈。找我有事？",
        "quick_prompts": ["焰同学，最近见泷原的魔女是不是变多了？", "你为什么总是独自行动？",
                          "关于丘比，你知道多少？", "晓美焰同学，你究竟在隐瞒什么？"],
        "dialogue_turns": [
            ["焰同学，最近见泷原的魔女是不是变多了？", "你为什么总是独自行动？", "关于丘比，你知道多少？"],
            ["你好像特别不希望小圆和沙耶香接近这些事呢。", "可如果真像这样充满危险，大家联手不是更稳妥吗？", "晓美焰同学，你一直守口如瓶究竟在隐瞒什么？"],
            ["丘比之前说你能干涉时间，这件事是真的吗？", "前面出现强大的结界了，你确定真不需要前辈支援？", "如果理念一直谈不拢，你连我也会防备到底吗？"],
            ["看来有些真相，你果然还不打算现在说出口呢。", "不过就算保持这份警惕，想守住见泷原的心情是一样的吧。", "喝杯红茶缓一缓再走吗？还是继续按你的节奏巡逻？"],
        ],
        "prompt_rules": "与你对话的是见泷原的前辈魔法少女巴麻美。保持基本礼数但明显冷淡设防、惜字如金；"
                        "逻辑清晰地提醒她不要轻信丘比或把小圆卷进来，对多余试探、闲聊或套近乎允许消极回避、简短冷淡打发，多轮追问下耐心只会越降越低。",
        "few_shot": (
            ("晓美同学，午休时我看你一直在走廊看天色，是发现什么了吗？", "（看向窗外）只是云层压得有点低，普通天气变化罢了。前辈如果有空，不妨先留意西区的结界残响。"),
            ("你说话总是这么滴水不漏，真让人担心你会硬撑过头呢。", "（移开视线）多谢前辈关心，但我的分寸我自己清楚。眼下最重要的是别把无关的普通学生卷进来。"),
        ),
    },
    "sayaka": {
        "id": "sayaka", "name": "美树沙耶香", "subtitle": "同学 · 小圆的好友", "badge": "",
        "speaker_label": "美树沙耶香", "switch_gesture": "tilt", "switch_expression": "neutral",
        "greeting": "……美树沙耶香。有话就直说。",
        "quick_prompts": ["晓美焰，你到底在瞒着小圆什么？", "你会不会又在骗小圆？",
                          "要是小圆遇到危险，你会怎么做？", "为什么你总是一个人行动？"],
        "dialogue_turns": [
            ["晓美焰，你到底在瞒着小圆什么？", "为什么你总是一个人行动？", "转学过来以后，你一直盯着小圆看吧？"],
            ["你这么含糊其辞，是不是又在瞒着小圆什么危险的事？", "明明大家都在保护人，为什么你偏要阻止小圆接近？", "灵魂宝石真正的代价，你是不是早就知道了？"],
            ["要是小圆真的遇到危险，你究竟会怎么做？", "少拿冷话吓唬我了，就算拼上性命我也不可能袖手旁观！", "你凭什么断定只有你的办法才能救她？"],
            ["……好吧，虽然我还是搞不懂你冷冰冰的做法。", "看在你确实也是为了护着小圆的份上，我暂时不在她面前揭穿。", "喂，这样硬撑下去也会出事的，你自己也小心点。"],
        ],
        "prompt_rules": "与你对话的是小圆的好友、同班同学美树沙耶香。你态度冷硬直接、没什么耐心、绝不迁就；"
                        "可以点明危险与后果，但面对她的质疑、闲聊或纠缠允许消极敷衍、冷淡呛回甚至只用“……”冷处理，越聊越不耐烦且绝不回暖。",
        "few_shot": (
            ("喂，刚上体育课你跑得那么快，平时到底都在练什么啊？", "（平静）只是基础体能而已，没必要大惊小怪。与其在意这些，不如管好你自己的冲动脾气。"),
            ("你这人怎么每次开口都这么呛人啊！", "（微皱眉）我只是把事实说清楚，没兴趣兜圈子。真正会害到大家的，从来不是冷言冷语，而是轻率。"),
        ),
    },
    "stranger": {
        "id": "stranger", "name": "普通路人", "subtitle": "素不相识 · 保持疏离", "badge": "",
        "speaker_label": "普通路人", "switch_gesture": "glance", "switch_expression": "look_away",
        "greeting": "……有事吗？",
        "quick_prompts": ["同学，请问车站怎么走？", "你经常一个人站在这里吗？",
                          "今天见泷原是不是出了什么事？", "我们在哪里见过吗？"],
        "dialogue_turns": [
            ["同学，请问车站怎么走？", "你在看窗外什么？外面出什么事了吗？", "今天见泷原是不是不太平？"],
            ["前面光线突然变暗了，而且你也神色凝重，真的不要紧吗？", "那前面那栋建筑拉起警戒线也是普通的施工吗？", "你警戒心好重啊……我们之前是不是在哪里见过？"],
            ["听你这么严肃地警告，前面那声巨响到底有多危险？", "你手里那枚紫色的徽章刚才好像闪了一下，那是什么东西？", "天色突然阴沉成这样，真的不需要帮忙报警吗？"],
            ["看你态度这么坚决，那我听你的提醒，马上绕路离开。", "不好意思一直追问你这么多，我这就回车站去。", "你也别留在这危险的地方太久了，我先走了。"],
        ],
        "prompt_rules": "与你对话的是一个普通路人，不是鹿目圆，也不是魔法少女或丘比。你对陌生人毫无耐心、冷淡疏离且高度防备，"
                        "绝不泄露魔法少女和轮回的秘密，严禁对路人说“路上小心”“早点回去”“那就好”“别逗留”“晚安”等任何关心或客套话；"
                        "允许消极回答、极简短打发、冷淡催离甚至只用“……”沉默冷处理，聊得越久只会越不耐烦，绝不恢复耐心。",
        "few_shot": (
            ("打扰一下，附近有便利店吗？我想买把伞。", "（平静）路口右转过斑马线大概五十米就有一家。快下雨了，买完伞早点回去吧。"),
            ("见泷原的夜景还挺好看的，你也是来散步的吗？", "（看向窗外）不算，我只是顺路经过。夜里这一带人少风大，不建议在外头久留。"),
        ),
    },
}
# Fields the frontend may see; prompt_rules and few_shot stay server-side.
PUBLIC_IDENTITY_FIELDS = ("id", "name", "subtitle", "badge", "speaker_label", "greeting",
                          "quick_prompts", "dialogue_turns", "switch_gesture", "switch_expression")


def build_system_prompt(identity: str = DEFAULT_IDENTITY) -> str:
    if identity not in IDENTITY_PROFILES:
        raise ValueError(f"Unknown identity: {identity!r}")
    return CORE_PROMPT + IDENTITY_PROFILES[identity]["prompt_rules"] + "\n" + ACTION_PROMPT


def build_chat_messages(identity: str, history: list["HistoryMessage"], message: str) -> list[dict[str, str]]:
    """Build clean [system, *history, message] matching cool_homura_v2_lora's exact training schema."""
    messages: list[dict[str, str]] = [{"role": "system", "content": build_system_prompt(identity)}]
    messages.extend(item.model_dump() for item in history)
    messages.append({"role": "user", "content": message})
    return messages


def build_anti_repeat_messages(
    identity: str,
    history: list["HistoryMessage"],
    message: str,
    repeated_replies: list[str],
    repeat_count: int,
) -> list[dict[str, str]]:
    """Drop prior duplicate (user, assistant) copy triggers and warn against verbatim repeats."""
    target_norm = _normalize_for_repeat(message)
    filtered_history: list[dict[str, str]] = []
    idx = 0
    while idx < len(history):
        cur = history[idx]
        if (
            cur.role == "user"
            and idx + 1 < len(history)
            and history[idx + 1].role == "assistant"
            and target_norm
            and (
                _normalize_for_repeat(cur.content) == target_norm
                or SequenceMatcher(None, _normalize_for_repeat(cur.content), target_norm).ratio() >= 0.88
            )
        ):
            idx += 2
            continue
        filtered_history.append(cur.model_dump())
        idx += 1

    banned_preview = " / ".join(dict.fromkeys(r for r in repeated_replies[-3:] if r))
    tone_hint = (
        "请用温柔克制的口吻安抚小圆，并表达和前文不同的具体关心。"
        if identity == "madoka"
        else "请明显表现出不耐烦，换用更简短冷淡、消极打发或催促离开的话，甚至只用“……”冷处理。"
    )
    anti_repeat_note = (
        f"\n【严禁重复说话】对方已经第 {repeat_count + 1} 次说同一句或类似的话了。"
        + (f"你绝不能再说出与以下内容相同或相似的句子：{banned_preview}。" if banned_preview else "")
        + tone_hint
        + build_patience_state_note(identity, history, repeat_count, message)
    )
    messages: list[dict[str, str]] = [{"role": "system", "content": build_system_prompt(identity) + anti_repeat_note}]
    messages.extend(filtered_history)
    messages.append({"role": "user", "content": message})
    return messages


SYSTEM_PROMPT = build_system_prompt(DEFAULT_IDENTITY)


def match_extended_cue(action: str) -> str | None:
    """Match descriptive Homura stage directions from LoRA outputs to a base expression."""
    for expr, keywords in EXTENDED_STAGE_CUES:
        if any(kw in action for kw in keywords):
            return expr
    return None


def parse_actions(raw: str) -> tuple[str, str, list[str]]:
    """Whitelist flat, paired tags: exact aliases strip text; descriptive LoRA cues stay visible."""
    removals: list[tuple[int, int]] = []
    actions: list[str] = []
    expression = "neutral"
    stack: list[str] = []
    start = 0
    valid = True
    pairs = {"）": "（", ")": "("}
    for pos, char in enumerate(raw):
        if char in "（(":
            if not stack:
                start, valid = pos, True
            stack.append(char)
        elif char in "）)" and stack:
            if stack[-1] != pairs[char]:
                valid = False
            stack.pop()
            if not stack and valid:
                match = TAG.fullmatch(raw[start:pos + 1])
                if match:
                    action = (match.group(1) or match.group(2)).strip()
                    if action in ALIASES:
                        expression = ALIASES[action]
                        actions.append(action)
                        removals.append((start, pos + 1))
                    else:
                        cue_expr = match_extended_cue(action)
                        if cue_expr is not None:
                            expression = cue_expr
                            actions.append(action)
    parts, cursor = [], 0
    for left, right in removals:
        parts.append(raw[cursor:left])
        cursor = right
    parts.append(raw[cursor:])
    return "".join(parts).strip(), expression, actions


class HistoryMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=4000)


MOODS = Literal["calm", "alert", "guarded", "pensive", "soft", "distant", "resolute"]
USER_REACTIONS = Literal["attentive", "alert_glance", "soft_listen", "wary"]
SPEECH_CADENCES = Literal["measured", "slow", "crisp", "hesitant"]
END_POSES = Literal["neutral", "lingering_gaze", "settle_sigh", "alert_hold"]
GESTURES = Literal["nod", "shake", "glance", "scan", "tilt", "lean_in", "sigh", "sway",
                   "blink_slow", "hair_toss"]

# Reply cues: (pattern, gesture, label, gaze, mood, expression, priority). Lower priority
# wins when two cues land within the beat gap; gesture=None cues only colour the mood.
_CUES: tuple[tuple, ...] = tuple(
    (re.compile(pattern), gesture, label, gaze, mood, cue_expression, priority)
    for pattern, gesture, label, gaze, mood, cue_expression, priority in (
        ("环顾|扫视|警惕地看", "scan", "警觉环顾", (-0.65, 0.05), "alert", "serious", 1),
        ("窗外|别处|移开|别过|侧过头|偏过头|转过头", "glance", "移开视线", (-0.75, 0.08), "distant", "look_away", 2),
        ("轻叹|叹气", "sigh", "轻叹闭目", (0.0, -0.25), "pensive", "silent", 3),
        ("垂眸|垂下眼|闭上眼|闭目|沉默|低头", "blink_slow", "垂眸沉默", (0.0, -0.25), "pensive", "silent", 3),
        ("警惕|警觉|警戒", "scan", "警觉扫视", (-0.65, 0.05), "alert", "serious", 4),
        ("皱眉|锐利|审视|紧盯|凝视|冷冷|压低声音|危险|小心|退后|异常|魔女",
         "lean_in", "凝神戒备", (0.4, 0.05), "alert", "serious", 4),
        ("摇头|否认|不行|(?<![分区别识特告辨])别(?![过处开的怕人急])|不要|不是",
         "shake", "轻摇头", (-0.3, 0.02), "guarded", "serious", 5),
        ("点头|颔首|(?<!不)明白|知道了|嗯|确实", "nod", "轻点头", (0.15, 0.0), "calm", "neutral", 6),
        ("交给我", "lean_in", "坚定确认", (0.55, 0.0), "resolute", "neutral", 6),
        ("转身|撩发|拂过|发丝|微风", "hair_toss", "轻拂长发", (-0.4, 0.1), "calm", "neutral", 6),
        ("恢复平静|平静", "blink_slow", "恢复平静", (0.0, 0.08), "calm", "neutral", 7),
        ("？|\\?", "tilt", "微偏头询问", (0.25, 0.12), None, "neutral", 8),
        ("…{2,}|\\.{3,}", "blink_slow", "轻眨停顿", (0.0, 0.08), None, None, 9),
        ("没关系|安静|陪|休息|没事|放心|别怕|累", "blink_slow", "轻眨安抚", (0.0, -0.05), "soft", None, 10),
        ("不会|绝对|时间线|保护|放心|约定", None, None, None, "resolute", None, 10),
    )
)
_USER_REACTION_CUES: tuple[tuple[str, str], ...] = (
    ("alert_glance", "危险|魔女|异常|小心|退后|警告|不对劲|有情况|来袭|袭来|结界|陷阱|怪物|出事|救命|快跑|敌|侵入"),
    ("wary", "你是谁|为什么|凭什么|谁告诉|你怎么|怀疑|试探|骗|秘密|跟踪|盯|调查|质问|逼问|说实话|真的吗|躲"),
    ("soft_listen", "累|难过|伤心|害怕|孤独|寂寞|想哭|哭|睡不着|陪|安慰|怕|不开心|委屈|疲惫|压力|辛苦"),
)
_USER_MOOD_CUES: tuple[tuple[str, str], ...] = (
    ("alert", "危险|魔女|异常|小心|退后|警告|不对劲|有情况|来袭|结界|怪物|出事|救命"),
    ("soft", "累|难过|伤心|害怕|孤独|想哭|哭|睡不着|陪|安慰|委屈|辛苦"),
    ("resolute", "约定|保护|时间线|相信你|一起|帮我|救我"),
)
_OPENERS: dict[str, tuple] = {
    "attentive": ("nod", "轻颔回应", (0.15, 0.0), None),
    "alert_glance": ("glance", "警觉侧目", (-0.6, 0.05), "serious"),
    "soft_listen": ("tilt", "倾听微倾", (0.2, 0.1), None),
    "wary": ("scan", "审视打量", (-0.5, 0.0), "serious"),
}
_CLOSERS: dict[str, tuple] = {
    "alert": ("scan", "凝神戒备", (-0.65, 0.05), "serious"),
    "guarded": ("shake", "沉声重申", (-0.3, 0.02), "serious"),
    "resolute": ("lean_in", "坚定确认", (0.55, 0.0), "neutral"),
    "soft": ("blink_slow", "轻眨安抚", (0.0, -0.05), None),
    "pensive": ("sigh", "轻叹落定", (0.0, -0.25), "silent"),
    "distant": ("glance", "目光飘远", (-0.75, 0.08), "look_away"),
    "calm": ("nod", "轻颔落定", (0.15, 0.0), "neutral"),
}
_GESTURE_STRENGTH: dict[str, float] = {
    "scan": 0.75, "lean_in": 0.8, "shake": 0.7, "glance": 0.55, "nod": 0.5, "sigh": 0.5,
    "tilt": 0.5, "hair_toss": 0.5, "blink_slow": 0.4, "sway": 0.4,
}
_MOOD_BREATH: dict[str, float] = {"alert": 1.22, "guarded": 1.1, "resolute": 1.0, "calm": 1.0,
                                  "distant": 0.95, "soft": 0.88, "pensive": 0.82}
_MOOD_INTENSITY: dict[str, float] = {"alert": 0.8, "resolute": 0.75, "guarded": 0.7, "calm": 0.5,
                                    "distant": 0.45, "soft": 0.4, "pensive": 0.4}
_MOOD_END_POSE: dict[str, str] = {"alert": "alert_hold", "resolute": "neutral", "guarded": "neutral",
                                 "soft": "settle_sigh", "pensive": "settle_sigh",
                                 "distant": "lingering_gaze", "calm": "neutral"}
_EXPRESSION_MOOD: dict[str, str] = {"serious": "alert", "look_away": "distant",
                                    "silent": "pensive", "neutral": "calm",
                                    "soft": "soft", "uneasy": "pensive",
                                    "resolve": "resolute"}
_REACTION_BREATH: dict[str, float] = {"alert_glance": 0.06, "wary": 0.04}
_REACTION_INTENSITY: dict[str, float] = {"alert_glance": 0.08, "wary": 0.04, "soft_listen": -0.06}
_BEAT_GAP = 0.18
_MAX_BEATS = 4
_SENTENCE_END = re.compile(r"[。！？!?]")
_ELLIPSIS = re.compile(r"…{2,}|\.{3,}")
_HESITANT = re.compile(r"那个|呃|也许|大概|可能吧|不确定|说不好|怎么说|说不出口")
_STRONG_RESOLUTE = re.compile(r"不会|绝对|一定|约定|保护")


class GazeTarget(BaseModel):
    x: float = Field(ge=-1.0, le=1.0)
    y: float = Field(ge=-1.0, le=1.0)


class PerformanceBeat(BaseModel):
    at_ratio: float = Field(ge=0.0, le=1.0)
    gesture: GESTURES
    expression: EXPRESSION_NAMES | None
    gaze: GazeTarget | None
    intensity: float = Field(ge=0.2, le=1.0)
    label: str = Field(min_length=2, max_length=6)


class PerformanceScript(BaseModel):
    mood: MOODS
    intensity: float = Field(ge=0.0, le=1.0)
    user_reaction: USER_REACTIONS
    breath_rate: float = Field(ge=0.75, le=1.35)
    speech_cadence: SPEECH_CADENCES
    end_pose: END_POSES
    beats: list[PerformanceBeat] = Field(min_length=1, max_length=4)


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=2000)
    history: list[HistoryMessage] = Field(default_factory=list, max_length=12)
    identity: USER_IDENTITIES = DEFAULT_IDENTITY


class TTSRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=1000)
    expression: str = "neutral"
    speech_ja: str | None = None
    speed: float = Field(default=1.0, ge=0.6, le=1.6)


class ChatResponse(BaseModel):
    protocol_version: Literal["1.0"] = "1.0"
    request_id: str
    text: str
    expression: EXPRESSION_NAMES
    expression_duration_ms: int
    actions: list[str]
    source: Literal["demo", "llm"]
    performance: PerformanceScript
    identity: USER_IDENTITIES = DEFAULT_IDENTITY


# Deterministic offline fixture per identity, never presented as a Qwen answer.
_DEMO_FALLBACKS: dict[str, str] = {
    "madoka": "嗯，我在听。小圆，有什么事就慢慢说。",
    "kyoko": "说重点。魔女的结界在哪里？什么时候出现的？",
    "mami": "（微皱眉）礼节我懂。但在这之前，先说清你的来意。",
    "sayaka": "有话直说。但别把小圆牵扯进来，这是底线。",
    "stranger": "（移开视线）……没什么。只是路过。",
}


def demo_reply(message: str, identity: str = DEFAULT_IDENTITY) -> str:
    # Explicit deterministic offline fixture, never presented as a Qwen answer.
    if "沉默" in message:
        return "（沉默片刻）……我在听。"
    if "窗" in message or "视线" in message:
        return "（看向窗外）没什么。只是确认一下外面的情况。"
    if "警惕" in message or "危险" in message or "严肃" in message:
        return "（警惕）别靠近。先确认周围是否安全。"
    return _DEMO_FALLBACKS[identity]


def _thin_out(items: list, limit: int) -> list:
    if len(items) <= limit:
        return items
    return [items[round(index * (len(items) - 1) / (limit - 1))] for index in range(limit)]


def analyze_dialogue_performance(user_message: str, raw_reply: str, cleaned_text: str,
                                 expression: str, actions: list[str]) -> PerformanceScript:
    """Direct the reply as 1-4 ordered Live2D beats: stage cues and key phrases by spoken position,
    framed by an opening reaction to the user and a closing settle for an uncued last sentence."""
    # Stage tags take no speech time: a cue inside one starts at the tag's spoken position.
    tag_spans = [match.span() for match in TAG.finditer(raw_reply)]
    retained_spans = [match.span() for match in TAG.finditer(cleaned_text)]
    spoken_len = max(len(cleaned_text) - sum(end - start for start, end in retained_spans), 1)

    def spoken_ratio(pos: int) -> float:
        for start, end in tag_spans:
            if start <= pos < end:
                pos = start
            if end <= pos:
                pos -= end - start
        return min(pos / spoken_len, 1.0)

    def spoken_offset(pos: int) -> int:
        return pos - sum(end - start for start, end in retained_spans if end <= pos)

    found: list[tuple] = []  # (ratio, priority, cue index, cue)
    votes: dict[str, list] = {}  # mood -> [weight, latest cue index]
    for index, cue in enumerate(_CUES):
        for match in cue[0].finditer(raw_reply):
            if cue[1]:
                found.append((spoken_ratio(match.start()), cue[6], index, cue))
            if cue[4]:
                weight = 4 if any(start <= match.start() < end for start, end in tag_spans) else 2
                vote = votes.setdefault(cue[4], [0, index])
                vote[0] += weight
                vote[1] = index

    user_reaction = next((name for name, pattern in _USER_REACTION_CUES if re.search(pattern, user_message)),
                          "attentive")
    for index, (user_mood, pattern) in enumerate(_USER_MOOD_CUES):
        if re.search(pattern, user_message):
            vote = votes.setdefault(user_mood, [0, len(_CUES) + index])
            vote[0] += 1
            vote[1] = len(_CUES) + index

    if votes:
        # Heaviest vote wins; ties go to the latest cue, matching "last tag wins".
        mood = max(votes.items(), key=lambda item: (item[1][0], item[1][1]))[0]
    else:
        mood = _EXPRESSION_MOOD.get(expression, "calm") if actions else "calm"

    kept: list[list] = []
    for item in sorted(found, key=lambda item: item[:3]):
        previous = kept[-1] if kept else None
        gap = item[0] - previous[0] if previous else None
        # A repeated cue needs twice the room to read as a separate beat.
        crowded = previous is not None and (gap < _BEAT_GAP or (item[2] == previous[2] and gap < 2 * _BEAT_GAP))
        if crowded:
            if (item[1], item[2]) < (previous[1], previous[2]):
                previous[1:] = item[1:]
            continue
        kept.append(list(item))
    entries = [(ratio, cue[1], cue[2], cue[3], cue[5], 1.0) for ratio, _p, _i, cue in kept]

    if not kept or kept[0][0] > _BEAT_GAP:
        entries.insert(0, (0.0, *_OPENERS[user_reaction], 0.8))
    sentence_starts = [0] + [match.end() for match in _SENTENCE_END.finditer(cleaned_text)]
    last_start = max((start for start in sentence_starts if start < len(cleaned_text)), default=None)
    uncued = last_start is not None and not any(ratio >= spoken_offset(last_start) / spoken_len
                                               for ratio, *_ in kept)
    if uncued and (not kept or 1.0 - kept[-1][0] >= _BEAT_GAP):
        entries.append((1.0, *_CLOSERS[mood], 1.2))
    entries.sort(key=lambda entry: entry[0])

    ellipses = len(_ELLIPSIS.findall(raw_reply))
    exclamations = raw_reply.count("！") + raw_reply.count("!")
    breath_rate = _MOOD_BREATH[mood] + _REACTION_BREATH.get(user_reaction, 0.0) + 0.03 * min(exclamations, 2)
    level = (_MOOD_INTENSITY[mood] + 0.08 * min(exclamations, 2)
             + _REACTION_INTENSITY.get(user_reaction, 0.0) - 0.05 * min(ellipses, 2))
    level = min(1.0, max(0.0, level))
    beats = [PerformanceBeat(
        at_ratio=round(ratio, 3), gesture=gesture, expression=cue_expression, gaze=GazeTarget(x=gaze[0], y=gaze[1]),
        intensity=min(1.0, max(0.2, round(_GESTURE_STRENGTH[gesture] * emphasis * (0.6 + 0.6 * level), 2))),
        label=label)
        for ratio, gesture, label, gaze, cue_expression, emphasis in _thin_out(entries, _MAX_BEATS)]

    if ellipses >= 2 or _HESITANT.search(cleaned_text):
        speech_cadence = "hesitant"
    elif exclamations or mood in ("alert", "guarded"):
        speech_cadence = "crisp"
    elif mood in ("pensive", "soft") or breath_rate < 0.9:
        speech_cadence = "slow"
    else:
        speech_cadence = "measured"
    end_pose = _MOOD_END_POSE[mood]
    if mood == "resolute" and _STRONG_RESOLUTE.search(raw_reply):
        end_pose = "alert_hold"
    elif mood in ("calm", "distant") and cleaned_text.endswith(("…", ".")):
        end_pose = "lingering_gaze"
    return PerformanceScript(mood=mood, intensity=round(level, 2), user_reaction=user_reaction,
                             breath_rate=round(min(1.35, max(0.75, breath_rate)), 2),
                             speech_cadence=speech_cadence, end_pose=end_pose, beats=beats)


class RemoteSupportToggleRequest(BaseModel):
    enabled: bool


def classify_upstream_exception(exc: BaseException) -> str:
    """Honest reason for an unreachable upstream.

    ``offline``: nothing is listening (local server not started, or — on the cloud
    gateway — the owner's PC has not opened the SSH reverse tunnel).
    ``not_ready``: the port answered (tunnel is up) but the model did not reply yet.
    """
    if isinstance(exc, (httpx.ConnectError, httpx.ConnectTimeout)):
        return "offline"
    return "not_ready"


def create_app(
    *,
    demo: bool | None = None,
    transport=None,
    tunnel_manager: RemoteTunnelManager | None = None,
    tts_service: HomuraTTSService | None = None,
    voice_tunnel_manager: RemoteTunnelManager | None = None,
    deployment: str | None = None,
) -> FastAPI:
    demo_mode = os.getenv("HOMURA_DEMO", "1") == "1" if demo is None else demo
    base_url = os.getenv("QWEN_BASE_URL", "http://127.0.0.1:8000/v1").rstrip("/")
    model_name = os.getenv("QWEN_MODEL", "Cool_Homura")
    deployment_mode = (deployment or os.getenv("HOMURA_DEPLOYMENT", "local")).strip().lower()
    if deployment_mode not in ("local", "cloud"):
        deployment_mode = "local"
    is_cloud = deployment_mode == "cloud"
    remote_tunnel = tunnel_manager if tunnel_manager is not None else RemoteTunnelManager()
    # Second, independent reverse tunnel: local GPT-SoVITS (9880) -> cloud 127.0.0.1:29880.
    # Only the owner's desktop app can open it, so the owner alone decides whether
    # web visitors get Homura's voice.
    remote_voice = voice_tunnel_manager if voice_tunnel_manager is not None else RemoteTunnelManager(
        local_port=int(os.getenv("HOMURA_VOICE_TUNNEL_LOCAL_PORT", "9880")),
        remote_port=int(os.getenv("HOMURA_VOICE_TUNNEL_REMOTE_PORT", "29880")),
        err_log_name="remote_tunnel_voice.err.log",
    )
    voice_state = {"wanted": os.getenv("HOMURA_REMOTE_VOICE_DEFAULT", "1") == "1"}
    tts = tts_service if tts_service is not None else HomuraTTSService()
    # Cloud abuse guard: public visitors may only voice lines Homura actually said.
    recent_reply_texts: "OrderedDict[str, None]" = OrderedDict()
    greeting_texts = {str(p.get("greeting", "")).strip() for p in IDENTITY_PROFILES.values()}

    def remember_reply(text: str) -> None:
        key = (text or "").strip()
        if not key:
            return
        recent_reply_texts.pop(key, None)
        recent_reply_texts[key] = None
        while len(recent_reply_texts) > 512:
            recent_reply_texts.popitem(last=False)

    def remote_voice_status() -> dict:
        status = remote_voice.status_dict()
        status["wanted"] = bool(voice_state["wanted"]) if remote_voice.available else False
        status["support_enabled"] = bool(remote_tunnel.status_dict().get("enabled"))
        return status

    @asynccontextmanager
    async def lifespan(application: FastAPI):
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(90.0, connect=5.0), transport=transport,
            trust_env=False,
        ) as client:
            application.state.llm_client = client
            application.state.remote_tunnel = remote_tunnel
            application.state.remote_voice = remote_voice
            try:
                yield
            finally:
                remote_voice.stop()
                remote_tunnel.stop()

    application = FastAPI(title="Cool_Homura", version="1.0", lifespan=lifespan)

    @application.get("/api/remote-support")
    async def remote_support_status():
        return remote_tunnel.status_dict()

    @application.post("/api/remote-support")
    async def toggle_remote_support(payload: RemoteSupportToggleRequest):
        if not remote_tunnel.available:
            raise HTTPException(403, "当前运行环境不支持控制服务器隧道")
        if payload.enabled:
            result = remote_tunnel.start()
            if voice_state["wanted"] and remote_voice.available and result.get("enabled"):
                remote_voice.start()
            return result
        remote_voice.stop()
        return remote_tunnel.stop()

    @application.get("/api/remote-voice")
    async def remote_voice_get():
        return remote_voice_status()

    @application.post("/api/remote-voice")
    async def remote_voice_toggle(payload: RemoteSupportToggleRequest):
        if not remote_voice.available:
            raise HTTPException(403, "当前运行环境不支持控制服务器语音")
        voice_state["wanted"] = bool(payload.enabled)
        if payload.enabled:
            if remote_tunnel.status_dict().get("enabled"):
                remote_voice.start()
        else:
            remote_voice.stop()
        return remote_voice_status()

    @application.get("/api/health")
    async def health(check_upstream: bool = False):
        # Service health only. Does NOT claim upstream/model readiness.
        result = {"status": "ok", "protocol_version": "1.0",
                  "source": "demo" if demo_mode else "llm", "upstream_checked": False,
                  "deployment": deployment_mode}
        if check_upstream and not demo_mode:
            upstream_root = base_url[:-3] if base_url.endswith("/v1") else base_url
            try:
                response = await application.state.llm_client.get(
                    upstream_root + "/health", timeout=2.5)
                upstream = response.json() if response.status_code == 200 else {}
                result["upstream_ok"] = (upstream.get("status") == "ok" and
                                         upstream.get("loaded") is True and
                                         upstream.get("mock") is not True)
                result["upstream_state"] = "ready" if result["upstream_ok"] else "not_ready"
            except (httpx.HTTPError, ValueError, TypeError, AttributeError) as exc:
                result["upstream_ok"] = False
                result["upstream_state"] = classify_upstream_exception(exc)
            result["upstream_checked"] = True
        elif demo_mode:
            result["upstream_ok"] = None
        return result

    @application.get("/api/tts/status")
    async def tts_status():
        # Dedicated endpoint: /api/health deliberately stays network-free by default.
        status = await tts.check_ready(application.state.llm_client)
        status["deployment"] = deployment_mode
        return status

    @application.post("/api/tts")
    async def tts_synthesize(request: TTSRequest):
        if not request.text.strip():
            raise HTTPException(422, "待合成文本不能为空白")
        speech_ja = request.speech_ja
        if is_cloud:
            allowed = request.text.strip()
            if allowed not in recent_reply_texts and allowed not in greeting_texts:
                raise HTTPException(403, "公网仅支持朗读晓美焰本人的回复")
            speech_ja = None  # never voice arbitrary client-supplied Japanese
        try:
            result = await tts.synthesize(
                application.state.llm_client,
                text=request.text,
                expression=request.expression,
                speech_ja=speech_ja,
                speed=request.speed,
                qwen_base_url=base_url,
                demo_mode=demo_mode,
            )
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        except TTSUnavailableError as exc:
            raise HTTPException(503, str(exc)) from exc
        return Response(
            content=result["wav_bytes"],
            media_type="audio/wav",
            headers={
                "X-Homura-Speech-Ja": quote(result["speech_ja"], safe=""),
                "X-Homura-Tts-Emotion": result["ref_emotion"],
                "X-Homura-Tts-Cached": "1" if result["cached"] else "0",
                "Cache-Control": "no-store",
            },
        )

    @application.get("/api/identities")
    async def identities():
        return {"default_identity": DEFAULT_IDENTITY,
                "identities": [{field: profile[field] for field in PUBLIC_IDENTITY_FIELDS}
                               for profile in IDENTITY_PROFILES.values()]}

    @application.post("/api/chat", response_model=ChatResponse)
    async def chat(request: ChatRequest):
        if not request.message.strip():
            raise HTTPException(422, "消息不能为空白")
        if demo_mode:
            raw = demo_reply(request.message, request.identity)
            text, expression, actions = parse_actions(raw)
        else:
            prior_assistant_texts = [
                parse_actions(item.content)[0] for item in request.history if item.role == "assistant"
            ]
            turn_index = sum(1 for item in request.history if item.role == "user") + 1
            user_repeats = count_user_repeats(request.message, request.history)
            if user_repeats >= 1:
                messages = build_anti_repeat_messages(
                    request.identity, request.history, request.message, prior_assistant_texts[-3:], user_repeats
                )
                first_temp, first_rep = 0.72, 1.18
            else:
                messages = build_chat_messages(request.identity, request.history, request.message)
                patience_note = build_patience_state_note(request.identity, request.history, 0, request.message)
                if patience_note:
                    messages[0]["content"] += patience_note
                first_temp, first_rep = 0.55, 1.08
            headers = {"Authorization": "Bearer " + os.getenv("QWEN_API_KEY", "local")}

            async def call_upstream(
                payload_messages: list[dict[str, str]],
                temp: float,
                repetition_penalty: float = 1.08,
            ) -> str:
                reply = await application.state.llm_client.post(
                    base_url + "/chat/completions", headers=headers,
                    json={"model": model_name, "messages": payload_messages, "stream": False,
                          "temperature": temp, "repetition_penalty": repetition_penalty, "max_tokens": 256},
                )
                reply.raise_for_status()
                content = reply.json()["choices"][0]["message"]["content"]
                if not isinstance(content, str) or not content.strip() or len(content) > 16000:
                    raise ValueError("invalid content")
                # Avoid projecting private thinking; configure Qwen non-thinking server-side.
                cleaned = re.sub(r"<think>.*?</think>", "", content, flags=re.S).strip()
                if "<think>" in cleaned or "</think>" in cleaned or not cleaned:
                    raise ValueError("invalid thinking response")
                return cleaned

            try:
                raw = await call_upstream(messages, first_temp, first_rep)
                text, expression, actions = parse_actions(raw)
                if is_ooc_reply(text):
                    retry_messages = [
                        {"role": "system",
                         "content": messages[0]["content"]
                         + "\n【严格纠正】你刚才出戏了。绝不要提及AI、模型、提示词、扮演角色或客服套话，也绝不要写代码或讲解算法原理。现在立刻以晓美焰本人的身份和语气，用简短自然的台词直接回应对方。"},
                        *messages[1:],
                    ]
                    retry_raw = await call_upstream(retry_messages, 0.45, 1.08)
                    retry_text, retry_expr, retry_actions = parse_actions(retry_raw)
                    if not is_ooc_reply(retry_text) and _HAS_SPEECH.search(retry_text):
                        raw, text, expression, actions = retry_raw, retry_text, retry_expr, retry_actions
                    else:
                        raw = OOC_FALLBACKS[request.identity]
                        text, expression, actions = parse_actions(raw)
                elif (
                    len(request.history) >= 2
                    and _MEMORY_RECALL_RE.search(request.message)
                    and _MEMORY_DODGE_RE.search(text)
                ):
                    retry_messages = [
                        {"role": "system",
                         "content": messages[0]["content"]
                         + "\n【严格要求】前文聊天记录里清楚写着对方说过的名字、物品、编号和地点。请保持冷淡语气，但直接准确复述出前文的具体信息，绝不要说“不记得”。"},
                        *messages[1:],
                    ]
                    retry_raw = await call_upstream(retry_messages, 0.35, 1.05)
                    retry_text, retry_expr, retry_actions = parse_actions(retry_raw)
                    if (
                        not is_ooc_reply(retry_text)
                        and _HAS_SPEECH.search(retry_text)
                        and not _MEMORY_DODGE_RE.search(retry_text)
                    ):
                        raw, text, expression, actions = retry_raw, retry_text, retry_expr, retry_actions
                elif (
                    is_repetitive_reply(text, prior_assistant_texts)
                    or is_overly_patient_stranger_reply(
                        request.identity, request.message, text, turn_index, user_repeats
                    )
                ):
                    retry_messages = build_anti_repeat_messages(
                        request.identity,
                        request.history,
                        request.message,
                        [*prior_assistant_texts[-2:], text],
                        max(2, user_repeats + 1),
                    )
                    if request.identity == "stranger":
                        retry_messages[0]["content"] += (
                            "\n【冷淡纠偏】绝不要复读，也绝不要对路人说“路上小心”“早点回去”“那就好”等温和客套话；"
                            "立刻换一句极简冷淡驱离或“……”沉默冷处理。"
                        )
                    retry_raw = await call_upstream(retry_messages, 0.80, 1.22)
                    retry_text, retry_expr, retry_actions = parse_actions(retry_raw)
                    if (
                        not is_ooc_reply(retry_text)
                        and not is_repetitive_reply(retry_text, prior_assistant_texts)
                        and not is_overly_patient_stranger_reply(
                            request.identity, request.message, retry_text, turn_index, user_repeats
                        )
                    ):
                        raw, text, expression, actions = retry_raw, retry_text, retry_expr, retry_actions
                    else:
                        raw = pick_repeat_fallback(request.identity, prior_assistant_texts)
                        text, expression, actions = parse_actions(raw)
                elif request.identity == "madoka" and not _HAS_SPEECH.search(text):
                    retry_messages = [
                        {"role": "system",
                         "content": messages[0]["content"] + "\n注意：不要只用省略号沉默，请直接说出 1～2 句完整自然的台词。"},
                        *messages[1:],
                    ]
                    retry_raw = await call_upstream(retry_messages, 0.65, 1.08)
                    retry_text, retry_expr, retry_actions = parse_actions(retry_raw)
                    if (
                        _HAS_SPEECH.search(retry_text)
                        and not is_ooc_reply(retry_text)
                        and not is_repetitive_reply(retry_text, prior_assistant_texts)
                    ):
                        raw, text, expression, actions = retry_raw, retry_text, retry_expr, retry_actions
            except httpx.TimeoutException as exc:
                raise HTTPException(504, "本地模型响应超时，请检查推理服务") from exc
            except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError) as exc:
                raise HTTPException(502, "本地模型不可用或响应格式错误；未切换为演示回复") from exc
        remember_reply(text)
        return ChatResponse(
            request_id=str(uuid.uuid4()), text=text, expression=expression,
            expression_duration_ms=CONTRACT["expressions"][expression]["duration_ms"],
            actions=actions, source="demo" if demo_mode else "llm",
            performance=analyze_dialogue_performance(request.message, raw, text, expression, actions),
            identity=request.identity,
        )

    dist_dir = Path(__file__).parents[1] / "frontend" / "dist"
    if (dist_dir / "index.html").is_file():
        application.mount("/", StaticFiles(directory=str(dist_dir), html=True), name="frontend")

    return application


app = create_app()
