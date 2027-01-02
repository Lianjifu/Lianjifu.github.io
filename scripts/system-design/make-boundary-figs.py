#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成《Agent OS 系统边界与核心职责》一篇的新增插图。

用法：python3 scripts/system-design/make-boundary-figs.py

排版口径与站内其它 agent-os 插图一致：900 宽、靛蓝主色、标题在顶。
框宽按实测文字宽度算，保证文字不出框；生成后用
node scripts/system-design/check-svg.cjs images/system-design/agent-os-boundary-*.svg 体检。

说明：本篇其余插图是早期手写的，没有脚本托管；这里只负责新增图的可复现生成。
"""
import os

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'images', 'system-design')
FONT = "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif"

C_MAIN = '#1f2328'
C_SUB = '#6b7280'
C_BODY = '#3d4450'
C_WARN = '#a25c4a'
C_LINE = '#6f79d4'
C_FILL = '#f1f2fb'
C_BOX = '#ffffff'
C_SOFT = '#f7f7f4'
C_EDGE = '#d5d8e2'


def cw(ch, size):
    c = ord(ch)
    if c >= 0x2e80:
        return size
    if ch == ' ':
        return size * 0.3
    if ch.isupper():
        return size * 0.66
    if ch in "iljt.,:;'|!()[]":
        return size * 0.3
    if ch in 'mwMW':
        return size * 0.86
    return size * 0.56


def tw(s, size):
    return sum(cw(c, size) for c in s)


class Fig:
    def __init__(self, height, title):
        self.h = height
        self.title = title
        self.parts = []
        self.texts = []

    def rect(self, x, y, w, h, fill=C_BOX, stroke=C_LINE, sw=1.6, dash=None, rx=6):
        d = ' stroke-dasharray="%s"' % dash if dash else ''
        self.parts.append(
            f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}"{d}/>'
        )

    def text(self, x, y, s, size=11, anchor='middle', fill=C_MAIN, weight=None):
        w = ' font-weight="%s"' % weight if weight else ''
        self.parts.append(
            f'<text x="{x}" y="{y}" font-family="{FONT}" font-size="{size}" fill="{fill}" text-anchor="{anchor}"{w}>{s}</text>'
        )
        self.texts.append((x, y, s, size, anchor))

    def line(self, x1, y1, x2, y2, color=C_SUB, sw=1, dash=None, arrow=True):
        d = ' stroke-dasharray="%s"' % dash if dash else ''
        m = ' marker-end="url(#ar)"' if arrow else ''
        self.parts.append(
            f'<path d="M{x1} {y1} L{x2} {y2}" fill="none" stroke="{color}" stroke-width="{sw}"{d}{m}/>'
        )

    def box(self, x, y, w, h, title, sub=None, fail=None, tsize=11, fill=C_BOX, stroke=C_LINE, sw=1.6):
        self.rect(x, y, w, h, fill=fill, stroke=stroke, sw=sw)
        self.text(x + w / 2, y + 24, title, size=tsize, weight='600')
        if sub:
            self.text(x + w / 2, y + 44, sub, size=10, fill=C_SUB)
        if fail:
            self.text(x + w / 2, y + 64, fail, size=10, fill=C_WARN)

    def note(self, x, y, lines, size=10.5, color=C_BODY, anchor='start'):
        for i, ln in enumerate(lines):
            self.text(x, y + i * 19, ln, size=size, anchor=anchor, fill=color)

    def render(self):
        head = (
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 %d" width="900" height="%d" role="img">'
            '<defs><marker id="ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" '
            'orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#6b7280"/></marker></defs>'
            '<rect width="900" height="%d" fill="#ffffff"/>' % (self.h, self.h, self.h)
        )
        title = (
            '<text x="450" y="26" font-family="%s" font-size="16" fill="#1f2328" text-anchor="middle" '
            'font-weight="600">%s</text>' % (FONT, self.title)
        )
        return head + title + ''.join(self.parts) + '</svg>'


def fit(fig, name):
    warn = []
    for x, y, s, size, anchor in fig.texts:
        w = tw(s, size)
        x0 = x - w / 2 if anchor == 'middle' else x
        x1 = x + w / 2 if anchor == 'middle' else x + w
        if x0 < 2 or x1 > 898:
            warn.append('%s：文本超宽「%s」(%.0f–%.0f)' % (name, s, x0, x1))
    return warn


def save(fig, name):
    open(os.path.join(OUT, name), 'w', encoding='utf-8').write(fig.render())
    print('写入', name)


# ------------------------------------------------ 1 自建还是复用
def fig_build_or_reuse():
    f = Fig(560, '一块能力该不该自建：一条判据、两个结论与三种接入方式')
    f.rect(36, 56, 828, 54, fill=C_FILL, stroke=C_LINE, sw=1.4, rx=6)
    f.text(52, 80, '判据', size=11, anchor='start', weight='600')
    f.text(52, 100, '这块能力在 Agent 场景下的形态，和在别的领域下的形态，是不是同一种东西？', size=11.5, fill=C_BODY, anchor='start')
    f.rect(36, 128, 400, 122, fill=C_BOX, stroke=C_LINE, sw=1.6, rx=6)
    f.text(236, 154, '结论一：不是同一种东西', size=12, weight='600')
    f.note(52, 178, [
        '只有 Agent 场景才逼出这种形态，搬到别的领域就没意义。',
        '这一侧归 Agent OS 自建。',
    ], size=10.5)
    f.note(52, 218, [
        '上下文装配、任务与推理的耦合、',
        '工具调用的授权链、Agent 实例的生命周期。',
    ], size=10.5, color=C_SUB)
    f.rect(464, 128, 400, 122, fill=C_BOX, stroke=C_LINE, sw=1.6, rx=6)
    f.text(664, 154, '结论二：是同一种东西', size=12, weight='600')
    f.note(480, 178, [
        '换个领域还能原样用，语义与接口都吻合。',
        '这一侧归成熟基础设施，不要重复造。',
    ], size=10.5)
    f.note(480, 218, [
        '状态存储、消息队列、容器编排、',
        '向量检索、密钥管理、链路追踪。',
    ], size=10.5, color=C_SUB)
    f.text(450, 284, '落到成熟基础设施这一侧，还有三种接入方式', size=12, weight='600')
    ways = [
        ('直接依赖', '接口与语义都吻合', '按组件既有接口接入，不做二次抽象'),
        ('加适配层', '能力满足多数需求', '把差异收在边界内，不让对方的模型泄进来'),
        ('自己建', '差异吃掉适配层', '适配层越写越厚，或行为与 Agent 执行语义冲突'),
    ]
    x = 36
    for name, cond, act in ways:
        f.rect(x, 300, 264, 104, fill=C_BOX, stroke=C_LINE, sw=1.4, rx=6)
        f.text(x + 132, 326, name, size=12, weight='600')
        f.text(x + 132, 348, cond, size=10, fill=C_SUB)
        f.note(x + 14, 372, [
            act,
        ], size=10)
        if x < 600:
            f.line(x + 267, 352, x + 291, 352, color=C_LINE)
        x += 296
    f.rect(36, 424, 828, 76, fill=C_SOFT, stroke=C_EDGE, sw=1.2, rx=6)
    f.text(52, 448, '两条容易踩的坑', size=11, anchor='start', weight='600')
    f.note(52, 470, [
        '拿「我们没有这个组件」当自建理由——先确认成熟组件的语义是否真的够用，而不是先确认自己手上没有；',
        '拿「接入要写适配层」当自建理由——适配层正好是边界该在的地方，它把差异挡在 Agent OS 之外。',
    ], size=10.5)
    f.note(36, 526, ['判据不变，结论会随基础设施成熟度而变：今天的第三方组件，明天可能就是自建的对象。'], size=10.5, color=C_SUB)
    return f


FIGURES = [
    ('agent-os-boundary-build-vs-reuse.svg', fig_build_or_reuse),
]

warnings = []
for name, fn in FIGURES:
    f = fn()
    warnings += fit(f, name)
    save(f, name)

for w in warnings:
    print('！', w)
print('共 %d 张' % len(FIGURES))
