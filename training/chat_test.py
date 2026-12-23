"""Offline multi-turn chat: /reset clears context; /exit quits."""
import argparse
import json
from homura_common import (MODEL, OUTPUT, MAX_SEQ_LENGTH, setup_environment,
    configure_tokenizer, render, get_system_prompt)
setup_environment()
import unsloth
from unsloth import FastLanguageModel
from peft import PeftModel
import torch

IDENTITY_SCENE_ANCHOR = '与你对话的是一个普通人，不是鹿目圆，也不是丘比。请始终针对对方当前的话直接回应，不要凭空切换场景或编造剧情。'
GENERATION_PARAMS = dict(do_sample=True, temperature=0.55, top_p=0.9,
                         repetition_penalty=1.08)

def get_inference_system_prompt():
    return get_system_prompt() + '\n' + IDENTITY_SCENE_ANCHOR

def load_chat_model(adapter=str(OUTPUT/'best_adapter')):
    model,tokenizer=FastLanguageModel.from_pretrained(model_name=str(MODEL),
        max_seq_length=MAX_SEQ_LENGTH,dtype=torch.bfloat16,load_in_4bit=True,local_files_only=True)
    model=PeftModel.from_pretrained(model,adapter,local_files_only=True)
    FastLanguageModel.for_inference(model)
    configure_tokenizer(tokenizer)
    return model, tokenizer

def generation_kwargs(tokenizer):
    return dict(**GENERATION_PARAMS,
        bad_words_ids=[[tokenizer.convert_tokens_to_ids(t)] for t in ('<think>','</think>')],
        pad_token_id=tokenizer.pad_token_id,
        eos_token_id=tokenizer.convert_tokens_to_ids('<|im_end|>'))

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--adapter',default=str(OUTPUT/'best_adapter'))
    parser.add_argument('--prompt',help='One-shot smoke test instead of interactive chat')
    parser.add_argument('--max-new-tokens',type=int,default=256)
    args=parser.parse_args()
    model,tokenizer=load_chat_model(args.adapter)
    system=get_inference_system_prompt()
    history=[{'role':'system','content':system}]
    print('已加载 best_adapter。/reset 清空对话，/exit 退出。',flush=True)
    while True:
        try: user=args.prompt if args.prompt is not None else input('你：').strip()
        except (EOFError,KeyboardInterrupt): break
        if user in ('/exit','/quit'): break
        if user=='/reset':
            history=[{'role':'system','content':system}]; continue
        if not user: continue
        history.append({'role':'user','content':user})
        while True:
            text=render(tokenizer,history,generation=True)
            inputs=tokenizer(text,return_tensors='pt',add_special_tokens=False).to('cuda')
            if inputs.input_ids.shape[1]+args.max_new_tokens <= MAX_SEQ_LENGTH: break
            if len(history)<=2: raise ValueError('输入超过上下文长度，请缩短输入')
            del history[1:3]
        with torch.inference_mode():
            output=model.generate(**inputs,max_new_tokens=args.max_new_tokens,
                **generation_kwargs(tokenizer))
        reply=tokenizer.decode(output[0,inputs.input_ids.shape[1]:],skip_special_tokens=True).strip()
        assert '<think>' not in reply and '</think>' not in reply
        print('焰：'+reply,flush=True)
        history.append({'role':'assistant','content':reply})
        if args.prompt is not None: break

if __name__=='__main__': main()
