#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成《Agent OS 能力进化与持续优化》一篇的新增插图。

用法：python3 scripts/system-design/make-evolution-figs.py

排版口径与本篇其余插图一致：750 宽、靛蓝主色、橙色标重点、标题在顶。
框宽按实测文字宽度算，保证文字不出框；生成后用
node scripts/system-design/check-svg.cjs images/system-design/agent-os-evo-*.svg 体检。

说明：本篇其余插图是早期手写的，没有脚本托管；这里只负责新增图的可复现生成。
"""
import os

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'images', 'system-design')
FONT = "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif"

C_MAIN = '#1f2328'
C_SUB = '#6b7280'
C_BODY = '#3d4450'
C_HOT = '#a2541f'
C_LINE = '#6f79d4'
C_FILL = '#eef2fb'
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

    def rect(self, x, y, w, h, fill=C_BOX, stroke=C_LINE, sw=1.4, dash=None, rx=6):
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

    def box(self, x, y, w, h, title, sub=None, fail=None, tsize=11, fill=C_BOX, stroke=C_LINE, sw=1.4):
        self.rect(x, y, w, h, fill=fill, stroke=stroke, sw=sw)
        self.text(x + w / 2, y + 24, title, size=tsize, weight='600')
        if sub:
            self.text(x + w / 2, y + 44, sub, size=10, fill=C_SUB)
        if fail:
            self.text(x + w / 2, y + 64, fail, size=10, fill=C_HOT)

    def note(self, x, y, lines, size=10, color=C_BODY, anchor='start'):
        for i, ln in enumerate(lines):
            self.text(x, y + i * 18, ln, size=size, anchor=anchor, fill=color)

    def render(self):
        head = (
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 750 %d" width="750" height="%d" role="img">'
            '<defs><marker id="ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" '
            'orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#6b7280"/></marker></defs>'
            '<rect width="750" height="%d" fill="#ffffff"/>' % (self.h, self.h, self.h)
        )
        title = (
            '<text x="375" y="24" font-family="%s" font-size="15" fill="#1f2328" text-anchor="middle" '
            'font-weight="600">%s</text>' % (FONT, self.title)
        )
        return head + title + ''.join(self.parts) + '</svg>'


def fit(fig, name):
    warn = []
    for x, y, s, size, anchor in fig.texts:
        w = tw(s, size)
        x0 = x - w / 2 if anchor == 'middle' else x
        x1 = x + w / 2 if anchor == 'middle' else x + w
        if x0 < 2 or x1 > 748:
            warn.append('%s：文本超宽「%s」(%.0f–%.0f)' % (name, s, x0, x1))
    return warn


def save(fig, name):
    open(os.path.join(OUT, name), 'w', encoding='utf-8').write(fig.render())
    print('写入', name)


# ------------------------------------------------ 1 五类兼容问题
def fig_compat():
    f = Fig(510, '五类版本兼容问题与各自的守卫')
    heads = [(16, 150, '兼容问题'), (172, 200, '会坏在哪'), (378, 110, '属于哪一层'), (494, 240, '靠什么守住')]
    for x, w, name in heads:
        f.text(x + 8, 50, name, size=10, anchor='start', fill=C_SUB)
    rows = [
        ('提示词与模型版本', '换了模型之后旧提示词还成立吗', '行为层',
         '契约测试：新旧模型跑同一批用例'),
        ('工作流与工具接口', '工作流引用的工具参数变了', '接口层',
         '参数契约校验加契约测试'),
        ('Agent 与技能依赖', '工具改了语义，技能悄悄失真', '行为层',
         '行为比对：结构一致但取值不同'),
        ('插件与运行时版本', '插件用到的平台接口被移除', '兼容性',
         '兼容性声明要被真的校验'),
        ('记忆结构', '旧记忆还在被读，格式却已变', '数据与语义',
         '迁移脚本加双写，旧格式只读'),
    ]
    y = 60
    for name, bad, layer, guard in rows:
        f.rect(16, y, 718, 60, fill=C_BOX, stroke=C_LINE, sw=1.2, rx=6)
        f.text(24, y + 26, name, size=10.5, anchor='start', weight='600')
        f.text(180, y + 26, bad, size=9.5, anchor='start', fill=C_MAIN)
        f.text(386, y + 26, layer, size=9.5, anchor='start', fill=C_SUB)
        f.text(502, y + 26, guard, size=9.5, anchor='start', fill=C_MAIN)
        y += 66
    f.rect(16, y + 6, 718, 74, fill=C_SOFT, stroke=C_EDGE, sw=1.2, rx=6)
    f.text(32, y + 30, '前四类可以用规则判定，第五类只能靠迁移', size=11, anchor='start', weight='600')
    f.note(32, y + 52, [
        '语义化版本只回答「能不能装」，回答不了「装了之后行为会不会变」——',
        '后者只能靠契约测试：升级一个组件时，跑一遍依赖它的那些任务的关键用例。',
    ], size=9.5)
    return f


# ------------------------------------------------ 2 RSI 风险梯度
def fig_risk_gradient():
    f = Fig(510, '自主改进的六级风险梯度：越往下越难验证、越难回退')
    levels = [
        ('L1', '提示词优化', '低', '分钟级', '固定基准集对比'),
        ('L2', '上下文、记忆优化', '中', '分钟级', '固定基准集对比'),
        ('L3', '工作流、工具策略优化', '中', '分钟级', '回归 + 灰度'),
        ('L4', 'Agent 协作策略优化', '高', '小时级', '协作链路回归'),
        ('L5', '模型微调与训练数据', '高', '小时级', '重建基线'),
        ('L6', '自主修改核心架构与算法', '很高', '不可控', '评估体系本身可能被绕过'),
    ]
    x0, y0 = 20, 52
    rowH = 56
    for i, (lv, obj, diff, back, verify) in enumerate(levels):
        y = y0 + i * (rowH + 6)
        w = 710 - i * 34
        fill = C_FILL if i < 3 else (C_SOFT if i < 5 else '#fdf3ea')
        stroke = C_LINE if i < 3 else (C_EDGE if i < 5 else C_HOT)
        f.rect(x0, y, w, rowH, fill=fill, stroke=stroke, sw=1.4, rx=6)
        f.text(x0 + 14, y + 24, lv, size=12, anchor='start', weight='600')
        f.text(x0 + 48, y + 24, obj, size=11, anchor='start', fill=C_MAIN)
        f.text(x0 + 48, y + 42, '难度 ' + diff + '　回滚 ' + back + '　验证 ' + verify, size=9.5, anchor='start', fill=C_SUB)
        tag = ('可回滚', '可回滚', '可回滚', '回滚代价高', '回滚代价高', '不可回滚')[i]
        f.text(x0 + w - 14, y + 24, tag, size=10, anchor='end',
               fill=C_BODY if i < 3 else C_HOT)
    y = y0 + len(levels) * (rowH + 6) + 4
    f.rect(20, y, 710, 56, fill=C_SOFT, stroke=C_EDGE, sw=1.2, rx=6)
    f.text(36, y + 22, '推进顺序：先把 L1–L3 跑稳，让改进闭环在低风险层形成稳定节奏，再逐步往上走。',
           size=10.5, anchor='start', weight='600')
    f.text(36, y + 42, '这张表是风险梯度，不只是难度梯度：越往下，改动越难验证、影响面越大、回滚成本越高。',
           size=10, anchor='start', fill=C_BODY)
    return f


FIGURES = [
    ('agent-os-evo-compat.svg', fig_compat),
    ('agent-os-evo-risk-gradient.svg', fig_risk_gradient),
]

warnings = []
for name, fn in FIGURES:
    f = fn()
    warnings += fit(f, name)
    save(f, name)

for w in warnings:
    print('！', w)
print('共 %d 张' % len(FIGURES))
