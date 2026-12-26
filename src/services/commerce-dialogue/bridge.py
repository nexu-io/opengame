"""JSON boundary for Studio. All provider calls and credentials stay in AMR."""
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import director


def run(request):
    text = request['script'].strip()
    direction = request.get('direction', '').strip()
    locked = request.get('locked')
    if locked:
        # Studio also accepts user-specified durations and short scripts.
        scenes = locked
        roles = {}
        for scene in scenes:
            for line in scene['lines']:
                name = line.pop('actor')
                voice = line.pop('offscreen')
                role = roles.setdefault(name, dict(name=name, cues=[], voice_only=True))
                if line['speaker'] not in role['cues']:
                    role['cues'].append(line['speaker'])
                if not voice:
                    role['voice_only'] = False
        roster = list(roles.values())
    else:
        roster = director.role_roster(text)
        if request.get('example'):
            plan = director.example('\n'.join(a+'：'+b for a,b in director.source_rows(text)))
        else:
            scenes = director.timeline(text)
    if not request.get('example'):
        if 'answer' not in request:
            req = director.planner_input(text, direction, scenes, roster)
            system, user = req['messages']
            return dict(model=req['model'], instructions=system['content'], text=user['content'])
        plan = director.directed_plan(request['answer'], scenes, roster, text)
    if not locked:
        director.verify(plan, text)
    return dict(**plan, videos=[director.compile_video(plan, scene, None) for scene in plan['scenes']])


if __name__ == '__main__':
    try:
        result = run(json.load(sys.stdin))
    except (ValueError, RuntimeError) as error:
        result = dict(error=str(error))
    print(json.dumps(result, ensure_ascii=False))
