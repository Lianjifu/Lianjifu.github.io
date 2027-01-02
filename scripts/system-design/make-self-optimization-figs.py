#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成《Agent 能力演进与自我优化》一篇的插图。

用法：python3 scripts/system-design/make-self-optimization-figs.py

排版口径与本专题其余插图一致：750 宽、靛蓝主色、橙色标重点、标题在顶。
框宽按实测文字宽度算，保证文字不出框；生成后用
node scripts/system-design/check-svg.cjs images/system-design/agent-os-selfopt-*.svg 体检。

图形分两类：形状先画、文字后画，避免后画的方框盖住先画的文字。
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
C_WARN = '#fbeee6'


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
        self.shapes = []
        self.labels = []
        self.warnings = []

    def rect(self, x, y, w, h, fill=C_BOX, stroke=C_LINE, sw=1.4, dash=None, rx=6):
        d = ' stroke-dasharray="%s"' % dash if dash else ''
        self.shapes.append(
            f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}"{d}/>'
        )

    def text(self, x, y, s, size=11, anchor='middle', fill=C_MAIN, weight=None, box=None):
        w = ' font-weight="%s"' % weight if weight else ''
        self.labels.append(
            f'<text x="{x}" y="{y}" font-family="{FONT}" font-size="{size}" fill="{fill}" text-anchor="{anchor}"{w}>{s}</text>'
        )
        if box:
            bx, bw = box
            wpx = tw(s, size)
            x0 = x - wpx / 2 if anchor == 'middle' else (x - wpx if anchor == 'end' else x)
            if x0 < bx + 3 or x0 + wpx > bx + bw - 3:
                self.warnings.append('「%s」宽 %.0f，框宽 %.0f' % (s, wpx, bw))

    def line(self, x1, y1, x2, y2, color=C_SUB, sw=1, dash=None, arrow=True):
        d = ' stroke-dasharray="%s"' % dash if dash else ''
        m = ' marker-end="url(#ar)"' if arrow else ''
        self.shapes.append(
            f'<path d="M{x1} {y1} L{x2} {y2}" fill="none" stroke="{color}" stroke-width="{sw}"{d}{m}/>'
        )

    def poly(self, pts, color=C_SUB, sw=1, dash=None, arrow=True):
        d = ' stroke-dasharray="%s"' % dash if dash else ''
        m = ' marker-end="url(#ar)"' if arrow else ''
        path = 'M' + ' L'.join('%s %s' % (x, y) for x, y in pts)
        self.shapes.append(
            f'<path d="{path}" fill="none" stroke="{color}" stroke-width="{sw}"{d}{m}/>'
        )

    def card(self, x, y, w, h, title, sub=None, tsize=10.5, ssize=9, fill=C_BOX, stroke=C_LINE,
             tcolor=C_MAIN, scolor=C_SUB, sw=1.4):
        """一个方框：先画框，再画两行字。"""
        self.rect(x, y, w, h, fill=fill, stroke=stroke, sw=sw)
        self.text(x + w / 2, y + h * 0.45, title, size=tsize, fill=tcolor, weight='600', box=(x, w))
        if sub:
            self.text(x + w / 2, y + h * 0.82, sub, size=ssize, fill=scolor, box=(x, w))

    def note(self, x, y, lines, size=10, color=C_BODY, anchor='start'):
        for i, ln in enumerate(lines):
            self.text(x, y + i * 18, ln, size=size, anchor=anchor, fill=color)

    def render(self):
        head = (
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 750 %d" width="750" height="%d" role="img">'
            '<defs><marker id="ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" '
            'orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#6b7280"/></marker>'
            '<marker id="arh" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" '
            'orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#a2541f"/></marker></defs>'
            '<rect width="750" height="%d" fill="#ffffff"/>' % (self.h, self.h, self.h)
        )
        title = (
            '<text x="375" y="24" font-family="%s" font-size="15" fill="#1f2328" text-anchor="middle" '
            'font-weight="600">%s</text>' % (FONT, self.title)
        )
        return head + title + ''.join(self.shapes) + ''.join(self.labels) + '</svg>'


def save(fig, name):
    open(os.path.join(OUT, name), 'w', encoding='utf-8').write(fig.render())
    if fig.warnings:
        print('  ! ' + name)
        for w in fig.warnings:
            print('    ' + w)
    print('写入', name)


# ------------------------------------------------ 1 能力演进体系的分层
def fig_layers():
    f = Fig(560, '能力演进体系：越往下是被改进的对象，越往上是改进动作')
    bands = [
        ('治理与发布层 · 决定改动能不能放出去',
         [('候选版本管理', '变更可追溯'), ('隔离实验', '无生产写权限'),
          ('灰度与回滚', '可退可查'), ('审批与审计', '谁批的')]),
        ('优化与实验层 · 产出候选版本',
         [('提示词与上下文', '指令与信息'), ('记忆与知识', '经验与事实'),
          ('工具与技能', '调用与复用'), ('模型路由', '质量与成本'), ('工作流', '编排与效率')]),
        ('评估与诊断层 · 判断改动好坏',
         [('基准数据集', '固定才可比'), ('规则与模型评判', '语义与格式'),
          ('人工验收', '最终裁定'), ('归因与版本比对', '定位到层')]),
        ('数据与反馈层 · 改进的原料',
         [('执行轨迹', '每一跳记录'), ('运行指标', '聚合统计'),
          ('用户反馈', '显式与隐式'), ('业务结果', '价值验收'), ('成本与用量', '按版本归因')]),
        ('运行与能力层 · 被改进的对象',
         [('Agent 运行时', '执行与编排'), ('工具与技能', '原子能力'),
          ('模型接入', '推理供给'), ('记忆与上下文', '状态与经验'), ('知识与检索', '事实来源')]),
    ]
    top = 44
    for i, (name, boxes) in enumerate(bands):
        y0 = top + i * 92
        f.rect(124, y0, 456, 76, fill=C_SOFT, stroke='#8b93a1', sw=1)
        f.text(136, y0 + 19, name, size=12, anchor='start', weight='600')
        n = len(boxes)
        if n == 4:
            xs = [132, 243, 354, 465]
            bw = 107
        else:
            bw = 82
            gap = 7
            total = n * bw + (n - 1) * gap
            x0 = 132 + (440 - total) / 2
            xs = [x0 + i * (bw + gap) for i in range(n)]
        for j, (t, s) in enumerate(boxes):
            f.card(xs[j], y0 + 28, bw, 40, t, s, tsize=10, ssize=9)
    f.rect(16, 44, 96, 444, fill='#f2f2ef', stroke='#8b93a1', sw=1)
    f.text(64, 66, '演进的产出物', size=12, weight='600')
    for i, t in enumerate(['模板', '技能', '经验', '策略', '版本']):
        f.text(64, 92 + i * 22, t, size=11, fill=C_BODY)
    f.rect(596, 44, 138, 444, fill='#f2f2ef', stroke='#8b93a1', sw=1)
    f.text(665, 66, '横切每一层', size=12, weight='600')
    for i, t in enumerate(['版本管理', '权限与租户隔离', '成本归因', '变更审批']):
        f.text(665, 92 + i * 22, t, size=11, fill=C_BODY)
    f.text(375, 512, '自下而上：先有数据，才有判断，才有改动，才有发布；改动回到运行层继续产数据', size=10.5, fill=C_SUB)
    save(f, 'agent-os-selfopt-layers.svg')


# ------------------------------------------------ 2 能力演进的主链
def fig_loop():
    f = Fig(300, '能力演进的主链：八段闭环，每一段都产出可交付的东西')
    steps = [
        ('运行执行', '执行轨迹与版本'),
        ('数据采集', '指标与样本'),
        ('效果评估', '评估结论'),
        ('问题归因', '失败分类'),
        ('能力优化', '候选方案'),
        ('实验验证', '实验报告'),
        ('受控发布', '发布记录'),
        ('新版本运行', '在线指标'),
    ]
    bw = 82
    gap = 6
    x0 = 26
    for i, (name, out) in enumerate(steps):
        x = x0 + i * (bw + gap)
        f.card(x, 64, bw, 56, '%02d %s' % (i + 1, name), None, tsize=10)
        f.text(x + bw / 2, 138, out, size=9, fill=C_SUB)
        if i:
            f.line(x - gap + 1, 92, x - 2, 92, color=C_LINE, sw=1.2)
    # 回边走盒子边缘，避开每个盒子下方的产出标签
    last = x0 + 7 * (bw + gap) + bw - 8
    first = x0 + 8
    f.poly([(last, 116), (last, 186), (first, 186), (first, 122)], color=C_HOT, sw=1.2, dash='5 4')
    f.text((first + last) / 2, 206, '回到运行产生新数据，新版本的轨迹与反馈进入下一轮', size=10, fill=C_HOT)
    f.text(375, 244, '环上任意一段的产出缺失，链条就在那里断开；断点通常出现在靠人记着的地方', size=10.5, fill=C_SUB)
    save(f, 'agent-os-selfopt-loop.svg')


# ------------------------------------------------ 3 演进分级
def fig_maturity():
    f = Fig(320, '能力演进的分级：从人工改配置到改进机制本身被优化')
    levels = [
        ('L1', '人工迭代', ['人工分析问题', '手工修改配置', '自主程度 低']),
        ('L2', '数据驱动优化', ['按运行数据发现', '优化方向', '自主程度 低']),
        ('L3', '自动化优化', ['自动生成候选', '并自动验证', '自主程度 中']),
        ('L4', '受控自我迭代', ['Agent 自主提出', '并验证方案', '自主程度 中高']),
        ('L5', '递归自我改进', ['改进改进机制', '本身', '自主程度 高']),
    ]
    bw = 132
    for i, (lv, name, items) in enumerate(levels):
        l1, l2, l3 = items
        x = 25 + i * 142
        fill = C_FILL if i < 4 else C_WARN
        stroke = C_LINE if i < 4 else C_HOT
        f.rect(x, 52, bw, 176, fill=fill, stroke=stroke, sw=1.4)
        f.text(x + bw / 2, 80, lv, size=17, weight='700', fill=stroke)
        f.text(x + bw / 2, 106, name, size=12.5, weight='600')
        f.text(x + bw / 2, 134, l1, size=9.5, fill=C_BODY)
        f.text(x + bw / 2, 152, l2, size=9.5, fill=C_BODY)
        f.line(x + 20, 168, x + bw - 20, 168, color='#c9cdd4', sw=1, arrow=False)
        f.text(x + bw / 2, 190, l3, size=9.5, fill=C_SUB)
        if i:
            f.line(x - 10, 228, x - 2, 228, color=C_LINE, sw=1.2)
    f.text(375, 258, '级别是叠加关系不是替换关系：L4 仍然保留人工审批，L3 的候选生成仍由人写规则约束', size=10.5, fill=C_SUB)
    f.text(375, 280, 'L5 目前只适合在隔离环境里探索，生产系统应停在前四级', size=10.5, fill=C_HOT)
    save(f, 'agent-os-selfopt-maturity.svg')


# ------------------------------------------------ 4 评估体系
def fig_eval():
    f = Fig(420, 'Agent 评估的四个象限：结果、过程、代价与行为')
    quads = [
        ('任务结果', ['任务成功率与结果准确率', '推理质量与规划合理性', '工具选择与调用成功率', '知识召回与引用正确率']),
        ('执行过程', ['执行步数与完成时间', '重试次数与超时占比', '异常恢复率', '工作流分支选择']),
        ('资源代价', ['Token 消耗与模型调用成本', '并发占用与排队时长', '评估本身的推理开销', '实验与候选生成成本']),
        ('行为约束', ['权限违规率与策略违规率', '越权尝试次数', '人工接管率', '用户满意度与重复咨询率']),
    ]
    for i, (name, items) in enumerate(quads):
        x = 25 + (i % 2) * 365
        y = 52 + (i // 2) * 172
        f.rect(x, y, 345, 150, fill=C_BOX, stroke=C_LINE, sw=1.4)
        f.text(x + 16, y + 26, name, size=13, anchor='start', weight='600')
        for j, it in enumerate(items):
            f.text(x + 16, y + 52 + j * 22, '· ' + it, size=10, anchor='start', fill=C_BODY)
    f.text(375, 398, '指标之间互相牵制：单个指标不能作为发布依据，要配反向指标一起看', size=10.5, fill=C_SUB)
    save(f, 'agent-os-selfopt-eval.svg')


# ------------------------------------------------ 5 RSI 引擎架构
def fig_rsi():
    f = Fig(520, 'RSI 引擎的架构：提议权、实验权与写入权分开')
    f.text(75, 62, '外部输入', size=11, weight='600')
    for i, t in enumerate(['运行轨迹', '评估结论', '用户与业务反馈']):
        f.card(20, 76 + i * 56, 110, 44, t, None, tsize=10)
    row1 = [('反馈收集', '收集运行数据'), ('失败分析', '识别失败模式'), ('改进规划', '生成改进计划'), ('候选生成', '产出候选版本')]
    row2 = [('实验管理', '候选与实验'), ('效果评估', '与当前版本对比'), ('发布管理', '审批与回滚'), ('经验仓库', '沉淀优化经验')]
    cw_, gap = 95, 12
    for i, (t, s) in enumerate(row1):
        x = 160 + i * (cw_ + gap)
        f.card(x, 76, cw_, 56, t, s, tsize=10, ssize=8.5)
        if i:
            f.line(x - gap + 1, 104, x - 2, 104, color=C_LINE, sw=1.2)
    for i, (t, s) in enumerate(row2):
        x = 160 + i * (cw_ + gap)
        f.card(x, 196, cw_, 56, t, s, tsize=10, ssize=8.5)
        if i:
            f.line(x - gap + 1, 224, x - 2, 224, color=C_LINE, sw=1.2)
    f.poly([(160 + 3 * (cw_ + gap) + cw_ / 2, 132), (160 + 3 * (cw_ + gap) + cw_ / 2, 160),
            (160 + cw_ / 2, 160), (160 + cw_ / 2, 190)], color=C_LINE, sw=1.2)
    f.text(160 + 3 * (cw_ + gap) + cw_ / 2, 152, '候选进实验', size=9, fill=C_SUB)
    f.rect(160, 300, 424, 52, fill=C_FILL, stroke=C_LINE, sw=1.4)
    f.text(372, 322, '演进治理：控制优化权限、变更范围、预算与终止条件', size=10.5, weight='600')
    f.text(372, 340, '它横切上面九个组件，本身不可被优化流程修改', size=9, fill=C_SUB)
    f.poly([(372, 300), (372, 276)], color=C_HOT, sw=1.2, dash='4 3')
    f.poly([(372, 300), (160 + cw_ / 2, 300), (160 + cw_ / 2, 258)], color=C_HOT, sw=1.2, dash='4 3')
    f.poly([(160 + 3 * (cw_ + gap) + cw_ / 2, 252), (160 + 3 * (cw_ + gap) + cw_ / 2, 272),
            (160 + cw_ / 2, 272), (160 + cw_ / 2, 138)], color=C_HOT, sw=1.2, dash='4 3')
    f.text(370, 290, '经验回流：下一次的问题发现直接用上一轮结论', size=9, fill=C_HOT)
    f.rect(604, 76, 130, 150, fill=C_WARN, stroke=C_HOT, sw=1.4)
    f.text(669, 98, '四道闸门', size=11, weight='600', fill=C_HOT)
    for i, t in enumerate(['权限边界', '预算上限', '评估口径', '发布门禁']):
        f.text(669, 122 + i * 24, t, size=10, fill=C_BODY)
    f.rect(604, 246, 130, 150, fill=C_SOFT, stroke='#8b93a1', sw=1.4)
    f.text(669, 268, '外部系统', size=11, weight='600')
    for i, t in enumerate(['生产能力资产', '沙箱实验环境', '能力注册表']):
        f.text(669, 292 + i * 24, t, size=10, fill=C_BODY)
    f.text(375, 388, '引擎拥有的是提议权与实验权：没有生产写入权，评估口径与权限策略也改不了', size=10.5, fill=C_SUB)
    f.text(375, 410, '评估、实验、版本、注册这些能力由平台已有服务提供，引擎只做编排', size=10.5, fill=C_SUB)
    save(f, 'agent-os-selfopt-rsi.svg')


# ------------------------------------------------ 6 候选搜索
def fig_candidate():
    f = Fig(380, '候选搜索：多试几个，但要有多样性，也要有上限')
    f.card(320, 56, 110, 44, '当前能力版本', None, tsize=10)
    f.text(375, 118, '产出候选：结构不同的四条路，而不是同一个想法改四遍', size=10, fill=C_SUB)
    names = [('候选 A', '改提示词'), ('候选 B', '换检索顺序'), ('候选 C', '换模型路由'), ('候选 D', '改工作流')]
    bw, gap = 140, 15
    x0 = 72
    for i, (t, s) in enumerate(names):
        x = x0 + i * (bw + gap)
        f.card(x, 134, bw, 48, t, s, tsize=10.5, ssize=9)
        f.poly([(375, 100), (375, 116), (x + bw / 2, 116), (x + bw / 2, 130)], color=C_LINE, sw=1.2)
    f.card(300, 216, 150, 46, '统一基准评估', '同一批样本与判定器', tsize=10.5, ssize=9)
    for i in range(4):
        x = x0 + i * (bw + gap)
        f.poly([(x + bw / 2, 182), (x + bw / 2, 200), (375, 200), (375, 212)], color=C_LINE, sw=1.2)
    f.poly([(375, 262), (375, 286)], color=C_LINE, sw=1.2)
    f.card(300, 290, 150, 46, '筛选最优候选', '按目标函数与硬约束', tsize=10.5, ssize=9)
    f.line(450, 313, 496, 313, color=C_LINE, sw=1.2)
    f.card(500, 290, 200, 46, '回归与安全验证', '含成本与性能对比', tsize=10.5, ssize=9)
    f.text(375, 356, '实验次数、Token 消耗与算力都要设上限；三者只定一个，其余两个会先撞上', size=10.5, fill=C_SUB)
    save(f, 'agent-os-selfopt-candidate.svg')


# ------------------------------------------------ 7 能力资产注册表
def fig_registry():
    f = Fig(460, '能力资产注册表：九类可演进资产，统一版本与生命周期')
    f.card(280, 56, 190, 46, 'Capability Registry', '能力注册中心', tsize=11, ssize=9)
    items = [
        ('Agent Definition', 'Agent 定义与版本'),
        ('Prompt Registry', '提示词与示例'),
        ('Skill Registry', '技能注册与发现'),
        ('Tool Registry', '工具契约与授权'),
        ('Workflow Registry', '编排与执行策略'),
        ('Model Policy Registry', '路由与降级策略'),
        ('Context Policy Registry', '组装与预算策略'),
        ('Memory Policy Registry', '写入与召回规则'),
        ('Evaluation Dataset Registry', '基准与回归样本'),
    ]
    bw, gap = 190, 20
    for i, (t, s) in enumerate(items):
        x = 70 + (i % 3) * (bw + gap)
        y = 140 + (i // 3) * 92
        f.card(x, y, bw, 64, t, s, tsize=10, ssize=9)
        f.line(x + bw / 2, 102, x + bw / 2, 118, color='#c9cdd4', sw=1, arrow=False)
        f.line(x + bw / 2, 118, x + bw / 2, y, color='#c9cdd4', sw=1, arrow=False)
    f.text(375, 432, '注册表之外还要记依赖关系：能力之间互相依赖，改一处不测另一处就会漏', size=10.5, fill=C_SUB)
    save(f, 'agent-os-selfopt-registry.svg')


# ------------------------------------------------ 8 权限梯度
def fig_govern():
    f = Fig(582, '自我迭代的权限梯度：允许、受限、禁止自主执行三档')
    f.rect(20, 56, 620, 96, fill=C_BOX, stroke=C_LINE, sw=1.4)
    f.text(34, 78, '允许 · 可以直接做', size=11, anchor='start', weight='600')
    allowed = [('生成优化建议', '不改任何资产'), ('分析授权运行数据', '只读'), ('创建候选 Prompt', '只进实验区')]
    for i, (t, s) in enumerate(allowed):
        f.card(30 + i * 205, 88, 190, 52, t, s, tsize=10, ssize=9)
    f.rect(20, 168, 620, 96, fill=C_FILL, stroke=C_LINE, sw=1.4)
    f.text(34, 190, '受限 · 只能在实验与门禁内做', size=11, anchor='start', weight='600')
    limited = [('执行离线实验', '受预算与环境限制'), ('修改候选 Workflow', '隔离验证'), ('发布低风险配置', '满足准入条件'), ('修改生产业务逻辑', '人工审批')]
    for i, (t, s) in enumerate(limited):
        f.card(30 + i * 153, 200, 140, 52, t, s, tsize=9.5, ssize=8.5)
    f.rect(20, 280, 620, 96, fill=C_WARN, stroke=C_HOT, sw=1.4)
    f.text(34, 302, '禁止 · 任何条件下都不自主执行', size=11, anchor='start', weight='600', fill=C_HOT)
    banned = [('修改生产权限策略', '禁止'), ('修改安全治理规则', '禁止'), ('扩大自身权限', '禁止'), ('修改评估准入标准', '独立审批与治理')]
    for i, (t, s) in enumerate(banned):
        f.card(30 + i * 153, 312, 140, 52, t, s, tsize=9.5, ssize=8.5, stroke=C_HOT)
    f.poly([(660, 90), (660, 340)], color=C_HOT, sw=1.4)
    for i, t in enumerate(['自', '主', '权', '限', '递', '减']):
        f.text(700, 200 + i * 18, t, size=10, fill=C_HOT)
    f.rect(20, 396, 620, 106, fill='#f2f2ef', stroke='#8b93a1', sw=1)
    f.text(34, 418, '底部三条是红线，它们有一个共同特征：改完之后用来管住它们的机制也跟着变了', size=10.5, anchor='start')
    f.text(34, 440, '所以这三条要靠实现上做不到来保证，而不是靠一条策略判断去拦', size=10.5, anchor='start', fill=C_HOT)
    f.text(34, 462, '评估准入标准的写权限根本不在优化服务的凭据范围内', size=10, anchor='start', fill=C_BODY)
    f.text(34, 484, '「修改评估准入标准」不是永远禁止：它只能走优化流程之外的独立审批通道', size=10, anchor='start', fill=C_BODY)
    save(f, 'agent-os-selfopt-govern.svg')


# ------------------------------------------------ 9 服务架构
def fig_service():
    f = Fig(500, '能力演进服务：十一个服务，四层加一条治理线')
    f.rect(20, 52, 600, 76, fill=C_SOFT, stroke='#8b93a1', sw=1)
    f.text(34, 72, '接入与评估层', size=11, anchor='start', weight='600')
    f.card(30, 82, 270, 38, 'Evolution Service', '优化任务与迭代生命周期', tsize=10, ssize=8.5)
    f.card(320, 82, 270, 38, 'Evaluation Service', '统一评估与基准测试', tsize=10, ssize=8.5)
    f.rect(20, 142, 600, 88, fill=C_FILL, stroke=C_LINE, sw=1.4)
    f.text(34, 162, '编排层 · RSI 引擎只做编排', size=11, anchor='start', weight='600')
    chips = ['反馈收集', '失败分析', '改进规划', '候选生成', '实验管理', '效果评估']
    for i, t in enumerate(chips):
        f.card(30 + i * 94, 174, 88, 40, t, None, tsize=9.5)
        if i:
            f.line(30 + i * 94 - 5, 194, 30 + i * 94 - 1, 194, color=C_LINE, sw=1.1)
    f.rect(20, 244, 600, 110, fill=C_BOX, stroke=C_LINE, sw=1.4)
    f.text(34, 264, '资产与实验层', size=11, anchor='start', weight='600')
    svc = [('Experiment Service', '实验与候选'), ('Prompt Service', '提示词版本'),
           ('Skill Service', '技能注册'), ('Model Gateway', '模型路由'),
           ('Sandbox Service', '隔离与配额'), ('Registry Service', '资产与依赖')]
    for i, (t, s) in enumerate(svc):
        x = 25 + (i % 3) * 195
        y = 276 + (i // 3) * 44
        f.card(x, y, 180, 38, t, s, tsize=9.5, ssize=8.5)
    f.rect(20, 368, 600, 66, fill=C_SOFT, stroke='#8b93a1', sw=1)
    f.text(34, 388, '执行与观测层', size=11, anchor='start', weight='600')
    f.card(30, 398, 270, 32, 'Agent 运行时与工具框架', None, tsize=10)
    f.card(320, 398, 270, 32, 'Observability Service', '轨迹、指标与用量采集', tsize=10, ssize=8.5)
    f.rect(640, 52, 92, 382, fill=C_WARN, stroke=C_HOT, sw=1.4)
    f.text(686, 74, '治理层', size=11, weight='600', fill=C_HOT)
    f.text(686, 98, 'Governance', size=9.5, fill=C_BODY)
    f.text(686, 112, 'Service', size=9.5, fill=C_BODY)
    for i, t in enumerate(['权限', '审批', '变更治理']):
        f.text(686, 140 + i * 22, t, size=9.5, fill=C_BODY)
    f.text(375, 456, '能力归谁管，与谁调用它无关：模型路由被引擎调用，它仍然是模型网关', size=10.5, fill=C_SUB)
    f.text(375, 478, '引擎不重复实现评估、实验、版本与注册这些已有服务的能力', size=10.5, fill=C_SUB)
    save(f, 'agent-os-selfopt-service.svg')


# ------------------------------------------------ 10 四种运行模式
def fig_modes():
    f = Fig(360, '四种运行模式：触发方式不同，发布链路相同')
    modes = [
        ('在线优化', '任务执行过程中', ['只改当前任务实例', '不改全局版本', '受延迟预算约束']),
        ('离线优化', '按批次运行', ['基于历史运行数据', '可以慢慢跑', '生效要等一个批次']),
        ('周期性迭代', '按调度推进', ['离线优化的调度器', '上一轮未完不启动', '周期长短随改进速度']),
        ('事件驱动优化', '按条件触发', ['成功率跌破阈值', '依赖发生变化', '需要节流与合并']),
    ]
    bw, gap = 170, 12
    for i, (name, scale, items) in enumerate(modes):
        x = 17 + i * (bw + gap)
        f.rect(x, 52, bw, 176, fill=C_BOX, stroke=C_LINE, sw=1.4)
        f.text(x + bw / 2, 78, name, size=12.5, weight='600')
        f.text(x + bw / 2, 100, scale, size=9.5, fill=C_SUB)
        for j, it in enumerate(items):
            f.text(x + 14, 128 + j * 24, '· ' + it, size=9.5, anchor='start', fill=C_BODY)
    f.rect(17, 250, 716, 54, fill=C_FILL, stroke=C_LINE, sw=1.4)
    f.text(375, 274, '四种模式的候选方案走同一条评估与发布链路', size=11, weight='600')
    f.text(375, 294, '触发方式可以不同，准入标准不能因触发方式而不同', size=10, fill=C_SUB)
    save(f, 'agent-os-selfopt-modes.svg')


# ------------------------------------------------ 11 客服 Agent 自我迭代
def fig_case():
    f = Fig(400, '客服 Agent 的自我迭代：退款政策理解错误的处理闭环')
    top = [('运行反馈', '成功率偏低'), ('问题发现', '三个信号同指退款'),
           ('问题归因', '落在三层'), ('改进方案', '四条改动')]
    bottom = [('能力资产更新', '改动入库'), ('灰度发布', '有限范围试跑'), ('实验验证', '五项指标对比')]
    bw, gap = 150, 35
    for i, (t, s) in enumerate(top):
        x = 22 + i * (bw + gap)
        f.card(x, 60, bw, 56, t, s, tsize=10.5, ssize=9)
        if i:
            f.line(x - gap + 1, 88, x - 2, 88, color=C_LINE, sw=1.2)
    for i, (t, s) in enumerate(bottom):
        x = 22 + i * (bw + gap)
        f.card(x, 210, bw, 56, t, s, tsize=10.5, ssize=9)
    f.poly([(727, 88), (727, 150), (22 + 2 * (bw + gap) + bw / 2, 150),
            (22 + 2 * (bw + gap) + bw / 2, 204)], color=C_LINE, sw=1.2)
    # 下排从右往左：实验验证 → 灰度发布 → 能力资产更新
    f.line(22 + 2 * (bw + gap) - 4, 238, 22 + (bw + gap) + bw + 4, 238, color=C_LINE, sw=1.2)
    f.line(22 + (bw + gap) - 4, 238, 22 + bw + 4, 238, color=C_LINE, sw=1.2)
    f.poly([(22 + bw / 2, 238), (22 + bw / 2, 122)], color=C_HOT, sw=1.2, dash='5 4')
    f.text(380, 142, '候选进实验', size=9.5, fill=C_LINE)
    f.text(120, 292, '新版本回到运行', size=9.5, fill=C_HOT)
    f.text(375, 330, '环里每一步都有可核对的产物，所以「Agent 改得对不对」有答案，不靠工程师的记忆', size=10.5, fill=C_SUB)
    f.text(375, 352, '灰度之前写死停止条件：错误退款承诺或质量退化，立刻停灰度并回滚', size=10.5, fill=C_HOT)
    save(f, 'agent-os-selfopt-case.svg')


if __name__ == '__main__':
    fig_layers()
    fig_loop()
    fig_maturity()
    fig_eval()
    fig_rsi()
    fig_candidate()
    fig_registry()
    fig_govern()
    fig_service()
    fig_modes()
    fig_case()
