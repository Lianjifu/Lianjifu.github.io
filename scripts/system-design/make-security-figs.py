#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成《Agent OS 安全治理与运行保障》一篇的十六张插图。

用法：python3 scripts/system-design/make-security-figs.py

排版口径与站内其它 agent-os 插图一致：900 宽、靛蓝主色、标题在顶。
框宽按实测文字宽度算，保证文字不出框；生成后用
node scripts/system-design/check-svg.cjs images/system-design/agent-os-assurance-*.svg 体检。
"""
import os

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'images', 'system-design')
FONT = "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif"

C_MAIN = '#1f2328'
C_SUB = '#6b7280'
C_WARN = '#a25c4a'
C_LINE = '#6f79d4'
C_FILL = '#f1f2fb'
C_BOX = '#ffffff'
C_SOFT = '#f7f7f5'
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
    """线、框、文字分三批渲染：先画线，再画框，最后画字。

    分批是为了避免「后画的实心框盖住先画的文字」——这类问题在浏览器里
    表现为文字凭空消失，几何检查却看不出来。
    """

    def __init__(self, height, title):
        self.h = height
        self.title = title
        self.bgs = []
        self.lines = []
        self.rects = []
        self.texts = []

    def rect(self, x, y, w, h, fill=C_BOX, stroke=C_LINE, sw=1.6, dash=None, rx=6, bg=False):
        d = ' stroke-dasharray="%s"' % dash if dash else ''
        tag = (
            f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}"{d}/>'
        )
        (self.bgs if bg else self.rects).append(tag)

    def text(self, x, y, s, size=10, anchor='start', fill=C_MAIN, weight=None):
        w = ' font-weight="%s"' % weight if weight else ''
        self.texts.append(
            f'<text x="{x}" y="{y}" font-family="{FONT}" font-size="{size}" fill="{fill}" text-anchor="{anchor}"{w}>{s}</text>'
        )

    def line(self, x1, y1, x2, y2, color=C_SUB, sw=1.2, dash=None, arrow=True):
        d = ' stroke-dasharray="%s"' % dash if dash else ''
        m = ' marker-end="url(#ar)"' if arrow else ''
        self.lines.append(
            f'<path d="M{x1} {y1} L{x2} {y2}" fill="none" stroke="{color}" stroke-width="{sw}"{d}{m}/>'
        )

    def path(self, d, color=C_SUB, sw=1.2, dash=None, arrow=True):
        da = ' stroke-dasharray="%s"' % dash if dash else ''
        m = ' marker-end="url(#ar)"' if arrow else ''
        self.lines.append(f'<path d="{d}" fill="none" stroke="{color}" stroke-width="{sw}"{da}{m}/>')

    def chip(self, x, y, w, h, label, size=10, fill=C_SOFT, stroke=C_EDGE, color=C_MAIN, weight=None):
        self.rect(x, y, w, h, fill=fill, stroke=stroke, sw=1.2, rx=4)
        self.text(x + w / 2, y + h / 2 + size * 0.36, label, size=size, anchor='middle', fill=color, weight=weight)

    def chips(self, x, y, labels, size=10, gap=8, h=22, fill=C_SOFT, stroke=C_EDGE, maxw=None):
        """一排胶囊标签，返回排完后的右边界。"""
        cx = x
        for lb in labels:
            w = tw(lb, size) + 18
            if maxw is not None and cx + w > x + maxw:
                break
            self.chip(cx, y, w, h, lb, size=size, fill=fill, stroke=stroke)
            cx += w + gap
        return cx - gap

    def box(self, x, y, w, h, title, sub=None, fail=None, tsize=11):
        self.rect(x, y, w, h, fill=C_BOX, stroke=C_LINE, sw=1.6, rx=6)
        self.text(x + w / 2, y + 22, title, size=tsize, anchor='middle', weight='600')
        if sub:
            self.text(x + w / 2, y + 40, sub, size=10, anchor='middle', fill=C_SUB)
        if fail:
            self.text(x + w / 2, y + 56, fail, size=10, anchor='middle', fill=C_WARN)

    def band(self, x, y, w, h, label, items, item_size=10, gap=None):
        self.rect(x, y, w, h, fill=C_FILL, stroke=C_LINE, sw=1.2, dash='6 4', rx=6)
        self.text(x + 14, y + 22, label, size=11, anchor='start', weight='600')
        n = len(items)
        span = w - 40
        step = span / n
        for i, it in enumerate(items):
            self.text(x + 20 + step * (i + 0.5), y + h - 16, it, size=item_size, anchor='middle', fill=C_SUB)

    def note(self, x, y, lines, size=10, color=C_SUB):
        for i, ln in enumerate(lines):
            if not ln:
                continue
            self.text(x, y + i * 17, ln, size=size, anchor='start', fill=color)

    def render(self):
        head = (
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 %d" width="900" height="%d" role="img">'
            '<defs><marker id="ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" '
            'orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#6b7280"/></marker>'
            '<marker id="arb" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" '
            'orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#6f79d4"/></marker></defs>'
            '<rect width="900" height="%d" fill="#ffffff"/>' % (self.h, self.h, self.h)
        )
        title = (
            '<text x="450" y="26" font-family="%s" font-size="16" fill="#1f2328" text-anchor="middle" '
            'font-weight="600">%s</text>' % (FONT, self.title)
        )
        return head + title + ''.join(self.bgs) + ''.join(self.lines) + ''.join(self.rects) + ''.join(self.texts) + '</svg>'


def save(fig, name):
    svg = fig.render()
    open(os.path.join(OUT, name), 'w', encoding='utf-8').write(svg)
    print('写入', name)


def need(text, size, limit, where):
    """文字宽度必须放得下，放不下就直接报错，不留到体检阶段才发现。"""
    w = tw(text, size)
    if w > limit:
        raise SystemExit('文字放不进框（%s）：「%s」宽 %.0f > %.0f' % (where, text, w, limit))
    return w


# ---------------------------------------------------------------- 1 分层结构
def fig_layers():
    f = Fig(690, 'Agent OS 安全治理与运行保障的分层结构')
    LX, MX, RX = 28, 178, 638
    MW, RW = 440, 238

    # 左侧：Agent OS 之外
    f.rect(LX, 96, 132, 552, fill=C_SOFT, stroke=C_EDGE, sw=1.2, rx=6)
    f.text(LX + 66, 120, 'Agent OS 之外', size=11, anchor='middle', weight='600')
    f.note(LX + 16, 150, ['模型服务', '企业业务系统', '基础设施', '', '这三类不在', '治理范围内，', '但每一次调用', '都要经过它们的', '边界'], 10)

    # 右侧：横向约束
    f.rect(RX, 96, RW, 552, fill=C_FILL, stroke=C_LINE, sw=1.2, dash='6 4', rx=6)
    f.text(RX + RW / 2, 120, '贯穿六层的横向约束', size=11, anchor='middle', weight='600')
    cons = [
        ('身份与租户边界', '每一次调用都带着主体、', '租户与授权范围'),
        ('动作授权', '模型提出动作，', '不等于获得执行权限'),
        ('状态所有权', '授权决定、审批记录、', '评估结果各有归属'),
        ('结果验收', '以业务回执为准，', '模型说法不算业务事实'),
    ]
    y = 152
    for t, d1, d2 in cons:
        f.text(RX + 18, y, t, size=11, weight='600')
        f.text(RX + 30, y + 18, d1, size=9, fill=C_SUB)
        f.text(RX + 30, y + 34, d2, size=9, fill=C_SUB)
        y += 66
    f.text(RX + 18, 428, '四条约束不占层位，', size=10, fill=C_MAIN)
    f.text(RX + 30, 446, '但每一层都要落一次。', size=10, fill=C_MAIN)
    f.text(RX + 18, 476, '漏掉一层，就漏掉一次', size=10, fill=C_MAIN)
    f.text(RX + 30, 494, '校验。', size=10, fill=C_MAIN)

    # 中间六层
    layers = [
        ('身份与信任层', '谁在发起这次调用', ['用户认证', 'Agent 身份', '工具身份', '服务身份']),
        ('权限与策略层', '这次调用允不允许', ['授权决策', '策略匹配', '最小权限']),
        ('执行安全层', '在哪里执行', ['工具调用校验', '沙箱隔离', '网络访问控制']),
        ('数据保护层', '能看见什么', ['数据访问控制', '脱敏', '加密', '信息防泄漏']),
        ('人工治理层', '要不要人点头', ['高风险操作审批', '人工接管', '执行干预']),
        ('运行保障层', '出问题怎么收场', ['审计', '可观测性', '质量评估', '高可用与资源管理']),
    ]
    y = 96
    for name, ask, items in layers:
        f.rect(MX, y, MW, 84, fill=C_BOX, stroke=C_LINE, sw=1.6, rx=6)
        f.text(MX + 16, y + 24, name, size=12, weight='600')
        f.text(MX + 16 + tw(name, 12) + 12, y + 24, ask, size=10, fill=C_SUB)
        f.chips(MX + 16, y + 40, items, size=10, maxw=MW - 32)
        if y > 96:
            f.line(MX + MW / 2, y - 12, MX + MW / 2, y - 2, color=C_LINE)
        y += 92
    return f


# ---------------------------------------------------------------- 2 主链流程
def fig_chain():
    f = Fig(600, 'Agent OS 一次受控执行的主链流程')

    # 上排六站
    top = [
        ('用户指令进入', '接入网关'),
        ('身份认证与租户派生', '身份服务'),
        ('任务与意图解析', '任务服务'),
        ('能力与权限解析', '策略引擎'),
        ('执行计划生成', '规划器'),
        ('动作风险评估', '策略引擎'),
    ]
    bw, gap, x0, y0, y1 = 124, 20, 32, 74, 232
    for i, (t, m) in enumerate(top):
        x = x0 + i * (bw + gap)
        f.rect(x, y0, bw, 86, fill=C_BOX, stroke=C_LINE, sw=1.6, rx=6)
        f.text(x + bw / 2, y0 + 26, t, size=10, anchor='middle', weight='600')
        f.text(x + bw / 2, y0 + 44, m, size=9, anchor='middle', fill=C_SUB)
        need(t, 10, bw - 12, t)
        if i:
            f.line(x - gap + 2, y0 + 43, x - 3, y0 + 43, color=C_LINE, arrow=True)

    # 折返：从第六站绕到下排第一站
    f.path('M%d %d L%d %d L%d %d L%d %d' % (
        x0 + 5 * (bw + gap) + bw / 2, y0 + 86,
        x0 + 5 * (bw + gap) + bw / 2, y0 + 110,
        x0 + bw / 2, y0 + 110,
        x0 + bw / 2, y1 - 2), color=C_SUB, dash='5 4')

    # 下排五站
    bot = [
        ('是否需要人工审批？', '按 R0–R3 定级'),
        ('隔离执行环境内执行工具', '工具网关 · 沙箱'),
        ('结果校验与副作用确认', '以业务回执为准'),
        ('审计与可观测落账', '审计 · 链路追踪'),
        ('结果交付与任务收敛', '交付层'),
    ]
    for i, (t, m) in enumerate(bot):
        x = x0 + i * (bw + gap)
        fill = C_FILL if i == 0 else C_BOX
        f.rect(x, y1, bw, 86, fill=fill, stroke=C_LINE, sw=1.6, rx=6)
        f.text(x + bw / 2, y1 + 26, t, size=10, anchor='middle', weight='600')
        f.text(x + bw / 2, y1 + 44, m, size=9, anchor='middle', fill=C_SUB)
        need(t, 10, bw - 12, t)
        if i:
            f.line(x - gap + 2, y1 + 43, x - 3, y1 + 43, color=C_LINE, arrow=True)

    # 审批支路：挂在「是否需要人工审批」下面，恢复时从右侧绕回「隔离执行」
    f.rect(32, 372, 300, 74, fill='#fbf3ef', stroke=C_WARN, sw=1.4, dash='6 4', rx=6)
    f.text(48, 396, '审批支路：任务挂起 → 人工复核', size=10, fill=C_MAIN)
    f.text(48, 414, '挂起期间任务状态必须落盘，', size=9, fill=C_SUB)
    f.text(48, 430, '检查点要能接上', size=9, fill=C_SUB)
    f.path('M%d %d L%d %d' % (x0 + bw / 2, y1 + 86, x0 + bw / 2, 370), color=C_WARN, dash='5 4')
    f.rect(392, 372, 476, 74, fill='#fbf3ef', stroke=C_WARN, sw=1.4, dash='6 4', rx=6)
    f.text(408, 396, '恢复时重新校验参数与授权范围', size=10, fill=C_MAIN)
    f.text(408, 416, '通过则恢复任务，拒绝则取消该动作，', size=9, fill=C_SUB)
    f.text(408, 432, '超时按策略处理——三种结果都回到任务流程', size=9, fill=C_SUB)
    f.path('M%d %d L%d %d L%d %d' % (
        392, 409,
        392, y1 + 88 + 24,
        x0 + 1 * (bw + gap) + bw / 2, y1 + 88 + 24), color=C_WARN, dash='5 4')

    # 失效入口
    f.rect(32, 466, 836, 92, fill=C_SOFT, stroke=C_EDGE, sw=1.2, rx=6)
    f.text(48, 490, '三类失效从哪一站进来', size=11, weight='600')
    fails = [
        ('越权', '身份与权限两站'),
        ('注入', '上下文与工具返回处'),
        ('重复副作用', '执行与确认两站'),
    ]
    for i, (a, b) in enumerate(fails):
        x = 48 + i * 280
        f.text(x, 518, a, size=11, weight='600', fill=C_WARN)
        f.text(x + tw(a, 11) + 10, 518, b, size=10, fill=C_SUB)
    f.text(48, 542, '这三处是全链上真正要卡住的位置，其余各站负责把上下文与状态准备好。', size=9, fill=C_SUB)
    return f


# ---------------------------------------------------------------- 3 六个层次
def fig_six():
    f = Fig(500, '安全治理的六个层次与各自的控制点')
    rows = [
        ('身份与信任层', '用户认证、Agent 身份、工具身份、服务身份', '认证结果', '决定后续判定的起点'),
        ('权限与策略层', '授权决策、策略匹配、最小权限', '身份与任务范围', '动作能不能做，由策略而非模型决定'),
        ('执行安全层', '工具调用校验、沙箱隔离、网络访问控制', '动作授权结论', '执行时重新校验，不信任任务开始时的结论'),
        ('数据保护层', '数据访问控制、脱敏、加密、信息防泄漏', '数据分级', '落到检索、路由与输出三处'),
        ('人工治理层', '高风险操作审批、人工接管、执行干预', '风险等级', '高风险动作由人拍板，不由模型自证'),
        ('运行保障层', '审计、可观测性、质量评估、高可用与资源管理', '执行事件与质量结论', '出问题时能查、能挡、能恢复'),
    ]
    y = 68
    for name, ctrl, dep, note in rows:
        f.rect(32, y, 836, 62, fill=C_BOX, stroke=C_LINE, sw=1.4, rx=6)
        f.text(48, y + 24, name, size=12, weight='600')
        f.text(48, y + 44, ctrl, size=10, fill=C_MAIN)
        f.text(852, y + 24, note, size=9, anchor='end', fill=C_SUB)
        f.text(852, y + 44, '依赖：' + dep, size=9, anchor='end', fill=C_EDGE)
        if y > 68:
            f.line(450, y - 6, 450, y - 1, color=C_LINE, arrow=True)
        y += 70
    return f


# ---------------------------------------------------------------- 4 身份与委托链
def fig_identity():
    f = Fig(650, '身份与委托链：每一跳都要重新判定')
    left = ['角色与组织', '令牌校验', '任务级授权', '委托范围校验']
    right = ['继承', '派生租户', '继承', '重新判定']

    def node(x, y, w, h, title, sub):
        f.rect(x, y, w, h, fill=C_BOX, stroke=C_LINE, sw=1.6, rx=6)
        f.text(x + w / 2, y + 24, title, size=11, anchor='middle', weight='600')
        f.text(x + w / 2, y + 42, sub, size=9, anchor='middle', fill=C_SUB)

    cx, w = 330, 240
    node(cx, 66, w, 56, '用户', 'user_id · 组织与角色')
    f.line(cx + w / 2, 122, cx + w / 2, 150, color=C_LINE)
    node(cx, 150, w, 56, '接入层', '派生租户并校验令牌')
    f.line(cx + w / 2, 206, cx + w / 2, 234, color=C_LINE)
    node(cx, 234, w, 56, '主 Agent', '任务级授权')
    f.line(cx + w / 2, 290, cx + w / 2, 314, color=C_LINE)
    f.path('M%d 314 L225 314' % (cx + w / 2), color=C_LINE, arrow=False)
    f.path('M225 314 L225 336', color=C_LINE)
    f.path('M%d 314 L585 314 L585 336' % (cx + w / 2), color=C_LINE)

    node(110, 340, 230, 58, '子 Agent', '权限是主 Agent 的子集')
    node(470, 340, 230, 58, '工具运行时', '工具身份与副作用声明')
    f.line(225, 398, 225, 440, color=C_LINE)
    node(110, 440, 230, 56, '工具 A', '每次调用重新过策略')
    f.line(585, 398, 585, 440, color=C_LINE)
    node(470, 440, 230, 56, '工具 B', '按声明的副作用范围执行')
    f.line(585, 496, 585, 528, color=C_LINE)
    node(470, 528, 230, 56, '外部业务 API', '业务回执为准')

    ys = [94, 178, 262, 368]
    for i, y in enumerate(ys):
        f.text(20, y, left[i], size=9, fill=C_SUB)
        f.text(880, y, right[i], size=9, anchor='end', fill=C_SUB)
    f.text(20, 44, '每一跳的校验动作', size=10, weight='600')
    f.text(880, 44, '权限是继承还是重新判定', size=10, anchor='end', weight='600')
    f.text(20, 610, '委托是收敛的：子 Agent 的权限只能是主 Agent 的子集，主 Agent 不能通过委派把权限放大。', size=10, fill=C_MAIN)
    return f


# ---------------------------------------------------------------- 5 多租户隔离
def fig_tenant():
    f = Fig(460, '多租户隔离的四层约束')
    rows = [
        ('接入层', '令牌校验与租户派生、请求级配额', '租户标识可被伪造'),
        ('服务层', '租户上下文强制传播、授权范围校验', '租户上下文在中途丢失'),
        ('数据访问层', '强制注入租户条件、行级安全策略、查询结果租户标记', '越权读到别家数据'),
        ('执行环境层', '沙箱工作区隔离、产物路径隔离、网络出口按租户放行', '文件或产物跨租户可见'),
    ]
    f.text(24, 60, '层', size=10, weight='600')
    f.text(190, 60, '该层负责的控制点', size=10, weight='600')
    f.text(700, 60, '这一层失守时的表现', size=10, weight='600')
    y = 76
    for name, ctrl, fail in rows:
        f.rect(170, y, 490, 68, fill=C_BOX, stroke=C_LINE, sw=1.4, rx=6)
        f.text(24, y + 40, name, size=11, weight='600')
        f.text(188, y + 26, ctrl, size=10)
        f.text(188, y + 46, '由平台强制，不由模型自觉', size=9, fill=C_SUB)
        f.rect(674, y, 202, 68, fill='#fbf3ef', stroke=C_WARN, sw=1.2, rx=6)
        f.text(688, y + 40, fail, size=10, fill=C_WARN)
        y += 76
    f.text(24, 424, '四层里任何一层单独成立都不够：接入层挡住伪造的租户标识，服务层漏传上下文，', size=10, fill=C_MAIN)
    f.text(24, 442, '数据访问层就允许空值绕过——于是空值等于全租户可见。', size=10, fill=C_MAIN)
    return f


# ---------------------------------------------------------------- 6 Tool 调用链
def fig_tool():
    f = Fig(650, 'Tool 调用的七步管控链与三条旁路')
    steps = [
        ('工具注册与发现', 'Tool Gateway'),
        ('身份认证', '校验调用方'),
        ('工具权限校验', '授权范围与租户'),
        ('参数校验与风险检查', 'L0–L4 动态定级'),
        ('工具执行', '隔离环境内运行'),
        ('结果标准化', '敏感信息脱敏'),
        ('执行日志与审计', '全程留痕'),
    ]
    y = 76
    for i, (t, m) in enumerate(steps):
        f.rect(40, y, 330, 54, fill=C_BOX, stroke=C_LINE, sw=1.6, rx=6)
        f.text(56, y + 22, t, size=11, weight='600')
        f.text(56 + tw(t, 11) + 12, y + 22, m, size=9, fill=C_SUB)
        if i:
            f.line(205, y - 18, 205, y - 2, color=C_LINE)
        y += 72
    f.text(40, 62, '受控路径', size=10, weight='600')

    f.text(440, 62, '绕过网关的三条旁路', size=11, weight='600', fill=C_WARN)
    bypass = [
        ('模型直连外部 API', '工具没登记、没授权、没审计'),
        ('工具返回内容回灌上下文', '外部文本被当成指令'),
        ('Agent 自行拼装 SQL 直连数据库', '租户条件可以缺失'),
    ]
    y = 78
    for t, c in bypass:
        f.rect(440, y, 436, 74, fill='#fbf3ef', stroke=C_WARN, sw=1.4, rx=6)
        f.text(456, y + 26, t, size=11, weight='600')
        f.text(456, y + 48, c, size=10, fill=C_SUB)
        y += 92
    f.text(440, 372, '治理的重点不只是把 Gateway 建起来，', size=10, fill=C_MAIN)
    f.text(440, 392, '而是堵死这三条绕过判定点的路。', size=10, fill=C_MAIN)

    f.rect(40, 592, 836, 50, fill=C_FILL, stroke=C_LINE, sw=1.2, dash='6 4', rx=6)
    f.text(58, 622, '不可绕过的两条底线：权限判定与副作用登记——两者都在 Gateway 之内，落不下来就等于没做。', size=10, weight='600')
    return f


# ---------------------------------------------------------------- 7 沙箱
def fig_sandbox():
    f = Fig(480, '沙箱服务的分层结构与隔离面')
    f.rect(40, 70, 600, 122, fill=C_BOX, stroke=C_LINE, sw=1.6, rx=6)
    f.text(56, 94, '沙箱服务', size=12, weight='600')
    f.text(56 + tw('沙箱服务', 12) + 12, 94, '独立部署，与 Agent Runtime 分开', size=9, fill=C_SUB)
    f.chips(56, 108, ['沙箱调度器', '运行时管理器', '镜像仓库'], size=10, maxw=568)
    f.chips(56, 136, ['网络策略', '资源控制器', '产物管理器'], size=10, maxw=568)

    f.line(340, 192, 340, 214, color=C_LINE)
    f.rect(40, 214, 600, 106, fill=C_BOX, stroke=C_LINE, sw=1.6, rx=6)
    f.text(56, 238, '隔离运行时', size=12, weight='600')
    f.text(56 + tw('隔离运行时', 12) + 12, 238, '不可信代码只落在这里', size=9, fill=C_SUB)
    f.chips(56, 252, ['CPU 内存', '文件系统', '网络', '进程', '执行超时'], size=10, maxw=568)

    f.line(340, 320, 340, 342, color=C_LINE)
    f.rect(40, 342, 600, 72, fill=C_SOFT, stroke=C_EDGE, sw=1.4, rx=6)
    f.text(56, 366, '宿主机与基础设施', size=12, weight='600')
    f.text(56 + tw('宿主机与基础设施', 12) + 12, 366, '被保护的对象', size=9, fill=C_SUB)
    f.chips(56, 380, ['内核', '存储', '容器运行时', '网络', 'GPU'], size=10, maxw=568)

    f.rect(660, 70, 216, 344, fill=C_FILL, stroke=C_LINE, sw=1.2, dash='6 4', rx=6, bg=True)
    f.text(768, 96, '五个目标', size=11, anchor='middle', weight='600')
    goals = ['不碰宿主机', '不碰未授权文件', '不任意出网', '不耗尽资源', '不跨租户泄漏']
    y = 126
    for g in goals:
        f.text(768, y, g, size=11, anchor='middle')
        f.line(684, y + 12, 852, y + 12, color=C_EDGE, sw=1)
        y += 42
    f.text(768, 356, '容器共享内核，', size=9, anchor='middle', fill=C_SUB)
    f.text(768, 372, '不等于强安全边界', size=9, anchor='middle', fill=C_SUB)
    f.text(24, 452, '选型的判据不是「哪个更安全」，而是「被执行的代码是谁写的、攻击者能拿到什么」。', size=10, fill=C_MAIN)
    return f


# ---------------------------------------------------------------- 8 上下文闸门
def fig_context():
    f = Fig(640, '上下文的五道安全闸门')
    gates = [
        ('知识检索', '取回候选内容', '越权读到不该读的数据'),
        ('文档 ACL 校验', '按主体与租户过滤', '检索命中了别人的文档'),
        ('敏感数据识别', '标记等级与实体', '敏感字段混进上下文'),
        ('上下文过滤与清洗', '去噪、去指令、留来源', '外部文本被当成指令'),
        ('提示词装配', '按预算与隔离组装', '不该给的内容被拼进去'),
        ('模型网关', '按可信等级路由', '数据发给了不受信的模型'),
        ('模型推理', '在受限上下文里生成', '结论里混进了被注入的假设'),
    ]
    y = 74
    for i, (t, m, fail) in enumerate(gates):
        f.rect(120, y, 500, 54, fill=C_BOX, stroke=C_LINE, sw=1.6, rx=6)
        f.text(136, y + 22, t, size=11, weight='600')
        f.text(136 + tw(t, 11) + 12, y + 22, m, size=9, fill=C_SUB)
        f.text(20, y + 22, fail, size=9, fill=C_WARN)
        if i:
            f.line(370, y - 18, 370, y - 2, color=C_LINE)
        y += 72
    f.text(20, 58, '这一站拦下什么', size=10, weight='600')

    f.rect(640, 130, 236, 150, fill=C_FILL, stroke=C_LINE, sw=1.4, rx=6)
    f.text(758, 154, '数据分级', size=11, anchor='middle', weight='600')
    f.text(758, 178, '决定哪类数据', size=9, anchor='middle', fill=C_SUB)
    f.text(758, 196, '能进哪类上下文', size=9, anchor='middle', fill=C_SUB)
    f.text(758, 224, '检索过滤 · 模型路由 · 输出处理', size=9, anchor='middle', fill=C_MAIN)

    f.rect(640, 320, 236, 170, fill=C_FILL, stroke=C_LINE, sw=1.4, rx=6)
    f.text(758, 344, '来源标记', size=11, anchor='middle', weight='600')
    f.text(758, 368, '每条内容带着它', size=9, anchor='middle', fill=C_SUB)
    f.text(758, 386, '从哪来、能不能当指令用', size=9, anchor='middle', fill=C_SUB)
    f.text(758, 414, '用户输入 · 检索文档 · 工具返回', size=9, anchor='middle', fill=C_MAIN)
    f.text(758, 440, '三者在提示注入面前', size=9, anchor='middle', fill=C_SUB)
    f.text(758, 458, '不是一回事', size=9, anchor='middle', fill=C_SUB)

    f.path('M640 205 L620 205', color=C_LINE, dash='4 3')
    f.path('M640 405 L620 405', color=C_LINE, dash='4 3')
    f.text(24, 612, 'Context Lineage 是五道闸门里最关键的一道：没有来源标记，装配环节就分不清哪部分能当事实参考、哪部分必须原样隔离。', size=10, fill=C_MAIN)
    return f


# ---------------------------------------------------------------- 9 HITL
def fig_hitl():
    f = Fig(590, 'HITL 的审批与恢复流程')
    left = [
        ('生成动作', '规划器提出下一步'),
        ('风险评估', '策略引擎定级 R0–R3'),
        ('隔离执行', '工具网关 · 沙箱'),
        ('结果校验', '以业务回执为准'),
        ('任务完成', '交付与归档'),
    ]
    y = 70
    for i, (t, m) in enumerate(left):
        f.rect(56, y, 300, 60, fill=C_BOX, stroke=C_LINE, sw=1.6, rx=6)
        f.text(72, y + 24, t, size=11, weight='600')
        f.text(72, y + 44, m, size=9, fill=C_SUB)
        if i:
            f.line(206, y - 26, 206, y - 2, color=C_LINE)
        y += 80

    # 审批支路面板：画成背景板，走线压在它上面
    f.rect(452, 132, 424, 196, fill='#fbf3ef', stroke=C_WARN, sw=1.4, rx=6, bg=True)
    f.text(470, 158, '审批支路', size=12, weight='600', fill=C_MAIN)
    f.chip(470, 172, 110, 26, '审批请求', size=10, fill=C_BOX, stroke=C_EDGE)
    f.chip(616, 172, 110, 26, '人工复核', size=10, fill=C_BOX, stroke=C_EDGE)
    f.line(580, 185, 612, 185, color=C_WARN)
    outs = [('通过', '恢复任务'), ('拒绝', '取消该动作'), ('超时', '按策略处理')]
    for i, (a, b) in enumerate(outs):
        x = 470 + i * 134
        f.rect(x, 214, 118, 66, fill=C_BOX, stroke=C_EDGE, sw=1.2, rx=6)
        f.text(x + 59, 238, a, size=11, anchor='middle', weight='600')
        f.text(x + 59, 258, b, size=9, anchor='middle', fill=C_SUB)

    # 走线：风险评估 → 审批支路；通过 → 回到隔离执行；拒绝与超时 → 同一出口
    f.path('M356 200 L448 200', color=C_WARN, dash='5 4')
    f.path('M470 240 L360 240', color=C_WARN, dash='5 4')
    f.path('M663 280 L663 300 L552 300 L552 332', color=C_WARN, dash='5 4')
    f.path('M797 280 L797 300 L552 300', color=C_WARN, dash='5 4', arrow=False)

    f.rect(452, 336, 200, 62, fill=C_BOX, stroke=C_LINE, sw=1.4, rx=6)
    f.text(462, 360, '取消动作 / 超时策略', size=10, weight='600')
    f.text(462, 382, '落到同一个出口', size=9, fill=C_SUB)
    f.rect(686, 336, 190, 62, fill=C_BOX, stroke=C_LINE, sw=1.4, rx=6)
    f.text(696, 360, '回到任务流程', size=10, weight='600')
    f.text(696, 382, '任务不因此终止', size=9, fill=C_SUB)
    f.line(652, 367, 682, 367, color=C_LINE)

    f.text(452, 424, '审批通过不代表永久授权，也不能被其他任务复用。', size=9, fill=C_SUB)

    f.rect(452, 448, 424, 76, fill=C_SOFT, stroke=C_EDGE, sw=1.2, rx=6)
    f.text(470, 472, '挂起期间必须做到三件事', size=11, weight='600')
    f.chips(470, 484, ['任务状态持久化', '租约与超时计时', '外部事件可唤醒'], size=9, maxw=390)
    f.text(24, 566, '把审批做成一次同步的 HTTP 请求，长任务上会丢状态：挂起必须是一次真正的状态转移，恢复时要能从检查点接上。', size=10, fill=C_MAIN)
    return f


# ---------------------------------------------------------------- 10 可观测
def fig_observability():
    f = Fig(490, 'Agent 可观测性的四类指标与诊断方向')
    blocks = [
        ('任务指标', '任务完成率、失败率、完成时长、超时率、重试率'),
        ('模型指标', '推理时延、Token 消耗、错误率、上下文长度、单任务成本'),
        ('工具指标', '调用次数、成功率、时延、超时率、重试次数'),
        ('安全指标', '授权拒绝次数、注入检出次数、数据泄漏事件、审批拒绝率、沙箱越界次数'),
    ]
    y = 70
    for name, items in blocks:
        f.rect(40, y, 420, 76, fill=C_BOX, stroke=C_LINE, sw=1.6, rx=6)
        f.text(56, y + 26, name, size=12, weight='600')
        f.text(56, y + 50, items, size=9, fill=C_SUB)
        y += 92
    f.text(40, 58, '四类指标', size=10, weight='600')

    f.text(500, 58, '一次任务失败时该先看哪一块', size=10, weight='600')
    order = [
        ('任务指标', '有没有失败'),
        ('模型指标', '是不是模型的问题'),
        ('工具指标', '是不是执行的问题'),
        ('安全指标', '是不是被挡了'),
    ]
    y = 74
    for a, b in order:
        f.rect(500, y, 376, 60, fill=C_FILL, stroke=C_LINE, sw=1.4, rx=6)
        f.text(516, y + 24, a, size=11, weight='600')
        f.text(516 + tw(a, 11) + 12, y + 24, b, size=10, fill=C_SUB)
        if a != '安全指标':
            f.line(688, y + 60, 688, y + 74, color=C_LINE)
        y += 74

    f.rect(500, 380, 376, 76, fill='#fbf3ef', stroke=C_WARN, sw=1.4, rx=6)
    f.text(516, 404, '光看指标定位不了原因', size=11, weight='600', fill=C_MAIN)
    f.text(516, 426, '四种故障在服务指标上长得一模一样，', size=9, fill=C_SUB)
    f.text(516, 444, '只有回到 trace 里才能分开。', size=9, fill=C_SUB)
    return f


# ---------------------------------------------------------------- 11 质量门禁
def fig_gate():
    f = Fig(545, 'Agent 质量门禁的七段流程与每段的判定')
    steps = [
        ('开发完成', '实现与用例齐备', '阻断'),
        ('离线评估', '准确率、成功率、成本', '阻断'),
        ('安全评估', '越权、注入、数据泄漏', '阻断，不允许豁免'),
        ('回归测试', '历史用例全部通过', '阻断'),
        ('灰度发布', '小流量无异常', '回滚'),
        ('在线监控', '成功率与成本无退化', '回滚'),
        ('发布或回滚', '按发布清单整体切换', '—'),
    ]
    ys = [76, 138, 200, 262, 324, 386, 448]
    # 安全评估一段先画高亮框，避免盖住后画的文字
    f.rect(28, 190, 852, 72, fill='none', stroke=C_WARN, sw=1.6, dash='6 4', rx=6)
    for i, (t, base, act) in enumerate(steps):
        y = ys[i]
        f.rect(40, y, 250, 46, fill=C_BOX, stroke=C_LINE, sw=1.6, rx=6)
        f.text(56, y + 29, t, size=11, weight='600')
        f.text(310, y + 29, base, size=10, fill=C_MAIN)
        f.text(868, y + 29, act, size=10, anchor='end', fill=C_WARN if '阻断' in act or '回滚' in act else C_SUB)
        if i:
            f.line(165, ys[i - 1] + 46, 165, y - 2, color=C_LINE)
    f.text(310, 60, '这一段的判定依据', size=10, weight='600')
    f.text(868, 60, '不通过时的去向', size=10, anchor='end', weight='600')
    f.text(40, 60, '七段流程', size=10, weight='600')
    f.text(28, 528, '离线不达标不许发，在线掉得太快要回滚：两边的分数不能互相换算，样本分布根本不同。', size=10, fill=C_MAIN)
    return f


# ---------------------------------------------------------------- 12 背压
def fig_backpressure():
    f = Fig(600, '背压从下游向上游传导')
    chain = [
        ('用户请求', '准入收紧，低优先级延迟'),
        ('接入网关', '收紧准入，不再放新任务'),
        ('任务队列', '积压达到阈值时告警'),
        ('Agent Worker', '减少任务拉取速度'),
        ('模型网关', '多模型分流与排队'),
        ('模型提供方', '模型侧限流'),
    ]
    y = 74
    for i, (t, m) in enumerate(chain):
        f.rect(240, y, 400, 56, fill=C_BOX, stroke=C_LINE, sw=1.6, rx=6)
        f.text(258, y + 24, t, size=11, weight='600')
        f.text(258 + tw(t, 11) + 12, y + 24, m, size=9, fill=C_SUB)
        if i:
            f.line(440, y - 20, 440, y - 2, color=C_LINE)
        y += 76

    f.text(672, 74, '压力往上游走的顺序', size=10, weight='600')
    labels = ['模型侧限流', 'Worker 减少拉取', '队列积压并告警', '网关收紧准入', '低优先级延迟', '超时取消或补偿']
    y = 74
    for i in range(5):
        f.path('M640 %d L664 %d L664 %d L640 %d' % (y + 56, y + 56, y + 76, y + 76), color=C_WARN, dash='5 4')
        f.text(672, y + 52, labels[i], size=9, fill=C_SUB)
        y += 76
    f.text(672, y + 40, '压力必须能被下游感知，', size=9, fill=C_MAIN)
    f.text(672, y + 58, '否则上游会一直加压。', size=9, fill=C_MAIN)

    f.rect(40, 552, 836, 36, fill=C_FILL, stroke=C_LINE, sw=1.2, dash='6 4', rx=6)
    f.text(58, 575, '两条不能破的边界：准入收紧优先于任务丢弃；租户隔离优先于全局吞吐。', size=10, weight='600')
    return f


# ---------------------------------------------------------------- 13 降级
def fig_degrade():
    f = Fig(540, '降级决策的优先级分层')
    tiers = [
        ('安全层', '不可降级', ['权限校验', '审批校验', '审计落账', '数据权限校验'],
         '服务不可用时拒绝执行，而不是放行'),
        ('功能层', '可降级', ['知识检索', '长期记忆', '代码执行', '辅助工具调用'],
         '用缓存、用近似结果、暂停该能力'),
        ('成本层', '可调整', ['模型档位', '并发上限', '执行预算'],
         '切换低成本模型、收紧准入'),
    ]
    y = 74
    for name, verdict, items, desc in tiers:
        fill = '#fbf3ef' if name == '安全层' else C_BOX
        stroke = C_WARN if name == '安全层' else C_LINE
        f.rect(40, y, 640, 116, fill=fill, stroke=stroke, sw=1.6, rx=6)
        f.text(58, y + 26, name, size=13, weight='600')
        f.text(58 + tw(name, 13) + 14, y + 26, verdict, size=11,
               fill=C_WARN if name == '安全层' else C_SUB)
        f.chips(58, y + 40, items, size=10, maxw=604)
        f.text(58, y + 92, desc, size=9, fill=C_SUB)
        if y > 74:
            f.line(360, y - 24, 360, y - 2, color=C_LINE)
        y += 136

    f.rect(700, 74, 176, 388, fill=C_FILL, stroke=C_LINE, sw=1.2, dash='6 4', rx=6)
    f.text(788, 100, '降级只能往下走', size=11, anchor='middle', weight='600')
    f.text(788, 122, '不能往上', size=11, anchor='middle', weight='600')
    f.text(788, 160, '安全层在最上，', size=9, anchor='middle', fill=C_SUB)
    f.text(788, 178, '它一动就出问题；', size=9, anchor='middle', fill=C_SUB)
    f.text(788, 196, '成本层在最下，', size=9, anchor='middle', fill=C_SUB)
    f.text(788, 214, '它一动只影响快慢。', size=9, anchor='middle', fill=C_SUB)
    f.text(788, 250, '安全、审批、审计、', size=9, anchor='middle', fill=C_MAIN)
    f.text(788, 268, '数据权限这四类服务', size=9, anchor='middle', fill=C_MAIN)
    f.text(788, 286, '不可用时，正确动作', size=9, anchor='middle', fill=C_MAIN)
    f.text(788, 304, '都是拒绝或暂停。', size=9, anchor='middle', fill=C_MAIN)
    f.text(788, 340, '这四条的共同点：', size=9, anchor='middle', fill=C_SUB)
    f.text(788, 358, '宁可不做，不要做错。', size=9, anchor='middle', fill=C_SUB)
    f.text(40, 512, '降级的顺序永远是先牺牲快慢，再牺牲能力，最后才谈放弃任务——安全层一动就出事，所以它排在最上面。', size=10, fill=C_MAIN)
    return f


# ---------------------------------------------------------------- 14 总体架构
def fig_arch():
    f = Fig(740, '安全治理与运行保障的九层总体架构')
    layers = [
        ('身份层', 'Identity Service', '用户、Agent、Tool 身份认证'),
        ('策略层', 'Authorization · Policy Engine', '权限判断、风险评估、策略执行'),
        ('执行安全层', 'Tool Gateway · Sandbox Service', '工具安全、执行隔离'),
        ('数据安全层', 'Data Protection · DLP', '数据访问控制、脱敏、防泄漏'),
        ('人工治理层', 'Approval Service · HITL', '高风险审批、人工干预'),
        ('审计层', 'Audit Service', '执行审计、行为追踪'),
        ('可观测层', 'Logs · Metrics · Tracing', '运行状态与链路监控'),
        ('评估层', 'Evaluation Service', 'Agent 质量评估、运行时检测'),
        ('可靠性层', 'Rate Limiter · Scheduler · Resilience', '限流、背压、资源调度、高可用'),
    ]
    y = 70
    for i, (name, mods, duty) in enumerate(layers):
        f.rect(40, y, 580, 54, fill=C_BOX, stroke=C_LINE, sw=1.4, rx=6)
        f.text(58, y + 24, name, size=11, weight='600')
        f.text(58 + tw(name, 11) + 12, y + 24, mods, size=9, fill=C_SUB)
        f.text(58, y + 42, duty, size=9, fill=C_SUB)
        if i:
            f.line(330, y - 12, 330, y - 2, color=C_LINE)
        y += 60

    f.rect(640, 70, 236, 528, fill=C_FILL, stroke=C_LINE, sw=1.2, dash='6 4', rx=6)
    f.text(758, 96, '三条控制主线', size=12, anchor='middle', weight='600')
    mains = [
        ('安全控制线', ['身份认证', '权限校验', '风险评估', '安全执行', '审计追踪']),
        ('人工治理线', ['风险识别', '审批申请', '任务暂停', '人工决策', '任务恢复']),
        ('运行保障线', ['资源管理', '运行监控', '质量评估', '故障隔离', '恢复与优化']),
    ]
    y = 118
    for name, steps in mains:
        f.text(658, y, name, size=11, weight='600')
        y += 20
        for i, s in enumerate(steps):
            f.text(670, y, s, size=9, fill=C_SUB)
            if i < len(steps) - 1:
                f.text(662, y + 14, '↓', size=8, fill=C_EDGE)
                y += 14
            y += 16
        y += 14

    f.rect(40, 616, 836, 60, fill=C_SOFT, stroke=C_EDGE, sw=1.2, rx=6)
    f.text(58, 640, '贯穿全部九层的横向约束', size=11, weight='600')
    f.chips(58, 652, ['身份与租户边界', '动作授权', '状态所有权', '结果验收'], size=10, maxw=800)
    f.text(40, 706, '九层是「平台模块」的切法，六层是「治理职责」的切法：运行保障这一层在工程上由四个模块承载。', size=10, fill=C_MAIN)
    return f


# ---------------------------------------------------------------- 16 权限三层
def fig_permission():
    f = Fig(430, '权限模型的三层收紧：RBAC、ABAC 与 Capability')
    layers = [
        ('RBAC · 基于角色授权', '客服 Agent 这个角色默认能用哪些工具',
         '只有 RBAC：粒度过粗，出了事只能靠人盯', '#f1f2fb', C_LINE),
        ('ABAC · 基于属性与策略', '当前租户、目标资源、当前风险等级',
         '只有 ABAC：每次都要现算属性，策略复杂到难维护', '#eef2fb', C_LINE),
        ('Capability · 一次性授权', '这一次调用、这一笔订单、这一段时间内有效',
         '只有 Capability：每次授权都要人批，系统转不动', '#e6ebfa', C_LINE),
    ]
    y = 56
    for name, what, alone, fill, stroke in layers:
        f.rect(36, y, 828, 74, fill=fill, stroke=stroke, sw=1.4, rx=6)
        f.text(56, y + 26, name, size=12, anchor='start', weight='600')
        f.text(300, y + 26, '回答：' + what, size=10.5, anchor='start', fill=C_MAIN)
        f.text(56, y + 50, alone, size=10, anchor='start', fill=C_WARN)
        if y > 56:
            f.line(450, y - 14, 450, y - 2, color=C_LINE)
        y += 84
    f.rect(36, 312, 828, 76, fill=C_SOFT, stroke=C_EDGE, sw=1.2, rx=6)
    f.text(56, 336, '三层是层层收紧的关系，不是替代关系', size=11, anchor='start', weight='600')
    f.note(56, 358, [
        'RBAC 给出粗粒度的默认范围，ABAC 在这个范围上按属性收窄，Capability 最后做一次性授权。',
        '判定顺序不能倒过来：先问角色允不允许，再问当前条件下允不允许，最后问这一次要不要单独批。',
    ], size=10)
    f.text(36, 412, '委托链上的权限也是收敛的：子 Agent 的权限只能是上游权限的子集，委派不能放大权限。', size=10, fill=C_SUB)
    return f


# ---------------------------------------------------------------- 17 风险分级
def fig_risk():
    f = Fig(470, 'Tool 风险分级：基线等级与本次调用的实测等级取高')
    levels = [
        ('L0', '纯计算、格式转换', '基础参数校验'),
        ('L1', '只读查询', '数据权限校验'),
        ('L2', '外部服务调用', '服务身份认证与限额'),
        ('L3', '修改业务数据', '操作授权、幂等控制'),
        ('L4', '资金、权限、关键数据变更', '强审批、二次验证、审计'),
    ]
    x = 36
    for lv, kind, ctrl in levels:
        fill = '#f1f2fb' if lv in ('L0', 'L1', 'L2') else '#fff6f2'
        stroke = C_LINE if lv in ('L0', 'L1', 'L2') else C_WARN
        f.rect(x, 56, 156, 104, fill=fill, stroke=stroke, sw=1.4, rx=6)
        f.text(x + 78, 82, lv, size=13, anchor='middle', weight='600')
        f.text(x + 78, 104, kind, size=9.5, anchor='middle', fill=C_SUB)
        f.text(x + 78, 128, ctrl, size=9.5, anchor='middle', fill=C_MAIN)
        f.text(x + 78, 148, '静态基线', size=9, anchor='middle', fill=C_SUB)
        x += 170
    f.rect(36, 180, 190, 120, fill=C_BOX, stroke=C_LINE, sw=1.4, rx=6)
    f.text(131, 206, '同一个数据库 Tool', size=11, anchor='middle', weight='600')
    f.text(131, 228, '注册时按工具类型定基线：', size=9.5, anchor='middle', fill=C_SUB)
    f.text(131, 250, '基线等级 L1（只读查询）', size=10.5, anchor='middle', fill=C_MAIN)
    f.text(131, 274, '只登记工具类型是不够的', size=10, anchor='middle', fill=C_WARN)
    calls = [
        ('查公开产品信息', 'L1', '按 L1 放行：数据权限校验'),
        ('查客户隐私字段', 'L3', '取高按 L3：授权、幂等、审计'),
        ('批量删除生产数据', 'L4', '取高按 L4：强审批、二次验证'),
    ]
    y = 190
    for param, real, final in calls:
        f.rect(252, y, 288, 34, fill=C_SOFT, stroke=C_EDGE, sw=1.2, rx=4)
        f.text(264, y + 22, '参数：' + param, size=10, anchor='start', fill=C_MAIN)
        f.rect(552, y, 122, 34, fill=C_BOX, stroke=C_LINE, sw=1.2, rx=4)
        f.text(613, y + 22, '实测 ' + real, size=10, anchor='middle', fill=C_MAIN)
        f.rect(686, y, 190, 34, fill=C_BOX, stroke=C_LINE, sw=1.2, rx=4)
        f.text(698, y + 22, final, size=9.5, anchor='start', fill=C_MAIN)
        y += 42
    f.line(226, 240, 248, 240, color=C_LINE)
    f.rect(36, 330, 840, 74, fill=C_SOFT, stroke=C_EDGE, sw=1.2, rx=6)
    f.text(56, 354, '最终等级 = max（声明的基线等级，本次调用的实测等级）', size=11.5, anchor='start', weight='600')
    f.note(56, 376, [
        '只按工具类型分级，会把这个 Tool 登记成 L1 只读查询，然后某次调用带了一个 DELETE，系统按只读放行。',
        '实测等级由参数、目标资源、执行环境与业务影响共同决定，不能在注册时写死一个等级就完事。',
    ], size=10)
    f.text(36, 434, '风险等级与审批等级是两套口径：前者决定调用要过哪些控制，后者决定要不要人点头。', size=10, fill=C_SUB)
    return f


def main():
    save(fig_layers(), 'agent-os-assurance-layers.svg')
    save(fig_chain(), 'agent-os-assurance-control-chain.svg')
    save(fig_six(), 'agent-os-assurance-six-layers.svg')
    save(fig_identity(), 'agent-os-assurance-identity-chain.svg')
    save(fig_tenant(), 'agent-os-assurance-tenant-layers.svg')
    save(fig_tool(), 'agent-os-assurance-tool-chain.svg')
    save(fig_sandbox(), 'agent-os-assurance-sandbox-layers.svg')
    save(fig_context(), 'agent-os-assurance-context-gates.svg')
    save(fig_hitl(), 'agent-os-assurance-hitl-flow.svg')
    save(fig_observability(), 'agent-os-assurance-observability.svg')
    save(fig_gate(), 'agent-os-assurance-release-gate.svg')
    save(fig_backpressure(), 'agent-os-assurance-backpressure.svg')
    save(fig_degrade(), 'agent-os-assurance-degrade.svg')
    save(fig_arch(), 'agent-os-assurance-architecture.svg')
    save(fig_permission(), 'agent-os-assurance-permission-layers.svg')
    save(fig_risk(), 'agent-os-assurance-risk-grading.svg')


if __name__ == '__main__':
    main()
