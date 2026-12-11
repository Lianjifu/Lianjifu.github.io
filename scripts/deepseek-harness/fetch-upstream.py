#!/usr/bin/env python3
"""把上游 deepseek-harness 的源码按专题分片抓下来，供写稿时本地查阅。

用法：python3 scripts/deepseek-harness/fetch-upstream.py [输出目录]
默认输出到 /tmp/dsh-cache/<专题>/，同时把对应的中文子系统文档一并抓下来。
"""
import json
import os
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor

TREE = '/tmp/dsh-tree.json'
RAW = 'https://raw.githubusercontent.com/deepseek-ai/deepseek-harness/HEAD/'
OUT = sys.argv[1] if len(sys.argv) > 1 else '/tmp/dsh-cache'

AREAS = {
    '07-llm-adapter': {
        'pkgs': ['packages/llm/'],
        'docs': ['docs/subsystems/llm-streaming.zh.md', 'docs/deepseek-llm-api-wire-extensions.zh.md'],
    },
    '08-sandbox': {
        'pkgs': ['packages/sandbox/', 'packages/spill/', 'packages/guard/', 'packages/fs/fs-sandbox/',
                 'packages/shell/bash-sandbox/', 'packages/shell/pwsh-sandbox/', 'packages/experimental/environment/'],
        'docs': ['docs/subsystems/sandbox.zh.md', 'docs/subsystems/spill.zh.md', 'docs/subsystems/environment.zh.md'],
    },
    '09-approval-interaction': {
        'pkgs': ['packages/interaction/'],
        'docs': ['docs/subsystems/approval.zh.md', 'docs/subsystems/permission-presets.zh.md',
                 'docs/subsystems/user-questions.zh.md'],
    },
    '10-capability-inbound': {
        'pkgs': ['packages/mcp/', 'packages/skill/', 'packages/extensions/', 'packages/boot/plugin-market/'],
        'docs': ['docs/subsystems/mcp.zh.md', 'docs/subsystems/skills.zh.md', 'docs/subsystems/extensions.zh.md'],
    },
    '11-subagent': {
        'pkgs': ['packages/subagent/', 'packages/team/', 'packages/acp/'],
        'docs': ['docs/subsystems/subagent.zh.md', 'docs/subsystems/agent-team.zh.md',
                 'docs/subsystems/claude-code-mods.zh.md'],
    },
    '12-orchestration': {
        'pkgs': ['packages/workflow/', 'packages/ptc-runtime/'],
        'docs': ['docs/subsystems/workflow.zh.md', 'docs/subsystems/ptc-runtime.zh.md'],
    },
    '13-long-running': {
        'pkgs': ['packages/schedule/', 'packages/jobs/', 'packages/goal/', 'packages/plan/'],
        'docs': ['docs/subsystems/schedule.zh.md', 'docs/subsystems/jobs.zh.md', 'docs/subsystems/goal.zh.md',
                 'docs/subsystems/plan.zh.md'],
    },
    '14-context-budget': {
        'pkgs': ['packages/context/', 'packages/compaction/', 'packages/llm/token-meter/'],
        'docs': ['docs/subsystems/compaction.zh.md', 'docs/subsystems/token-meter.zh.md',
                 'docs/subsystems/session-reference.zh.md', 'docs/subsystems/system-prompt.zh.md'],
    },
    '15-workspace-deliverables': {
        'pkgs': ['packages/workspace/', 'packages/deliverables/'],
        'docs': ['docs/subsystems/workspace.zh.md', 'docs/subsystems/deliverables.zh.md',
                 'docs/subsystems/worktrees.zh.md'],
    },
    '16-persistence-backends': {
        'pkgs': ['packages/storage/', 'packages/session/session-persistence-sqlite/'],
        'docs': ['docs/subsystems/persistence.zh.md', 'docs/subsystems/storage.zh.md'],
    },
    '17-frontend-gateway': {
        'pkgs': ['packages/api/', 'packages/host/', 'packages/client/connection/',
                 'packages/client/remote-connection/', 'packages/client/web/', 'packages/client/modules/'],
        'docs': ['docs/subsystems/web-client.zh.md', 'docs/subsystems/web-server.zh.md',
                 'docs/api-gateway.zh.md'],
    },
    '18-session-query': {
        'pkgs': ['packages/session-query/', 'packages/feedback/'],
        'docs': ['docs/subsystems/session-query.zh.md', 'docs/subsystems/feedback.zh.md',
                 'docs/subsystems/session-title.zh.md'],
    },
    '19-typert-codegen': {
        'pkgs': ['packages/typert/'],
        'docs': ['docs/subsystems/typert.zh.md'],
    },
    '20-typert-protocol': {
        'pkgs': ['packages/typert/protocol/'],
        'docs': ['docs/subsystems/typert.zh.md'],
    },
    '21-typert-registry': {
        'pkgs': ['packages/typert/registry/'],
        'docs': ['docs/subsystems/typert.zh.md'],
    },
    '22-typert-loader': {
        'pkgs': ['packages/typert/loader/'],
        'docs': ['docs/subsystems/typert.zh.md'],
    },
    '23-remote-call': {
        'pkgs': ['packages/api/gateway/', 'packages/api/remote-access/'],
        'docs': ['docs/api-gateway.zh.md', 'docs/subsystems/typert.zh.md'],
    },
}


def fetch(url, dest):
    if os.path.exists(dest) and os.path.getsize(dest) > 0:
        return True
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    for _ in range(3):
        try:
            with urllib.request.urlopen(url, timeout=30) as r:
                data = r.read()
            if not data:
                continue
            with open(dest, 'wb') as f:
                f.write(data)
            return True
        except Exception:
            continue
    return False


def main():
    tree = json.load(open(TREE))
    blobs = [t['path'] for t in tree['tree'] if t['type'] == 'blob']
    total = 0
    failed = 0
    for area, spec in AREAS.items():
        files = [p for p in blobs if p.endswith('.ts') and '/src/' in p and '/test/' not in p
                 and '/node_modules/' not in p and any(p.startswith(pre) for pre in spec['pkgs'])]
        files += spec['docs']
        jobs = [(RAW + p, os.path.join(OUT, area, p)) for p in files]
        with ThreadPoolExecutor(max_workers=16) as ex:
            results = list(ex.map(lambda j: fetch(j[0], j[1]), jobs))
        ok = sum(1 for r in results if r)
        total += len(jobs)
        failed += len(jobs) - ok
        print(f'{area}: {ok}/{len(jobs)}')
    print(f'合计 {total} 个文件，失败 {failed}')


if __name__ == '__main__':
    main()
