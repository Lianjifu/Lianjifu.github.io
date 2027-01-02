#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成《Agent OS 任务执行与生命周期管理》一篇的十二张插图。

用法：python3 scripts/system-design/make-lifecycle-figs.py

排版口径与站内其它 agent-os 插图一致：900 宽、靛蓝主色、标题在顶。
框宽按实测文字宽度算，保证文字不出框；生成后用
node scripts/system-design/check-svg.cjs images/system-design/agent-os-lifecycle-*.svg 体检。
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

    def path(self, d, color=C_SUB, sw=1, dash=None, arrow=True):
        da = ' stroke-dasharray="%s"' % dash if dash else ''
        m = ' marker-end="url(#ar)"' if arrow else ''
        self.parts.append(f'<path d="{d}" fill="none" stroke="{color}" stroke-width="{sw}"{da}{m}/>')

    def chip(self, x, y, w, h, label, size=10):
        self.rect(x, y, w, h, fill=C_BOX, stroke=C_LINE, sw=1.2, rx=4)
        self.text(x + w / 2, y + h - 12, label, size=size)

    def box(self, x, y, w, h, title, sub=None, fail=None, tsize=11):
        self.rect(x, y, w, h, fill=C_BOX, stroke=C_LINE, sw=1.6, rx=6)
        self.text(x + w / 2, y + 22, title, size=tsize, weight='600')
        if sub:
            self.text(x + w / 2, y + 40, sub, size=10, fill=C_SUB)
        if fail:
            self.text(x + w / 2, y + 56, fail, size=10, fill=C_WARN)

    def band(self, x, y, w, h, label, items, item_size=10, gap=None):
        self.rect(x, y, w, h, fill=C_FILL, stroke=C_LINE, sw=1.2, dash='6 4', rx=6)
        self.text(x + 14, y + 22, label, size=11, anchor='start', weight='600')
        n = len(items)
        span = w - 40
        step = span / n
        for i, it in enumerate(items):
            self.text(x + 20 + step * (i + 0.5), y + h - 16, it, size=item_size, fill=C_SUB)

    def note(self, x, y, lines, size=11, color=C_SUB):
        for i, ln in enumerate(lines):
            self.text(x, y + i * 18, ln, size=size, anchor='start', fill=color)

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
        return head + title + ''.join(self.parts) + '</svg>'


def fit(fig, name):
    """文本宽度的自检：打印超出所在方框的文本。"""
    warn = []
    for x, y, s, size, anchor in fig.texts:
        w = tw(s, size)
        x0 = x - w / 2 if anchor == 'middle' else x
        x1 = x + w / 2 if anchor == 'middle' else x + w
        if x0 < 2 or x1 > 898:
            warn.append('%s：文本超宽「%s」(%.0f–%.0f)' % (name, s, x0, x1))
    return warn


def save(fig, name):
    svg = fig.render()
    open(os.path.join(OUT, name), 'w', encoding='utf-8').write(svg)
    print('写入', name)


# ---------------------------------------------------------------- 1 分层结构
def fig_layers():
    f = Fig(600, 'Agent OS 任务执行与生命周期管理的分层结构')
    f.rect(20, 60, 95, 486, fill=C_SOFT, stroke=C_EDGE, sw=1.2, rx=6)
    f.text(67, 84, 'Agent OS 之外', size=10, fill=C_SUB, weight='600')
    for i, it in enumerate(['模型服务', '业务数据', '外部系统']):
        f.text(67, 118 + i * 30, it, size=11, fill=C_SUB)
    f.rect(770, 60, 110, 486, fill=C_SOFT, stroke=C_EDGE, sw=1.2, rx=6)
    f.text(825, 84, '横切能力', size=10, fill=C_SUB, weight='600')
    for i, it in enumerate(['状态所有权', '动作授权', '幂等与审计']):
        f.text(825, 118 + i * 30, it, size=11, fill=C_SUB)
    bands = [
        ('接入层', ['用户请求', '业务系统调用', '事件触发', '定时任务']),
        ('任务管理层', ['意图理解', '任务定义', '任务规划', '任务分解']),
        ('编排执行层', ['Workflow 引擎', '调度器', 'Agent 运行时', '工具运行时']),
        ('运行保障层', ['状态存储', '检查点', '异常恢复', '人机协同']),
        ('结果交付层', ['结果验证', '产物服务', '归档与通知', '']),
    ]
    y = 60
    for i, (name, chips) in enumerate(bands):
        h = 86
        f.rect(130, y, 620, h, fill=C_BOX, stroke=C_LINE, sw=1.4, rx=8)
        f.text(142, y + 26, name, size=12, anchor='start', weight='600')
        cs = [c for c in chips if c]
        n = len(cs)
        if n:
            cw_ = 130
            gap = 10
            total = n * cw_ + (n - 1) * gap
            start = 130 + (620 - total) / 2 + 8
            for j, c in enumerate(cs):
                f.chip(start + j * (cw_ + gap), y + 38, cw_, 36, c)
        if i < len(bands) - 1:
            f.line(440, y + h + 2, 440, y + h + 12, color=C_SUB, sw=1, arrow=True)
        y += h + 14
    f.note(130, 566, ['五层之下是模型服务与业务数据，Agent OS 不替它们管业务语义；'],
           size=10)
    return f


# ---------------------------------------------------------------- 2 主链流程
def fig_chain():
    f = Fig(470, 'Agent OS 任务执行的主链流程')
    f.band(36, 44, 836, 58, '异常处理（侧链）',
           ['模型异常→重试或换模型', '工具异常→重试或降级', '数据异常→校验与补充',
            '业务异常→终止或人工', '权限异常→拒绝执行'], item_size=10)
    rowA = [
        ('1', '用户目标', '接入网关', '失效：目标跑偏'),
        ('2', '意图理解', '意图解析', '失效：意图误读'),
        ('3', '任务定义', '任务服务', '失效：约束丢失'),
        ('4', '执行计划', '规划器', '失效：计划失真'),
        ('5', '任务分解', '分解器', '失效：拆得过碎'),
        ('6', 'Workflow 编排', '流程引擎', '失效：顺序错乱'),
    ]
    rowB = [
        ('7', '工具执行', '工具运行时', '失效：重复副作用'),
        ('8', '状态持久化', '状态存储', '失效：状态丢失'),
        ('9', '结果验证', '结果验证器', '失效：结论不可信'),
        ('10', '任务交付', '产物服务', '失效：交付丢失'),
        ('11', '归档', '归档与通知', '失效：状态未归档'),
    ]
    bw, gap = 116, 28
    x0 = 36

    def draw_row(items, y, label_y):
        for i, (num, title, mod, fail) in enumerate(items):
            x = x0 + i * (bw + gap)
            f.text(x + bw / 2, label_y, num, size=11, fill=C_SUB)
            f.box(x, y, bw, 64, title, mod, fail)
            if i < len(items) - 1:
                f.line(x + bw + 3, y + 32, x + bw + gap - 3, y + 32, color=C_SUB)

    draw_row(rowA, 124, 116)
    last_x = x0 + 5 * (bw + gap)
    f.path('M%d 188 L%d 206 L%d 206 L%d 228' % (last_x + bw / 2, last_x + bw / 2,
                                               x0 + bw / 2, x0 + bw / 2), color=C_SUB, sw=1, dash='4 4')
    f.text((last_x + bw / 2 + x0 + bw / 2) / 2, 200, '继续执行', size=10, fill=C_SUB)
    draw_row(rowB, 228, 220)
    f.band(36, 314, 836, 58, '人机协同（侧链）',
           ['信息不足→补充确认', '高风险操作→人工审批', '方向变化→人工接管', '接管完成→回到主链'],
           item_size=10)
    f.rect(36, 392, 836, 52, fill=C_FILL, stroke=C_LINE, sw=1.2, dash='6 4', rx=6)
    f.text(50, 414, '贯穿全链的三条底线', size=11, anchor='start', weight='600')
    for i, it in enumerate(['状态可持久化', '动作可授权', '结果可验证']):
        f.text(280 + i * 190, 414, it, size=11, fill=C_SUB)
    return f


# ---------------------------------------------------------------- 3 六条原则
def fig_principles():
    f = Fig(340, '任务生命周期管理的六条原则与承担它们的机制')
    items = [
        ('状态明确', '状态机与状态存储', '任何时刻都有唯一状态'),
        ('状态可追踪', '事件记录与审计', '谁在何时让它变成这样'),
        ('执行可恢复', '检查点与恢复链路', '从最近检查点接着跑'),
        ('执行可终止', '取消传播与超时', '终止要向下传到位'),
        ('结果可验证', '结果验证器', '跑完不等于可用'),
        ('过程可审计', '执行日志与事件日志', '能还原花的每一段时间'),
    ]
    x0, y = 36, 56
    for i, (name, mech, note) in enumerate(items):
        x = x0 + i * 140
        f.rect(x, y, 124, 104, fill=C_BOX, stroke=C_LINE, sw=1.4, rx=6)
        f.text(x + 62, y + 24, name, size=11, weight='600')
        f.text(x + 62, y + 48, mech, size=10, fill=C_SUB)
        f.text(x + 62, y + 78, note, size=9, fill=C_WARN)
        if i < len(items) - 1:
            f.line(x + 127, y + 52, x + 137, y + 52, color=C_SUB)
    f.rect(36, 186, 836, 96, fill=C_FILL, stroke=C_LINE, sw=1.2, dash='6 4', rx=6)
    f.text(50, 210, '最容易被牺牲的两条：执行可恢复与过程可审计', size=12, anchor='start', weight='600')
    f.note(50, 234, [
        '它们在顺利时不产生任何可见价值，于是总被排到后面；',
        '可一旦不做，故障恢复只能靠人工重跑——对有外部副作用的任务，重跑就是重复下单、重复扣款。',
    ], size=10)
    f.note(36, 310, ['六条原则各自对应一组可验收的行为，而不是一句口号。'], size=10)
    return f


# ---------------------------------------------------------------- 4 规划与执行分离
def fig_planning():
    f = Fig(430, '规划与执行的分离，以及计划版本的演进')
    roles = [
        ('规划器 Planner', '生成、调整、优化计划', '不直接调用工具'),
        ('Workflow 引擎', '推进顺序、依赖与状态', '不判断业务目标'),
        ('执行器 Executor', '按计划执行单步', '不修改计划'),
        ('验证器 Evaluator', '核对结果是否达标', '不介入执行过程'),
    ]
    x = 36
    for i, (name, duty, notd) in enumerate(roles):
        f.rect(x, 60, 190, 92, fill=C_BOX, stroke=C_LINE, sw=1.4, rx=6)
        f.text(x + 95, 84, name, size=11, weight='600')
        f.text(x + 95, 104, duty, size=10, fill=C_SUB)
        f.text(x + 95, 126, notd, size=10, fill=C_WARN)
        if i < len(roles) - 1:
            f.line(x + 193, 106, x + 216, 106, color=C_LINE)
        x += 216
    f.text(450, 186, '计划版本的三次演进', size=12, weight='600')
    vers = [
        ('版本 1', '初始计划：七步执行计划', C_BOX),
        ('版本 2', '局部调整：数据缺失，替换取数步骤', C_FILL),
        ('版本 3', '整版作废：用户改了目标，另建任务', C_SOFT),
    ]
    x = 36
    for i, (v, desc, fill) in enumerate(vers):
        f.rect(x, 206, 264, 78, fill=fill, stroke=C_LINE, sw=1.4, rx=6)
        f.text(x + 132, 232, v, size=11, weight='600')
        f.text(x + 132, 256, desc, size=10, fill=C_SUB)
        if i < len(vers) - 1:
            f.line(x + 267, 245, x + 295, 245, color=C_LINE)
        x += 296
    f.rect(36, 300, 836, 92, fill=C_FILL, stroke=C_LINE, sw=1.2, dash='6 4', rx=6)
    f.text(50, 324, '两条路径的区别', size=11, anchor='start', weight='600')
    f.note(50, 346, [
        '局部调整沿用同一个任务标识，影响范围限于被替换的步骤，已完成步骤的产物仍然有效；',
        '整版作废指向一个新的任务标识：目标变了就是新任务，不是计划调整——',
        '这决定了审计与计费能不能对上，也决定了旧结果该不该被带进新一轮执行。',
    ], size=10)
    return f


# ---------------------------------------------------------------- 5 依赖图
def fig_dag():
    f = Fig(470, '任务依赖图与对应的调度批次')
    nodes = {
        '获取销售数据': (440, 70),
        '区域分析': (250, 150),
        '产品分析': (440, 150),
        '渠道分析': (630, 150),
        '综合分析与原因识别': (440, 232),
        '生成最终报告': (440, 314),
    }
    edges = [
        ('获取销售数据', '区域分析'),
        ('获取销售数据', '产品分析'),
        ('获取销售数据', '渠道分析'),
        ('区域分析', '综合分析与原因识别'),
        ('产品分析', '综合分析与原因识别'),
        ('渠道分析', '综合分析与原因识别'),
        ('综合分析与原因识别', '生成最终报告'),
    ]
    for a, b in edges:
        ax, ay = nodes[a]
        bx, by = nodes[b]
        f.line(ax, ay + 20, bx, by - 20, color=C_LINE, sw=1.2)
    for name, (nx, ny) in nodes.items():
        w = 150 if len(name) <= 5 else 210
        f.rect(nx - w / 2, ny - 20, w, 40, fill=C_BOX, stroke=C_LINE, sw=1.4, rx=6)
        f.text(nx, ny + 5, name, size=11)
    batches = [
        ('第一批', '获取销售数据'),
        ('第二批', '区域分析 · 产品分析 · 渠道分析（并行）'),
        ('第三批', '综合分析与原因识别'),
        ('第四批', '生成最终报告'),
    ]
    f.rect(36, 360, 836, 60, fill=C_FILL, stroke=C_LINE, sw=1.2, dash='6 4', rx=6)
    f.text(50, 382, '就绪批次', size=11, anchor='start', weight='600')
    for i, (b, d) in enumerate(batches):
        f.text(160 + i * 190, 382, b + '：' + d, size=10, fill=C_SUB)
    f.note(36, 448, ['同一批内的节点之间没有依赖边；数据依赖要求后继节点消费前驱的输出产物，'], size=10)
    return f


# ---------------------------------------------------------------- 6 混合执行
def fig_hybrid():
    f = Fig(360, '混合执行架构：固定流程节点与 Agent 执行节点')
    seq = [
        ('身份核验', '固定'),
        ('订单查询', '固定'),
        ('退款原因分析', 'agent'),
        ('退款规则校验', '固定'),
        ('金额与风险判定', '固定'),
        ('调用退款工具', '固定'),
        ('结果验证与通知', '固定'),
    ]
    x0, bw, gap = 36, 110, 9
    for i, (name, kind) in enumerate(seq):
        x = x0 + i * (bw + gap)
        if kind == '固定':
            f.rect(x, 76, bw, 70, fill=C_BOX, stroke=C_LINE, sw=1.4, rx=6)
        else:
            f.rect(x, 76, bw, 70, fill='#fff6f2', stroke=C_WARN, sw=1.6, rx=6)
        f.text(x + bw / 2, 100, name, size=10, weight='600')
        f.text(x + bw / 2, 122, '固定流程节点' if kind == '固定' else 'Agent 执行节点', size=9,
               fill=C_SUB if kind == '固定' else C_WARN)
        if i < len(seq) - 1:
            f.line(x + bw + 2, 111, x + bw + gap - 2, 111, color=C_SUB)
    f.text(450, 60, '流程由引擎推进，决策交给模型', size=11, fill=C_SUB)
    f.rect(36, 176, 836, 100, fill=C_FILL, stroke=C_LINE, sw=1.2, dash='6 4', rx=6)
    f.text(50, 200, 'Agent 节点之外的三条硬约束', size=11, anchor='start', weight='600')
    f.note(50, 222, [
        'Agent 不得绕过审批节点直接执行退款——审批是控制点，不是建议；',
        'Agent 不得直接访问未授权的数据，数据范围由策略层判定；',
        'Agent 不得跳过规则校验，规则由规则引擎判定，不由模型复述。',
    ], size=10)
    f.note(36, 308, ['混合同样的做法一旦放松，就等于把审批控制交给了最不可靠的一环。'], size=10)
    return f


# ---------------------------------------------------------------- 7 工具调用链路
def fig_toolchain():
    f = Fig(360, '工具调用的执行链路')
    stages = [
        ('Agent 决策', '判断要不要调、调哪个'),
        ('工具注册表', '能力发现与参数契约'),
        ('策略引擎', '权限、参数与风险校验'),
        ('工具运行时', '真正发起调用'),
        ('外部系统', '数据库、接口、业务系统'),
    ]
    x0, bw, gap = 36, 156, 20
    for i, (name, duty) in enumerate(stages):
        x = x0 + i * (bw + gap)
        f.rect(x, 76, bw, 74, fill=C_BOX, stroke=C_LINE, sw=1.4, rx=6)
        f.text(x + bw / 2, 102, name, size=11, weight='600')
        f.text(x + bw / 2, 124, duty, size=10, fill=C_SUB)
        if i < len(stages) - 1:
            f.line(x + bw + 3, 113, x + bw + gap - 3, 113, color=C_LINE)
    f.rect(36, 176, 836, 60, fill=C_FILL, stroke=C_LINE, sw=1.2, dash='6 4', rx=6)
    f.text(50, 200, '返回路径', size=11, anchor='start', weight='600')
    f.text(160, 196, '外部系统 → 工具运行时 → 结果处理器（解析、验证、记录）', size=10, fill=C_SUB, anchor='start')
    f.text(160, 214, '结果处理器 → 任务上下文 → 下一步动作', size=10, fill=C_SUB, anchor='start')
    f.rect(36, 252, 836, 76, fill=C_SOFT, stroke=C_EDGE, sw=1.2, rx=6)
    f.text(50, 276, '两条必须留在平台侧的红线', size=11, anchor='start', weight='600')
    f.note(50, 298, [
        '参数与权限校验不能放进 Agent 里——模型不知道哪些数据该看、哪些操作不可逆；',
        '外部副作用必须留痕：调用主体、参数、结果与时间缺一不可。',
    ], size=10)
    return f


# ---------------------------------------------------------------- 8 长任务执行架构
def fig_runtime():
    f = Fig(420, '长任务执行架构：持久化 Workflow 加异步 Worker 加检查点')
    f.rect(150, 56, 260, 70, fill=C_BOX, stroke=C_LINE, sw=1.4, rx=6)
    f.text(280, 82, '任务服务', size=11, weight='600')
    f.text(280, 104, '任务创建、状态与生命周期', size=10, fill=C_SUB)
    f.rect(490, 56, 260, 70, fill=C_BOX, stroke=C_LINE, sw=1.4, rx=6)
    f.text(620, 82, 'Workflow 引擎', size=11, weight='600')
    f.text(620, 104, '持久化编排、调度与恢复', size=10, fill=C_SUB)
    f.rect(60, 176, 180, 70, fill=C_BOX, stroke=C_LINE, sw=1.4, rx=6)
    f.text(150, 202, '任务队列', size=11, weight='600')
    f.text(150, 224, '分发与缓冲', size=10, fill=C_SUB)
    f.rect(300, 176, 180, 70, fill=C_BOX, stroke=C_LINE, sw=1.4, rx=6)
    f.text(390, 202, 'Agent Worker', size=11, weight='600')
    f.text(390, 224, '推理、分析与规划', size=10, fill=C_SUB)
    f.rect(540, 176, 180, 70, fill=C_BOX, stroke=C_LINE, sw=1.4, rx=6)
    f.text(630, 202, '工具 Worker', size=11, weight='600')
    f.text(630, 224, '工具与外部任务执行', size=10, fill=C_SUB)
    f.rect(300, 296, 420, 70, fill=C_FILL, stroke=C_LINE, sw=1.4, rx=6)
    f.text(510, 322, '检查点与状态存储', size=11, weight='600')
    f.text(510, 344, '状态持久化、检查点与恢复信息', size=10, fill=C_SUB)
    f.rect(60, 296, 180, 70, fill=C_SOFT, stroke=C_EDGE, sw=1.2, rx=6)
    f.text(150, 322, '产物存储', size=11, weight='600')
    f.text(150, 344, '文件、数据集与结果', size=10, fill=C_SUB)
    f.line(280, 126, 150, 174, color=C_LINE)
    f.line(150, 248, 300, 248, color=C_LINE)
    f.line(480, 211, 538, 211, color=C_LINE)
    f.line(390, 248, 390, 294, color=C_LINE)
    f.line(630, 248, 620, 294, color=C_LINE)
    f.path('M750 91 L750 150 L510 150 L510 294', color=C_SUB, sw=1, dash='4 4')
    f.text(700, 142, '恢复后继续调度', size=10, fill=C_SUB)
    f.line(150, 294, 150, 248, color=C_SUB, dash='3 3')
    f.note(740, 200, [
        '等待外部事件',
        '或人工审批时，',
        'Worker 释放资源，',
        '只留 Workflow 状态。',
    ], size=10)
    return f


# ---------------------------------------------------------------- 9 异常闭环
def fig_exception():
    f = Fig(400, '异常处理的闭环')
    f.rect(36, 60, 160, 60, fill=C_BOX, stroke=C_LINE, sw=1.4, rx=6)
    f.text(116, 86, '检测到异常', size=11, weight='600')
    f.text(116, 106, '超时、失败、崩溃', size=10, fill=C_SUB)
    f.rect(260, 60, 180, 60, fill=C_BOX, stroke=C_LINE, sw=1.4, rx=6)
    f.text(350, 86, '分类与影响评估', size=11, weight='600')
    f.text(350, 106, '异常类型决定处理方式', size=10, fill=C_SUB)
    f.line(198, 90, 256, 90, color=C_LINE)
    f.rect(500, 40, 190, 60, fill='#f2f8f4', stroke='#5f8a6f', sw=1.4, rx=6)
    f.text(595, 66, '自动恢复', size=11, weight='600')
    f.text(595, 86, '重试 · 降级 · 补偿', size=10, fill=C_SUB)
    f.rect(500, 120, 190, 60, fill='#fff6f2', stroke=C_WARN, sw=1.4, rx=6)
    f.text(595, 146, '人工介入', size=11, weight='600')
    f.text(595, 166, '审批 · 确认 · 接管', size=10, fill=C_SUB)
    f.rect(500, 200, 190, 60, fill=C_SOFT, stroke=C_EDGE, sw=1.4, rx=6)
    f.text(595, 226, '终止执行', size=11, weight='600')
    f.text(595, 246, '无法安全继续', size=10, fill=C_SUB)
    f.line(442, 78, 496, 70, color=C_LINE)
    f.line(442, 90, 496, 148, color=C_LINE)
    f.line(442, 96, 496, 228, color=C_LINE)
    f.rect(300, 190, 180, 60, fill=C_BOX, stroke=C_LINE, sw=1.4, rx=6)
    f.text(390, 216, '恢复执行或终止', size=11, weight='600')
    f.text(390, 236, '回到执行节点', size=10, fill=C_SUB)
    f.rect(36, 190, 200, 60, fill=C_BOX, stroke=C_LINE, sw=1.4, rx=6)
    f.text(136, 216, '记录异常与恢复结果', size=11, weight='600')
    f.text(136, 236, '写进事件日志', size=10, fill=C_SUB)
    f.line(498, 70, 596, 190, color=C_LINE)
    f.path('M595 128 L595 186', color=C_LINE, dash='4 4')
    f.path('M595 178 L595 186 L390 186 L390 188', color=C_LINE, dash='4 4')
    f.line(298, 220, 238, 220, color=C_LINE)
    f.rect(36, 280, 836, 92, fill=C_FILL, stroke=C_LINE, sw=1.2, dash='6 4', rx=6)
    f.text(50, 304, '三道硬约束', size=11, anchor='start', weight='600')
    f.note(50, 326, [
        '重试受最大次数与退避上限约束，参数错误、权限拒绝与明确的业务失败不重试；',
        '补偿动作要单独定义语义，不能假设它等价于回滚——发出去的邮件撤不回来；',
        '已产生外部副作用的操作在恢复前必须先回查确认，不能凭状态直接重跑。',
    ], size=10)
    return f


# ---------------------------------------------------------------- 10 人工审批
def fig_approval():
    f = Fig(440, '人工审批的请求字段与状态流转')
    groups = [
        ('身份与定位', ['任务标识', '审批节点', '审批人与角色']),
        ('待决内容', ['待审批操作', '操作参数', '业务影响', '风险等级']),
        ('时限与结果', ['审批截止时间', '审批状态']),
    ]
    x = 36
    for name, fields in groups:
        w = 264
        f.rect(x, 56, w, 150, fill=C_BOX, stroke=C_LINE, sw=1.4, rx=6)
        f.text(x + w / 2, 80, name, size=11, weight='600')
        for i, fld in enumerate(fields):
            f.text(x + w / 2, 108 + i * 24, fld, size=10, fill=C_SUB)
        x += 286
    f.text(450, 236, '审批状态流转', size=12, weight='600')
    f.rect(36, 254, 150, 56, fill=C_BOX, stroke=C_LINE, sw=1.4, rx=6)
    f.text(111, 278, '待审批', size=11, weight='600')
    f.text(111, 298, '任务挂起等待', size=10, fill=C_SUB)
    outs = [
        ('通过', '回到执行节点', C_BOX, C_LINE),
        ('拒绝', '终止或重新规划', C_SOFT, C_EDGE),
        ('要求修改', '回到执行节点', C_BOX, C_LINE),
        ('超时', '终止或重新规划', C_SOFT, C_EDGE),
    ]
    y = 330
    for i, (name, act, fill, stroke) in enumerate(outs):
        x = 240 + i * 165
        f.rect(x, y, 140, 52, fill=fill, stroke=stroke, sw=1.4, rx=6)
        f.text(x + 70, y + 22, name, size=11, weight='600')
        f.text(x + 70, y + 42, act, size=9, fill=C_SUB)
        f.line(190, 282, x - 4, y + 26, color=C_LINE)
    f.note(36, 400, ['审批凭证必须与具体操作参数绑定：参数一改，审批即失效。'], size=10)
    return f


# ---------------------------------------------------------------- 11 执行权管理
def fig_control():
    f = Fig(360, '执行权在 Agent 与人之间的交接')
    states = [
        ('Agent Autonomous', 'Agent 独占执行权', 'Worker 持有租约', '禁止人工并发改写同一业务步骤'),
        ('Human Takeover', '人独占执行权', 'Agent Worker 释放租约', '禁止 Agent 推进被接管的步骤'),
        ('Agent Resumed', '交回 Agent', '人工结论写入上下文', '禁止沿用接管前的中间结果'),
    ]
    x = 36
    for i, (name, who, res, ban) in enumerate(states):
        f.rect(x, 60, 264, 150, fill=C_BOX, stroke=C_LINE, sw=1.4, rx=6)
        f.text(x + 132, 86, name, size=11, weight='600')
        f.text(x + 132, 112, who, size=10, fill=C_SUB)
        f.text(x + 132, 136, res, size=10, fill=C_SUB)
        f.rect(x + 12, 152, 240, 44, fill=C_FILL, stroke=C_LINE, sw=1.2, dash='4 3', rx=4)
        f.text(x + 132, 180, ban, size=9, fill=C_WARN)
        if i < len(states) - 1:
            f.line(x + 267, 135, x + 295, 135, color=C_LINE)
        x += 296
    f.rect(36, 232, 836, 88, fill=C_FILL, stroke=C_LINE, sw=1.2, dash='6 4', rx=6)
    f.text(50, 256, '交接点要显式，不能靠约定', size=11, anchor='start', weight='600')
    f.note(50, 278, [
        '切换前由当前执行方释放租约并写入最后状态；',
        '切换后由新执行方拿到租约之后才能推进任务——租约是执行权的凭证，没有租约的动作不执行。',
    ], size=10)
    return f


# ---------------------------------------------------------------- 12 结果验证闭环
def fig_validation():
    f = Fig(360, '结果验证与执行闭环')
    steps = [
        ('任务执行完成', '步骤跑完了'),
        ('结果验证', '结构、过程、业务、质量'),
        ('定位问题并修正', '按失败原因选择手段'),
        ('结果验收', '通过才算数'),
        ('任务交付', '交给用户或业务系统'),
    ]
    x0, bw, gap = 36, 156, 20
    for i, (name, sub) in enumerate(steps):
        x = x0 + i * (bw + gap)
        f.rect(x, 70, bw, 74, fill=C_BOX, stroke=C_LINE, sw=1.4, rx=6)
        f.text(x + bw / 2, 96, name, size=11, weight='600')
        f.text(x + bw / 2, 118, sub, size=10, fill=C_SUB)
        if i < len(steps) - 1:
            f.line(x + bw + 3, 107, x + bw + gap - 3, 107, color=C_LINE)
    f.path('M%d 148 L%d 178 L%d 178 L%d 148' % (x0 + 2 * (bw + gap) + bw / 2, x0 + 2 * (bw + gap) + bw / 2,
                                              x0 + (bw + gap) + bw / 2, x0 + (bw + gap) + bw / 2),
          color=C_WARN, sw=1.2, dash='4 4')
    f.text(450, 196, '修正后回到结果验证', size=10, fill=C_WARN)
    causes = [
        ('格式不符', '格式修正'),
        ('数据缺失', '补充数据或重跑步骤'),
        ('结论不足', '重新生成或人工审核'),
        ('计划错误', '重新规划'),
    ]
    for i, (c, a) in enumerate(causes):
        x = 36 + i * 216
        f.rect(x, 216, 200, 58, fill=C_SOFT, stroke=C_EDGE, sw=1.2, rx=6)
        f.text(x + 100, 238, c, size=10, weight='600')
        f.text(x + 100, 258, a, size=9, fill=C_SUB)
    f.rect(36, 292, 836, 60, fill=C_FILL, stroke=C_LINE, sw=1.2, dash='6 4', rx=6)
    f.text(50, 316, '修正循环必须有次数上限', size=11, anchor='start', weight='600')
    f.text(240, 316, '超过上限则转人工，或按不完整交付并标注缺口', size=10, fill=C_SUB, anchor='start')
    return f


# ---------------------------------------------------------------- 13 重试的判定
def fig_retry():
    f = Fig(470, '重试的判定：先分流，再退避，最后有预算')
    f.rect(280, 56, 340, 58, fill=C_BOX, stroke=C_LINE, sw=1.4, rx=6)
    f.text(450, 80, '一次异常', size=11, weight='600')
    f.text(450, 100, '可能来自模型服务、工具接口、数据、网络或业务系统', size=10, fill=C_SUB)
    kinds = [
        ('瞬时故障', '网络抖动、限流、暂时性超时', '可重试：退避后重发', '#f2f8f4', '#5f8a6f'),
        ('确定性失败', '参数错误、权限拒绝、明确的业务拒绝', '不重试：重试一万次结果一样', '#fff6f2', C_WARN),
        ('状态不确定', '外部接口超时，操作可能已经生效', '先回查再决定，不盲目重试', C_SOFT, C_EDGE),
    ]
    x = 36
    for name, ex, act, fill, stroke in kinds:
        f.rect(x, 142, 272, 88, fill=fill, stroke=stroke, sw=1.4, rx=6)
        f.text(x + 136, 166, name, size=11.5, weight='600')
        f.text(x + 136, 186, ex, size=9.5, fill=C_SUB)
        f.text(x + 136, 208, act, size=10, fill=C_MAIN)
        f.line(450, 116, x + 136, 138, color=C_LINE)
        x += 288
    f.rect(36, 254, 410, 152, fill=C_SOFT, stroke=C_EDGE, sw=1.2, rx=6)
    f.text(52, 278, '退避公式与四项约束', size=11, anchor='start', weight='600')
    f.text(52, 302, 'Delay_n = min(Delay_max, Delay_0 × 2^n) + Jitter', size=11, anchor='start', fill=C_MAIN)
    f.note(52, 326, [
        '最大重试次数：单步的上限。',
        '指数退避：越等越久，别把刚恢复的下游再压垮。',
        '随机抖动：一批任务不在同一时刻一起重试。',
        '任务级重试预算：二十步每步重试三次，',
        '总代价是原来的六十倍。',
    ], size=10)
    f.rect(470, 254, 394, 152, fill=C_SOFT, stroke=C_EDGE, sw=1.2, rx=6)
    f.text(486, 278, '两类异常不要混着重试', size=11, anchor='start', weight='600')
    f.note(486, 302, [
        '确定性失败：参数错误、权限拒绝、业务拒绝，',
        '重试一万次结果一样，只会拖长任务并放大成本。',
        '状态不确定：外部接口超时不能直接判失败——请求',
        '可能已经成功，只是响应丢了。先按幂等键回查一次。',
    ], size=10)
    f.note(36, 434, ['重试只对「再发一次可能就不一样」的场景有意义；其余场景正确的动作是改路径或交给人。'], size=10)
    return f


# ---------------------------------------------------------------- 14 四层结果验证
def fig_verification():
    f = Fig(500, '结果验证的四个层次：各自管得住什么')
    cols = [(142, 200, '验证内容'), (356, 180, '验证方式'), (550, 326, '这一层管不住什么')]
    for x, w, name in cols:
        f.text(x + 8, 54, name, size=10.5, anchor='start', fill=C_SUB)
    rows = [
        ('结构验证', '输出格式、字段与 Schema', '程序校验', '内容对不对'),
        ('过程验证', '必要步骤是否执行', 'Workflow 状态检查', '步骤跑得对不对'),
        ('业务验证', '是否满足业务规则', '规则引擎', '结论有没有依据'),
        ('质量验证', '准确性、完整性与可用性', '评估器或人工审核', '结构、步骤与规则'),
    ]
    y = 68
    for name, what, how, miss in rows:
        f.rect(24, y, 110, 72, fill=C_BOX, stroke=C_LINE, sw=1.4, rx=6)
        f.text(79, y + 30, name, size=11.5, weight='600')
        f.text(150, y + 30, what, size=10.5, anchor='start', fill=C_MAIN)
        f.text(364, y + 30, how, size=10.5, anchor='start', fill=C_MAIN)
        f.text(558, y + 30, miss, size=10.5, anchor='start', fill=C_WARN)
        y += 80
    f.rect(24, y + 4, 852, 90, fill=C_SOFT, stroke=C_EDGE, sw=1.2, rx=6)
    f.text(40, y + 26, '四个层次不能互相替代', size=11, anchor='start', weight='600')
    f.note(40, y + 48, [
        '程序校验能保证结构对，保证不了内容对；Workflow 状态检查能保证步骤跑完了，保证不了步骤跑得对——',
        '一个被跳过的数据质量检查步骤，状态机同样显示完成。',
        '不同任务类型要用不同的验收标准：问答验依据，操作验外部系统里是否真的发生，生成验格式与内容，研究验结论有没有来源。',
    ], size=10)
    return f


FIGURES = [
    ('agent-os-lifecycle-layers.svg', fig_layers),
    ('agent-os-lifecycle-chain.svg', fig_chain),
    ('agent-os-lifecycle-principles.svg', fig_principles),
    ('agent-os-lifecycle-planning.svg', fig_planning),
    ('agent-os-lifecycle-dag.svg', fig_dag),
    ('agent-os-lifecycle-hybrid.svg', fig_hybrid),
    ('agent-os-lifecycle-tool-chain.svg', fig_toolchain),
    ('agent-os-lifecycle-runtime.svg', fig_runtime),
    ('agent-os-lifecycle-exception.svg', fig_exception),
    ('agent-os-lifecycle-approval.svg', fig_approval),
    ('agent-os-lifecycle-control.svg', fig_control),
    ('agent-os-lifecycle-validation.svg', fig_validation),
    ('agent-os-lifecycle-retry.svg', fig_retry),
    ('agent-os-lifecycle-verification-layers.svg', fig_verification),
]

warnings = []
for name, fn in FIGURES:
    f = fn()
    warnings += fit(f, name)
    save(f, name)

for w in warnings:
    print('！', w)
print('共 %d 张' % len(FIGURES))
