#!/usr/bin/env python3
"""找出全系列里跨篇重复的句子——模板话最容易在这里露出来。

用法：python3 scripts/deepseek-harness/find-dupes.py [阈值]
"""
import glob
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SRC = os.path.join(ROOT, 'docs', 'deepseek-harness-source')

THRESHOLD = float(sys.argv[1]) if len(sys.argv) > 1 else 0.6


def sentences(text):
    body = text.split('---', 2)[-1]
    body = re.sub(r'```.*?```', '', body, flags=re.S)
    body = re.sub(r'<div class="dsh-lab".*?</div>\s*</div>\s*</div>', '', body, flags=re.S)
    body = re.sub(r'<[^>]+>', ' ', body)
    body = re.sub(r'^>.*$', '', body, flags=re.M)
    body = re.sub(r'^\|.*$', '', body, flags=re.M)
    body = re.sub(r'^#.*$', '', body, flags=re.M)
    # 缩进代码块：正文里贴的源码常常是缩进的，不是围栏代码
    body = re.sub(r'(?:^(?: {4}|\t).*\n?)+', '', body, flags=re.M)
    # 行内代码：`ctx.foo` 这类片段不是散文
    body = re.sub(r'`[^`]*`', '', body)
    out = []
    for s in re.split(r'[。！？\n]', body):
        s = s.strip()
        # 只留中文散文：源码片段即使漏过了上面的清洗，也会被这里挡掉
        if len(s) >= 14 and len(re.findall(r'[一-鿿]', s)) >= 8:
            out.append(s)
    return out


def sim(a, b):
    """字符二元组的 Dice 系数。"""
    if a == b:
        return 1.0
    ga = set(a[i:i + 2] for i in range(len(a) - 1))
    gb = set(b[i:i + 2] for i in range(len(b) - 1))
    if not ga or not gb:
        return 0.0
    return 2 * len(ga & gb) / (len(ga) + len(gb))


def main():
    docs = {}
    for f in sorted(glob.glob(os.path.join(SRC, '*.md'))):
        docs[os.path.basename(f)[:2]] = sentences(open(f, encoding='utf-8').read())

    # 倒排索引：只比较共享稀有二元组的句子对
    from collections import defaultdict
    index = defaultdict(list)
    for k in docs:
        for i, s in enumerate(docs[k]):
            grams = set(s[j:j + 2] for j in range(len(s) - 1))
            for g in grams:
                index[g].append((k, i))
    common = set()
    for g, lst in index.items():
        if len(lst) > 40:      # 过于常见的二元组没有区分力
            continue
        for a in range(len(lst)):
            for b in range(a + 1, len(lst)):
                ka, ia = lst[a]
                kb, ib = lst[b]
                if ka != kb:
                    common.add((ka, ia, kb, ib))
    hits = []
    for ka, ia, kb, ib in sorted(common):
        sa, sb = docs[ka][ia], docs[kb][ib]
        if abs(len(sa) - len(sb)) > max(len(sa), len(sb)) * 0.5:
            continue
        s = sim(sa, sb)
        if s >= THRESHOLD:
            hits.append((s, ka, kb, sa, sb))
    hits.sort(reverse=True)
    for s, ka, kb, sa, sb in hits:
        print('%.2f  %s ↔ %s' % (s, ka, kb))
        print('   A: ' + sa[:78])
        print('   B: ' + sb[:78])
    print('\n共 %d 对（阈值 %.2f）' % (len(hits), THRESHOLD))


if __name__ == '__main__':
    main()
