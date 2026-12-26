"""Source of truth for the selected director's cut, plus the common shot compiler."""
import json, re
from pathlib import Path

ROOT=Path(__file__).resolve().parent
SKILL=ROOT/'skills'/'commerce-dialogue'
GUIDE='''竖屏9:16，沉浸式真人中国电商剧情短片，电影级真实人像和食物质感。参考图1仅供认脸、服装、包装与道具，三视图是同一个角色的不同角度，严禁把参考图本身、白底、分格或多人复制进影片。每个角色只有一个。开场立刻是实景动作。直接硬切，动作接剪，明确改变景别。旁白不出镜，对白是清楚准确的中文普通话，严格按引号内台词逐字表演、口型同步、语速流畅，互相接话，只有说话者张嘴。保留拟音与室内底噪，无配乐、无字幕、无标题或水印，除了商品包装不得出现文字。'''

def compile_video(plan,scene,asset):
    timed=[]
    for l in scene['lines']:
        voice=l['text'].replace('39块9','三十九块九').replace('89块9','八十九块九').replace('380克','三百八十克')
        timed.append(f"{l['start']:g}秒 {l['speaker']}：“{voice}”")
    prompt='\n'.join([GUIDE,plan['continuity'],scene['camera'],'对白时间表：'+' '.join(timed)])
    return dict(model='magi-2',duration=scene['duration'],ratio='9:16',resolution='1080p',prompt=prompt,
                images=[dict(role='reference_image',asset_id=asset)])

def example(text):
    rows=[x.split('：',1) for x in text.splitlines() if '：' in x]
    def line(n,t,part=None):
        role,s=rows[n-1]
        if part is not None:s=''.join(re.findall('[^。！？]+[。！？]?',s)[part])
        return dict(speaker=role,text=s,start=t)
    def scene(name,duration,camera,*lines):
        return dict(name=name,duration=duration,camera=camera,lines=list(lines))
    shots=[
        scene('抢走零食',9,
            '0–2秒 贴桌低机位手部特写，一只银色手套猛地从画面右侧发光的蓝色传送洞里伸出，抽走女孩正吃的那袋牛皮纸零食。镜头甩到女孩空空的双手和震惊瞪眼的脸。2–6秒 从女孩左肩后反打，紫色女外星人已经站在桌子右边，冷静地把翠绿的春小胖山药片啪地立在桌上，快速推近对焦袋子正面。6–9秒 切回女孩胸上近景，她举起绿色袋子，皱眉看向画右质问。拟音是电流轻响和清脆包装声。',
            line(1,.06),line(2,2.12),line(3,6.05)),
        scene('地球人的表情',9,
            '0–4.3秒 女外星人脸部特写，眼神向左下方，一本正经观察女孩，手指在空中点一下，响一声短促电子音。4.3–7秒 切女孩正脸大特写，她吃掉一小片，咔嚓一声，杏眼猛地睁大、嘴角忍不住翘起来。外星人在画外继续说。7–9秒 俯拍手部，女孩悄悄又从打开的绿袋里抓一片，切外星人抬眉。喜剧反应紧跟每个词。',
            line(4,.1),line(5,4.38)),
        scene('看厚度',8,
            '0–2秒 女孩半侧脸近景，指尖捏起一片圆形金黄山药片，对着窗光看厚度，点头。2–3.9秒 反打女外星人自信地点头回答。3.9–8秒 利落切入美食广告，微距跟焦，从桌上的一整根带皮山药横移到几片金黄圆片，侧光下能看清酥脆颗粒和芝麻，女外星人画外解说。不要出现刀。',
            line(6,.08),line(7,2.12),line(8,3.94,slice(0,1))),
        scene('一声咔嚓',9,
            '全段只拍真实美食微距和手，画外解说。0–2.5秒 100mm微距，桌上摞起的圆片，焦点从边缘白芝麻移到金色酥壳。2.5–5.6秒 低机位逆光，一片山药片慢速落到瓷碟上，震起几粒面包屑。5.6–9秒 硬切超近俯拍，女孩自然裸手的一只食指缓缓按压翘起的酥脆山药片，到“咔嚓”时同步断成两块，几颗碎屑跳起。清晰干脆的断裂声，真实物理。',
            line(8,.1,slice(1,None)),line(9,5.65,slice(0,1))),
        scene('断面与问价',10,
            '0–4.2秒 女孩画外音。超微距，一双裸手把一片脆片掰成两半，截面送到镜头前，断面绵密、金黄薄脆，白芝麻散落在胡桃木桌上。4.2–7秒 焦点从前景脆片拉到女孩笑脸。7–9秒 切双人斜侧中景，女孩抬头挑眉问价格，女外星人看向她。9–10秒 切女外星人脸，严肃地回答，停顿制造笑点。',
            line(9,.08,slice(1,None)),line(10,4.65),line(11,8.84)),
        scene('带回母星',10,
            '0–4秒 俯视桌面跟随女外星人的银手套，由左至右快速扫过蓝、红、黄、棕、绿五个不同颜色的山药片袋，前景清晰，有哗啦声。4–6秒 拉至双人中景，女外星人推向女孩又突然变卦，自己把好几袋拢进怀里。6–7秒 切女孩错愕的脸。7–10秒 女外星人抱着零食，神情严肃地回答，边退向身后发亮的蓝色传送门，门光扫过脸，她露出得逞的微笑。结尾留半秒反应。',
            line(12,.08),line(13,6.02),line(14,7.05))
    ]
    return dict(title='带回母星继续研究',cast=(SKILL/'cast.txt').read_text().strip(),
                continuity='原木色现代公寓厨房，同一张胡桃木餐桌，奶油色橱柜、暖色吊灯和窗边自然侧逆光，浅景深。左边坐着图1中的中国成年女孩，黑短发橙发夹白毛衣，声音清亮活泼；右边站着图1中高个淡紫光头尖耳女外星人，银白太空服，胸前青蓝圆灯，声音为偏低沉的冷静成熟女声。图1下方是春小胖山药片，绿色主包装白色大字。注意正反打视线匹配。',scenes=shots,
                keywords=['春小胖山药片','地球人','眼睛变大','咔嚓','芝麻','39块9','五种口味','380克','89块9','母星'])

def source_rows(text):
    rows=[]
    text=text.strip()
    if text.startswith("“") and text.endswith("”") and "”" not in text[1:-1]:
        text=text[1:-1]
    for s in text.splitlines():
        s=s.strip().removesuffix('\\').rstrip()
        if not s or re.fullmatch(r'[（(]\d+[）)]\s*\d+\s*[Ss秒]',s):continue
        if re.fullmatch(r'[（(【\[].+[）)】\]]',s):continue
        fields=re.split('[：:]',s,maxsplit=1)
        if len(fields)!=2 or not all(a.strip() for a in fields):
            raise ValueError('请每行写成“角色：台词”。说明文字可单独一行用括号包起。')
        who,words=(a.strip() for a in fields)
        if len(who)>60:raise ValueError('角色说明过长，请每行写成“角色：台词”。')
        # Retain unabridged stage instructions in the director input.
        directed=re.fullmatch(r'(.+?)(?:对着|对|向)(.+?)(?:大喊道|问道|说道|回答道|说|问)',who)
        simplified=directed[1].strip() if directed else re.split(r'(?<=记者)(?:西装|看向|说道)|(?<=路人)(?:蓝色|从侧面)',who)[0]
        if simplified==who: simplified=re.sub(r'(?:大喊道|问道|说道|回答道)$','',who)
        if simplified=='男生路人' and '男生说' in text:simplified='男生'
        rows.append((simplified or who,words))
    if not rows:raise ValueError('请使用“角色：台词”，每行一轮对话。')
    return rows

def role_roster(text):
    """Keep original dialogue cues, grouping off-camera lines with their actor."""
    roles={}
    for cue,_ in source_rows(text):
        voice=r'(?:画外音?|旁白|VO|V\.O\.)'
        bare=re.sub(r'[（(](?:轻声|低声|高声|大声|小声|笑着|生气|惊讶|对着?.+?|看向.+?)[）)]$','',cue).strip()
        name=re.sub(rf'^[（(]?{voice}[）)]?\s*|[（(]{voice}[）)]$','',bare,flags=re.I).strip()
        offscreen=(name!=bare or bare in ('解说','解说员'))
        name=name or cue
        role=roles.setdefault(name,dict(name=name,cues=[],voice_only=True))
        if cue not in role['cues']:role['cues'].append(cue)
        if not offscreen:role['voice_only']=False
    return list(roles.values())

def timeline(text):
    """Divide intact clauses using minimum imbalance with a penalty for intra-line cuts."""
    import math
    rows=source_rows(text)
    units=[]
    for j,(role,words) in enumerate(rows):
        for part in re.findall(r'[^。！？，、；!?]+[。！？，、；!?]*|[。！？，、；!?]+',words):
            for a in range(0,len(part),24):
                s=part[a:a+24]
                units.append((j,s, max(1,len(re.sub(r'\W','',s)))+.55))
    # Keep ties identical in Python 3.12+ and Studio's JS quote preview.
    total=0
    for unit in units:total+=unit[2]
    if total>340 or total<65:raise ValueError('请检查台词长度。此模板适合约 65–310 个汉字。')
    length=min(60,max(45,round(total/4.55)))
    n=max(5,math.ceil(length/10))
    if len(units)<n:raise ValueError('请用标点将过长的对白分句。')
    dp={(0,0):(0,[])}
    for k in range(1,n+1):
        for end in range(k,len(units)+1):
            size=0
            for a in range(end-1,k-2,-1):
                size+=units[a][2]
                if size>66:break
                if (k-1,a) not in dp:continue
                score,cuts=dp[k-1,a]
                delta=size-total/n
                score+=delta*delta+(12 if a and units[a-1][0]==units[a][0] else 0)
                if (k,end) not in dp or dp[k,end][0]>score:dp[k,end]=(score,cuts+[(a,end,size)])
    if (n,len(units)) not in dp:raise ValueError('台词密度不均，请将长句拆开。')
    cuts=dp[n,len(units)][1]
    dur=[5]*n
    for _ in range(length-5*n):
        idx=max((j for j in range(n) if dur[j]<10),key=lambda j:cuts[j][2]/dur[j])
        dur[idx]+=1
    scenes=[]
    for (a,b,size),seconds in zip(cuts,dur):
        lines=[]
        prev=None
        weight=0
        for j,txt,w in units[a:b]:
            if j!=prev:
                lines.append(dict(speaker=rows[j][0],text='',start=round(.08+(seconds-.16)*weight/size,2)))
            lines[-1]['text']+=txt
            prev=j
            weight+=w
        scenes.append(dict(duration=seconds,lines=lines))
    if ''.join(l['text'] for s in scenes for l in s['lines'])!=''.join(x[1] for x in rows):
        raise ValueError('未能保留全部对白，已暂停。')
    return scenes

def planner_input(text, prompt, scenes, roster):
    user=json.dumps(dict(source=text,scenes=scenes,direction=prompt,roster=roster),ensure_ascii=False)
    return dict(model='deepseek-v4-flash',messages=[
        dict(role='system',content=(SKILL/'SKILL.md').read_text().split('---',2)[-1]),
        dict(role='user',content=user)])


def directed_plan(out, scenes, roster, text):
    try:
        def field(obj,name,limit):
            val=obj[name]
            if not isinstance(val,str) or not val.strip() or len(val)>limit:raise ValueError
            return val.strip()
        if len(out['shots'])!=len(scenes):raise ValueError
        for s,shot in zip(scenes,out['shots']):
            s.update(name=field(shot,'name',60),camera=field(shot,'camera',800))
        cast=field(out,'cast',2000)
        continuity=field(out,'continuity',800)
        missing=[r['name'] for r in roster if not r['voice_only']
                 and (r['name'] not in cast or r['name'] not in continuity)]
        if missing:
            raise RuntimeError('定妆或连戏说明缺少角色名 '+ '、'.join(missing)+'，未提交图片和视频。')
        return dict(title=field(out,'title',100),cast=cast,roster=roster,
                    continuity=continuity,scenes=scenes,
                    keywords=[k for k in out.get('keywords',[]) if isinstance(k,str) and k and k in text][:16])
    except (KeyError,IndexError,TypeError,ValueError,AttributeError):
        raise RuntimeError('分镜 JSON 不完整，未提交图片和视频。') from None


def verify(plan,text):
    scenes=plan['scenes']
    if not 5<=len(scenes)<=6 or not 45<=sum(s['duration'] for s in scenes)<=60:raise ValueError('总时长或段数不符。')
    for scene in scenes:
        if not 4<=scene['duration']<=10:raise ValueError('镜头段长度异常。')
        last=-1
        for ln in scene['lines']:
            if not last<ln['start']<scene['duration']:raise ValueError('对白时码错误。')
            last=ln['start']
    def expand(pairs):
        return [(role,ch) for role,words in pairs for ch in words if not ch.isspace()]
    if expand((l['speaker'],l['text']) for s in scenes for l in s['lines'])!=expand(source_rows(text)):
        raise ValueError('对白或角色与原稿不符，暂停提交。')
