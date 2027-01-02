#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成《企智搭 · 数字伙伴产品设计手记 · 总体架构》一篇的手写插图。

用法：python3 scripts/partner/make-figs.py

排版口径与站内其它专题一致：900 宽、陶土色主色（#b06f3d）、标题在顶。
框宽按实测文字宽度算，保证文字不出框；生成后用
node scripts/partner/check-svg.cjs images/partner/partner-*.svg 体检。

两张关键图（总体逻辑架构、业务运行主链路）由 archify 导出，见
scripts/partner/make-archify-figs.cjs；本脚本负责其余十三张。
"""
import os

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'images', 'partner')
FONT = "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif"

C_MAIN = '#241f1b'
C_SUB = '#7a6a5c'
C_ACCENT = '#b06f3d'
C_ACCENT_D = '#8d5528'
C_FILL = '#fbf6f1'
C_BOX = '#ffffff'
C_SOFT = '#f6efe7'
C_EDGE = '#ddc9b3'
C_WARN = '#a2452f'
C_OK = '#3f7d5a'
C_LINE = '#b06f3d'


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
    """一张插图。坐标单位是画布像素。"""

    def __init__(self, height, title, width=900):
        self.w = width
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
            f'<text x="{x}" y="{y}" font-family="{FONT}" font-size="{size}" fill="{fill}" '
            f'text-anchor="{anchor}"{w}>{s}</text>'
        )
        self.texts.append((x, y, s, size, anchor))

    def line(self, x1, y1, x2, y2, color=C_SUB, sw=1.2, dash=None, arrow=True):
        d = ' stroke-dasharray="%s"' % dash if dash else ''
        m = ' marker-end="url(#ar)"' if arrow else ''
        self.parts.append(
            f'<path d="M{x1} {y1} L{x2} {y2}" fill="none" stroke="{color}" stroke-width="{sw}"{d}{m}/>'
        )

    def path(self, d, color=C_SUB, sw=1.2, dash=None, arrow=True):
        da = ' stroke-dasharray="%s"' % dash if dash else ''
        m = ' marker-end="url(#ar)"' if arrow else ''
        self.parts.append(f'<path d="{d}" fill="none" stroke="{color}" stroke-width="{sw}"{da}{m}/>')

    def box(self, x, y, w, h, title, sub=None, fill=C_BOX, stroke=C_LINE, tsize=12, ssize=10,
            sub_fill=C_SUB, extra=None, extra_fill=None):
        """一个带标题的方框，标题在上、副标题在下，可再加一行补充说明。"""
        self.rect(x, y, w, h, fill=fill, stroke=stroke)
        if sub:
            self.text(x + w / 2, y + 24, title, size=tsize, weight='600')
            self.text(x + w / 2, y + 42, sub, size=ssize, fill=sub_fill)
            if extra:
                self.text(x + w / 2, y + 58, extra, size=ssize - 1, fill=extra_fill or sub_fill)
        else:
            self.text(x + w / 2, y + h / 2 + 4, title, size=tsize, weight='600')

    def chip(self, x, y, w, h, label, size=10, fill=C_BOX, stroke=C_EDGE, color=C_MAIN):
        self.rect(x, y, w, h, fill=fill, stroke=stroke, sw=1.1, rx=4)
        self.text(x + w / 2, y + h / 2 + size * 0.36, label, size=size, fill=color)

    def band(self, x, y, w, h, label, fill=C_FILL, stroke=C_LINE):
        """一条虚线分层带，左上角是带名。"""
        self.rect(x, y, w, h, fill=fill, stroke=stroke, sw=1.2, dash='6 4', rx=6)
        self.text(x + 14, y + 20, label, size=11, anchor='start', weight='600')

    def row(self, x0, y, total_w, h, items, gap=14, **kw):
        """一行等宽方框，返回每个方框的中心 x。"""
        n = len(items)
        w = (total_w - gap * (n - 1)) / n
        centers = []
        for i, item in enumerate(items):
            x = x0 + i * (w + gap)
            title, sub = item[0], item[1]
            extra = item[2] if len(item) > 2 else None
            self.box(x, y, w, h, title, sub, extra=extra, **kw)
            centers.append(x + w / 2)
        return centers

    def row_arrows(self, x0, y, total_w, h, n, gap, color=C_LINE, sw=1.4):
        """一行方框之间画箭头：落在间隙里，不压到方框内的文字。"""
        w = (total_w - gap * (n - 1)) / n
        for i in range(n - 1):
            x_end = x0 + i * (w + gap) + w
            x_next = x0 + (i + 1) * (w + gap)
            self.line(x_end + 2, y + h / 2, x_next - 2, y + h / 2, color=color, sw=sw, arrow=True)

    def note(self, x, y, lines, size=10, color=C_SUB):
        for i, ln in enumerate(lines):
            self.text(x, y + i * 16, ln, size=size, anchor='start', fill=color)

    def render(self):
        head = (
            f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {self.w} {self.h}" width="{self.w}" '
            f'height="{self.h}" role="img"><defs>'
            '<marker id="ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" '
            'orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#7a6a5c"/></marker>'
            '<marker id="arb" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" '
            'orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#b06f3d"/></marker></defs>'
            f'<rect width="{self.w}" height="{self.h}" fill="#ffffff"/>'
        )
        title = (
            f'<text x="{self.w / 2}" y="26" font-family="{FONT}" font-size="16" fill="#241f1b" '
            f'text-anchor="middle" font-weight="600">{self.title}</text>'
        )
        return head + title + ''.join(self.parts) + '</svg>'


def save(fig, name):
    svg = fig.render()
    os.makedirs(OUT, exist_ok=True)
    open(os.path.join(OUT, name), 'w', encoding='utf-8').write(svg)
    print('写入', name)


def fit(fig, name):
    """文本宽度的自检：打印超出画布的文本。"""
    warn = []
    for x, y, s, size, anchor in fig.texts:
        w = tw(s, size)
        x0 = x - w / 2 if anchor == 'middle' else x
        x1 = x + w / 2 if anchor == 'middle' else x + w
        if x0 < 2 or x1 > fig.w - 2:
            warn.append('%s：文本超宽「%s」(%.0f–%.0f)' % (name, s, x0, x1))
    return warn


# ------------------------------------------------------- 1 模块依赖与横向治理
def fig_module_deps():
    f = Fig(540, '核心模块的依赖关系与横向治理')
    # 右侧：治理与度量纵向覆盖
    f.band(646, 56, 214, 400, '治理与度量 · 横向覆盖')
    gov = [('访问控制', '身份 · 角色 · 职责分离'), ('持续验证', '策略 · 审批 · 授权'),
           ('审计中心', '事件 · 证据 · 追溯'), ('运营总览', '指标 · 成本 · 风险')]
    for i, (t, s) in enumerate(gov):
        f.box(664, 90 + i * 90, 178, 62, t, s, fill=C_BOX, stroke=C_EDGE, tsize=11, ssize=9)
    # 左侧：业务链路
    f.row(40, 70, 560, 62, [('专家协作', '协作层 · 会话与回合'), ('任务中心', '协作层 · 任务与交付'),
                            ('工作流程', '编排层 · 确定性路径')], gap=44)
    f.row_arrows(40, 70, 560, 62, 3, 44)
    f.box(250, 190, 180, 64, '数字伙伴', '编排层 · 岗位与能力装配', fill=C_FILL, stroke=C_ACCENT)
    f.band(40, 306, 560, 92, '能力供给层 · 只出已发布版本')
    for i, t in enumerate(['模型服务', '知识中心', '技能中心', '记忆中心', '消息渠道']):
        f.chip(56 + i * 110, 342, 100, 34, t, size=10, fill=C_BOX, stroke=C_ACCENT)
    # 箭头
    f.line(340, 306, 340, 258, color=C_LINE, sw=1.6, arrow=True)
    f.text(352, 288, '引用已发布版本', size=9, anchor='start', fill=C_ACCENT_D)
    f.path('M250 222 L 155 132', color=C_LINE, sw=1.4, arrow=True)
    f.path('M430 222 L 525 132', color=C_LINE, sw=1.4, arrow=True)
    f.line(240, 190, 640, 190, color=C_EDGE, sw=1.2, dash='4 4', arrow=True)
    f.text(430, 182, '证据与用量回写', size=9, fill=C_SUB)
    f.note(40, 430, [
        '依赖方向单一：五中心不反向依赖编排与协作模块，协作层只消费能力、不修改能力。',
        '治理能力横向覆盖业务模块与执行面，不挂在任何一个业务模块下面。',
    ])
    return f


# ------------------------------------------------------- 2 控制面与执行面
def fig_control_exec():
    f = Fig(500, '控制面与执行面的职责与交互')
    f.band(40, 56, 360, 300, '控制面 Control Plane · Go', fill=C_FILL, stroke=C_ACCENT)
    ctrl = [('身份与权限', '工作区 · 角色 · 职责分离'), ('策略与审批', '判定 · 放行 · 临时授权'),
            ('任务与流程状态', '业务状态是权威来源'), ('审计与用量', '证据链 · 成本计量')]
    for i, (t, s) in enumerate(ctrl):
        f.box(60, 90 + i * 66, 320, 50, t, s, fill=C_BOX, stroke=C_EDGE, tsize=11, ssize=9)
    f.band(500, 56, 360, 300, '执行面 Execution Plane · Python', fill='#f7f8f9', stroke=C_ACCENT_D)
    exe = [('Agent 运行时', '推理 · 上下文 · 工具调用'), ('检索运行时', '知识检索 · 结果重排'),
           ('流程工作器', '持久化执行 · 人工节点'), ('技能沙箱', '外部技能 · 独立进程')]
    for i, (t, s) in enumerate(exe):
        f.box(520, 90 + i * 66, 320, 50, t, s, fill=C_BOX, stroke=C_EDGE, tsize=11, ssize=9)
    f.path('M400 176 L 500 176', color=C_ACCENT, sw=1.8, arrow=True)
    f.text(450, 166, '受控执行请求', size=10, fill=C_ACCENT_D)
    f.path('M500 240 L 400 240', color=C_ACCENT_D, sw=1.8, arrow=True)
    f.text(450, 258, '结果 · 轨迹 · 用量', size=10, fill=C_ACCENT_D)
    f.band(40, 380, 820, 56, '执行契约：请求带身份、任务、能力版本、授权范围与执行约束')
    f.note(40, 456, [
        '分界判据只有一条：能否让一次工具执行失败而不影响身份、策略与审计。',
        '执行面不得自行扩大权限、修改治理规则或绕过业务审批。',
    ])
    return f


# ------------------------------------------------------- 3 部署拓扑
def fig_deploy():
    f = Fig(500, '默认部署拓扑：沙箱必须独立')
    f.box(60, 60, 200, 56, '浏览器', '只认网关端口 8089', fill=C_BOX, stroke=C_EDGE)
    f.box(350, 60, 200, 56, 'qzda-gateway :8089', 'Python 反向代理 · 统一入口', fill=C_FILL, stroke=C_ACCENT)
    f.box(640, 60, 200, 56, 'Vite :8010', '仅开发态 · 同源代理 /api', fill=C_BOX, stroke=C_EDGE)
    f.line(260, 88, 350, 88, color=C_LINE, sw=1.6, arrow=True)
    f.path('M640 116 L 450 116', color=C_SUB, sw=1.2, dash='5 4', arrow=True)
    f.text(600, 140, '开发态请求', size=9, fill=C_SUB)
    f.box(320, 170, 260, 64, 'qzda-app :8100', '控制面：身份 · 策略 · 任务 · 审计', fill=C_BOX, stroke=C_ACCENT)
    f.line(450, 116, 450, 170, color=C_LINE, sw=1.6, arrow=True)
    f.band(60, 280, 780, 96, '执行面（按需与独立）')
    f.box(90, 310, 200, 50, 'qzda-sandbox :8093', '必须独立部署', fill='#fdf3ef', stroke=C_WARN, tsize=11, ssize=9, sub_fill=C_WARN)
    f.box(330, 310, 200, 50, 'qzda-agent :8091', '按需部署', fill=C_BOX, stroke=C_EDGE, tsize=11, ssize=9)
    f.box(570, 310, 200, 50, 'qzda-rag :8092', '按需部署', fill=C_BOX, stroke=C_EDGE, tsize=11, ssize=9)
    f.path('M420 234 L 190 310', color=C_ACCENT, sw=1.4, arrow=True)
    f.text(300, 268, '技能调用', size=9, fill=C_ACCENT_D)
    f.path('M480 234 L 430 310', color=C_SUB, sw=1.2, dash='5 4', arrow=True)
    f.path('M480 234 L 670 310', color=C_SUB, sw=1.2, dash='5 4', arrow=True)
    f.box(90, 400, 340, 56, 'PostgreSQL :5432', '业务状态 · 配置 · 审计', fill=C_BOX, stroke=C_EDGE)
    f.box(500, 400, 340, 56, 'Redis :6379', '缓存 · 临时状态 · 运行协调', fill=C_BOX, stroke=C_EDGE)
    f.line(450, 234, 260, 400, color=C_SUB, sw=1.2, arrow=True)
    f.line(470, 234, 670, 400, color=C_SUB, sw=1.2, arrow=True)
    return f


# ------------------------------------------------------- 4 数字伙伴生命周期
def fig_lifecycle():
    f = Fig(430, '数字伙伴的生命周期：能力调整形成新版本')
    steps = ['岗位定义', '能力装配', '提交审核', '上岗评估', '正式上岗', '业务运行', '持续优化']
    subs = ['职责 · 边界', '模型 · 知识 · 技能', '版本 · 权限 · 风险', '测试 · 轨迹', '发布岗位版本', '协作 · 治理 · 度量', '升级 · 重新评估']
    f.band(40, 56, 820, 76, '上岗之前：能力与岗位都要过审')
    f.row(40, 100, 820, 56, list(zip(steps[:4], subs[:4])), gap=44)
    f.row_arrows(40, 100, 820, 56, 4, 44)
    f.band(40, 176, 820, 76, '上岗之后：运行中的能力变化必须走新版本')
    f.row(40, 220, 820, 56, list(zip(steps[4:], subs[4:])), gap=44)
    f.row_arrows(40, 220, 820, 56, 3, 44)
    f.line(646, 248, 646, 290, color=C_ACCENT, sw=1.6, arrow=True)
    f.path('M646 290 C 646 330 300 330 133 330 L 133 158', color=C_ACCENT, sw=1.4, arrow=True)
    f.text(390, 322, '持续优化：新版本重新走审核与评估', size=10, fill=C_ACCENT_D)
    f.note(40, 380, [
        '引用未发布版本直接报错；发布后的版本内容不可变，变更一律新建版本。',
        '在岗伙伴引用的是明确的版本，评估结论与上岗记录一起留档。',
    ])
    return f


# ------------------------------------------------------- 5 能力资产发布链路
def fig_asset_release():
    f = Fig(420, '能力资产的发布与引用机制')
    states = [('草稿', '运行时不可引用'), ('待审核', '核对版本与风险'),
              ('已批准', '内容冻结'), ('已发布', '可被引用')]
    f.row(40, 70, 560, 62, states, gap=44)
    f.row_arrows(40, 70, 560, 62, 4, 44)
    f.box(640, 70, 220, 62, '数字伙伴与工作流程', '只引用已发布版本', fill=C_FILL, stroke=C_ACCENT)
    f.path('M602 101 L 638 101', color=C_ACCENT, sw=1.6, arrow=True)
    f.band(40, 176, 820, 96, '版本的两条出路')
    f.box(80, 208, 340, 50, '版本升级', '新建版本，旧版本保留', fill=C_BOX, stroke=C_EDGE, tsize=11, ssize=9)
    f.box(480, 208, 340, 50, '停用与归档', '先处理引用与在途任务', fill=C_BOX, stroke=C_EDGE, tsize=11, ssize=9)
    f.path('M390 233 L 480 233', color=C_SUB, sw=1.2, dash='5 4', arrow=True)
    f.text(435, 224, '二选一', size=9, fill=C_SUB)
    f.note(40, 300, [
        '草稿不可引用；已发布版本内容不可变；伙伴绑定明确版本；停用前先查引用关系。',
        '记忆与渠道的运行数据单独管理，不当作不可变的发布资产。',
        '历史执行记录保留当时使用的版本信息，事后复盘才对得上。',
    ])
    return f


# ------------------------------------------------------- 6 任务状态转换
def fig_task_states():
    f = Fig(430, '任务状态由控制面统一维护')
    f.box(60, 90, 150, 54, '待办', '任务已建立', fill=C_BOX, stroke=C_EDGE)
    f.box(280, 90, 150, 54, '执行中', '执行面上报状态', fill=C_FILL, stroke=C_ACCENT)
    f.box(500, 90, 150, 54, '待复核', '人工确认结果', fill=C_BOX, stroke=C_EDGE)
    f.box(700, 90, 150, 54, '已完成', '结果与证据齐备', fill='#f2f8f4', stroke=C_OK)
    f.line(210, 117, 280, 117, color=C_LINE, sw=1.4, arrow=True)
    f.line(430, 117, 500, 117, color=C_LINE, sw=1.4, arrow=True)
    f.line(650, 117, 700, 117, color=C_OK, sw=1.4, arrow=True)
    f.box(280, 220, 150, 54, '已挂起', '等审批或等人', fill='#fdf3ef', stroke=C_WARN)
    f.box(500, 220, 150, 54, '已失败', '记录失败原因', fill='#fdf3ef', stroke=C_WARN)
    f.path('M320 144 L 340 220', color=C_WARN, sw=1.2, arrow=True)
    f.text(310, 190, '挂起', size=9, fill=C_WARN)
    f.path('M400 144 L 560 220', color=C_WARN, sw=1.2, arrow=True)
    f.text(490, 190, '异常终止', size=9, fill=C_WARN)
    f.path('M340 247 L 320 152', color=C_SUB, sw=1.2, dash='5 4', arrow=True)
    f.text(280, 205, '恢复执行', size=9, fill=C_SUB)
    f.path('M560 247 L 430 152', color=C_SUB, sw=1.2, dash='5 4', arrow=True)
    f.text(500, 205, '重试', size=9, fill=C_SUB)
    f.band(40, 300, 820, 56, '状态只有一个权威来源：控制面')
    f.note(40, 376, [
        '执行面负责上报执行状态与结果，不直接修改业务任务的最终状态。',
        '挂起与恢复要能跨进程重启：长任务的状态写在持久化存储里，不在内存里。',
    ])
    return f


# ------------------------------------------------------- 7 数据存储架构
def fig_data_storage():
    f = Fig(500, '平台的数据存储架构')
    f.band(40, 56, 820, 70, '业务模块 → 数据访问层（Repository · Store · Persistence Adapter）')
    f.row(40, 100, 820, 56, [('关系数据库', 'PostgreSQL · 业务状态与审计'),
                             ('缓存', 'Redis · 热点与临时状态'),
                             ('检索存储', '向量索引 · 文档索引'),
                             ('对象存储', '原始文档 · 技能包 · 制品')])
    for x in (140, 360, 580, 800):
        f.line(x, 156, x, 196, color=C_LINE, sw=1.4, arrow=True)
    rows = [
        ('关系数据库', '工作区 · 伙伴 · 任务 · 流程 · 策略 · 审计 · 用量', C_OK),
        ('缓存', '热点数据 · 运行协调 · 临时会话状态', C_ACCENT),
        ('检索存储', '文档索引 · 向量索引 · 检索元数据', C_ACCENT_D),
        ('对象存储', '原始文档 · 执行产物 · 附件', C_SUB),
    ]
    for i, (t, s, c) in enumerate(rows):
        y = 200 + i * 62
        f.box(40, y, 820, 50, t, s, fill=C_BOX, stroke=C_EDGE, tsize=11, ssize=9)
        f.text(60, y + 30, '一致性：' + ('强一致' if i == 0 else '最终一致'), size=9, anchor='start', fill=c)
    f.note(40, 456, [
        '存储按访问方式分，不按业务分：高频强约束进关系库，模糊检索进检索存储，大文件进对象存储。',
        '任务状态放缓存的后果很直接：重启一次就丢一批在途任务。',
    ])
    return f


# ------------------------------------------------------- 8 统一入口
def fig_gateway():
    f = Fig(430, '统一接口的访问架构')
    for i, (t, sub) in enumerate([('Web 控制台', '人在浏览器里操作'), ('外部业务系统', '程序调用平台接口'),
                                  ('消息渠道', '事件与消息进入')]):
        y = 56 + i * 66
        f.box(40, y, 210, 52, t, sub, fill=C_BOX, stroke=C_EDGE, tsize=11, ssize=9)
        f.line(250, y + 26, 322, 132, color=C_LINE, sw=1.4, arrow=True)
    f.box(330, 100, 290, 64, '统一 API Gateway', '网关 8089 · 接入 · 路由 · 请求管理', fill=C_FILL, stroke=C_ACCENT)
    f.box(330, 200, 290, 56, '平台 API 服务', '身份上下文 · 业务分发 · 策略判定', fill=C_BOX, stroke=C_ACCENT)
    f.line(475, 164, 475, 200, color=C_LINE, sw=1.4, arrow=True)
    f.row(40, 300, 820, 56, [('协作模块', '专家协作 · 任务中心'), ('编排模块', '伙伴 · 流程 · 智能体编排'),
                              ('能力模块', '模型 · 知识 · 技能 · 记忆 · 渠道')], gap=44)
    f.path('M475 256 L 240 300', color=C_LINE, sw=1.4, arrow=True)
    f.path('M475 256 L 450 300', color=C_LINE, sw=1.4, arrow=True)
    f.path('M475 256 L 660 300', color=C_LINE, sw=1.4, arrow=True)
    f.note(40, 380, [
        '统一入口把身份、工作区与追踪标识在一次请求里装配好，后面的模块不再各自拼装。',
        '对外只有一套协议与错误结构；豁免名单（健康检查、登录、分享链接、渠道 webhook）是显式四条。',
    ])
    return f


# ------------------------------------------------------- 9 能力供给与业务消费
def fig_supply_consume():
    f = Fig(500, '能力供给、业务消费与运营反馈')
    f.band(40, 56, 820, 92, '能力供给：生产并发布能力资产')
    for i, t in enumerate(['模型服务', '知识中心', '技能中心', '记忆中心', '消息渠道']):
        f.chip(60 + i * 162, 92, 148, 40, t, size=11, fill=C_BOX, stroke=C_ACCENT)
    f.text(450, 172, '发布与版本引用', size=10, fill=C_ACCENT_D)
    f.path('M450 148 L 450 196', color=C_ACCENT, sw=1.6, arrow=True)
    f.box(330, 200, 240, 60, '数字伙伴', '岗位职责 · 能力装配 · 上岗管理', fill=C_FILL, stroke=C_ACCENT)
    f.path('M450 260 L 450 300', color=C_ACCENT, sw=1.6, arrow=True)
    f.row(40, 304, 820, 58, [('专家协作', '会话与协同'), ('任务中心', '任务态 · 人工介入 · 交付'),
                             ('工作流程', '确定性路径')])
    f.band(40, 392, 820, 78, '运营反馈：证据与度量回到平台')
    f.box(60, 422, 380, 40, '审计中心', '执行证据 · 责任追溯', fill=C_BOX, stroke=C_EDGE, tsize=11)
    f.box(460, 422, 380, 40, '运营总览', '效果评估 · 成本度量', fill=C_BOX, stroke=C_EDGE, tsize=11)
    f.path('M300 362 L 250 422', color=C_SUB, sw=1.2, dash='5 4', arrow=True)
    f.path('M600 362 L 650 422', color=C_SUB, sw=1.2, dash='5 4', arrow=True)
    return f


# ------------------------------------------------------- 10 记忆晋升闭环
def fig_memory_loop():
    f = Fig(430, '记忆向知识资产晋升的治理闭环')
    steps = [('业务协作与任务执行', '产生运行记忆'), ('形成晋升候选', '模型推断与临时结论'),
             ('人工审核与质量验证', '确认可用才进知识'), ('知识资产发布', '成为已发布版本'),
             ('数字伙伴引用新版本', '下次任务用新依据')]
    f.row(40, 70, 820, 60, steps, gap=32, tsize=11, ssize=9)
    f.row_arrows(40, 70, 820, 60, 5, 32)
    f.path('M740 130 L 740 210 L 100 210 L 100 140', color=C_WARN, sw=1.6, arrow=True)
    f.text(430, 200, '唯一一条逆向数据流：记忆 → 候选 → 审核 → 发布 → 引用', size=10, fill=C_WARN)
    f.note(40, 260, [
        '运行记忆里混着模型自己的推断，没有审核就进知识，会以「知识」的名义绕过发布流程。',
        '不设这道闸，错误结论会在下一次会话里被当成依据引用，再产出错误结论。',
    ])
    return f


# ------------------------------------------------------- 11 全过程治理
def fig_governance():
    f = Fig(470, '平台的全过程治理体系')
    doms = [('身份与工作区治理', '身份 · 成员 · 范围'),
            ('能力资产治理', '版本审核 · 发布'),
            ('业务操作治理', '授权 · 策略 · 审批'),
            ('执行过程治理', '受控执行 · 隔离'),
            ('审计与责任治理', '审批证据 · 追溯'),
            ('运营与质量治理', '效果评估 · 成本')]
    f.row(40, 70, 820, 60, doms)
    f.band(40, 170, 820, 78, '治理覆盖请求接入到运营优化的整条链路')
    steps = ['请求接入', '能力发布', '岗位装配', '业务协作', '受控执行', '结果交付', '运营优化']
    for i, s in enumerate(steps):
        f.chip(58 + i * 116, 206, 106, 32, s, size=10, fill=C_BOX, stroke=C_ACCENT)
    f.note(40, 276, [
        '每一层都有硬强制点：越界访问 403、引用未发布版本报错、发布类动作要管理员、职责分离拒绝自批。',
        '沙箱独立部署、解释器白名单、密钥缺失即启动失败——安全边界上的失败方向是拒绝，不是降级。',
        '审计与用量是异步旁路：它不参与当次决策，但保证每一次决策事后可查。',
    ])
    return f


# ------------------------------------------------------- 12 策略判定与人工审批
def fig_approval():
    f = Fig(440, '策略判定与人工审批机制')
    f.box(60, 70, 200, 54, '数字伙伴提出操作请求', '具体任务 · 参数 · 资源范围', fill=C_BOX, stroke=C_EDGE, tsize=11, ssize=9)
    f.box(350, 70, 200, 54, '权限与策略判定', '身份 · 上下文 · 风险等级', fill=C_FILL, stroke=C_ACCENT, tsize=11, ssize=9)
    f.line(260, 97, 350, 97, color=C_LINE, sw=1.6, arrow=True)
    f.box(640, 56, 220, 54, '允许 → 执行', '授权范围内执行', fill='#f2f8f4', stroke=C_OK, tsize=11, ssize=9)
    f.box(640, 132, 220, 54, '审批 → 人工确认', '待审事件推送给人', fill=C_BOX, stroke=C_ACCENT, tsize=11, ssize=9)
    f.box(640, 208, 220, 54, '拒绝 → 终止', '不产生副作用', fill='#fdf3ef', stroke=C_WARN, tsize=11, ssize=9)
    f.path('M550 90 L 640 82', color=C_OK, sw=1.4, arrow=True)
    f.path('M550 100 L 640 158', color=C_ACCENT, sw=1.4, arrow=True)
    f.path('M550 106 L 640 234', color=C_WARN, sw=1.4, arrow=True)
    f.text(596, 74, 'Allow', size=9, fill=C_OK)
    f.text(596, 146, 'Approval', size=9, fill=C_ACCENT_D)
    f.text(596, 222, 'Deny', size=9, fill=C_WARN)
    f.box(60, 288, 800, 54, '执行结果与治理证据记录', '结果 · 制品 · 用量 · 审计事件', fill=C_BOX, stroke=C_EDGE)
    f.path('M750 262 L 750 288', color=C_SUB, sw=1.2, arrow=True)
    f.note(60, 368, [
        '审批覆盖的是一次具体操作：参数、资源或能力版本变了，原批准不再覆盖新动作，须重新判定。',
        '判定结果要留操作主体、工作区、目标资源、策略版本、判定原因、审批信息与判定时间。',
    ])
    return f


# ------------------------------------------------------- 13 审计证据链
def fig_evidence():
    f = Fig(440, '任务全过程的审计证据链')
    f.band(40, 56, 820, 66, '统一关联标识：Task ID · Trace ID · Execution ID')
    steps = [('任务创建', '发起人 · 工作区'), ('数字伙伴与能力版本', '岗位 · 版本引用'),
             ('策略判定记录', '判定 · 原因 · 策略版本'), ('人工审批记录', '审批人 · 时间'),
             ('工具执行记录', '技能 · 参数 · 产物'), ('任务结果与交付', '结果 · 用量 · 引用')]
    f.row(40, 140, 820, 58, steps, gap=32, tsize=11, ssize=9)
    f.row_arrows(40, 140, 820, 58, 6, 32)
    f.note(40, 226, [
        '审计不是记日志：它要能回答谁发起、用了哪个伙伴、引用了哪些版本、谁批准、实际做了什么、结果与消耗各是什么。',
        '每条关键审计事件都挂同一个任务标识与追踪标识，跨模块查一件事不必人工拼时间线。',
    ])
    return f


# ------------------------------------------------------- 14 可观测体系
def fig_observability():
    f = Fig(430, '技术可观测体系与业务运营度量')
    f.box(60, 70, 340, 74, '平台服务与执行运行时', '各服务暴露 /metrics，带 service 标签', fill=C_BOX, stroke=C_EDGE)
    for i, t in enumerate(['Metrics 指标', 'Logs 日志', 'Traces 链路']):
        f.chip(80 + i * 110, 160, 100, 34, t, size=10, fill=C_BOX, stroke=C_ACCENT)
    f.path('M230 148 L 130 160', color=C_LINE, sw=1.2, arrow=True)
    f.path('M230 148 L 240 160', color=C_LINE, sw=1.2, arrow=True)
    f.path('M230 148 L 350 160', color=C_LINE, sw=1.2, arrow=True)
    f.box(480, 70, 360, 74, '统一采集与可观测平台', '企业接入 Prometheus / Grafana 或自有平台', fill=C_FILL, stroke=C_ACCENT)
    f.path('M400 177 L 560 140', color=C_LINE, sw=1.4, arrow=True)
    f.text(480, 172, '上报', size=9, fill=C_ACCENT_D)
    f.row(480, 220, 360, 44, [('运行监控', ''), ('故障告警', ''), ('链路分析', '')])
    f.band(40, 300, 820, 56, '业务侧的实时聚合在平台内部：运营总览的 KPI · 需关注 · 成本卡片')
    f.note(40, 376, ['平台只暴露指标端点，不替企业决定监控栈；业务审计与技术日志相互关联，但不能相互替代。'])
    return f


# ------------------------------------------------------- 15 架构演进路线
def fig_evolution():
    f = Fig(430, '平台架构演进路线：每一步都由业务证据触发')
    stages = [
        ('第一阶段 · 模块化单体', '十六个模块 · 统一入口', '目标：验证业务闭环'),
        ('第二阶段 · 执行面独立', 'Agent · RAG · 沙箱独立', '目标：隔离与按需扩容'),
        ('第三阶段 · 异步与事件', '持久化调度 · 事件总线', '目标：长任务与高并发'),
        ('第四阶段 · 控制面服务化', '拆分任务 · 能力 · 治理', '目标：独立扩展与隔离'),
        ('第五阶段 · 平台化运营', '跨工作区运营 · 资源调度', '目标：规模化运营平台'),
    ]
    f.row(40, 80, 820, 110, stages, gap=36, tsize=11, ssize=9)
    f.row_arrows(40, 80, 820, 110, 5, 36)
    f.note(40, 236, [
        '进入下一阶段的判据不是技术潮流：第二阶段要看到执行负载与控制面明显不同，第四阶段要看到团队边界与发布节奏需要独立。',
        '跳过执行面独立直接服务化，等于在还没验证过形态的时候先付分布式的成本。',
    ])
    return f


FIGS = [
    ('partner-module-deps.svg', fig_module_deps),
    ('partner-control-exec.svg', fig_control_exec),
    ('partner-deploy-topology.svg', fig_deploy),
    ('partner-lifecycle.svg', fig_lifecycle),
    ('partner-asset-release.svg', fig_asset_release),
    ('partner-task-states.svg', fig_task_states),
    ('partner-data-storage.svg', fig_data_storage),
    ('partner-gateway.svg', fig_gateway),
    ('partner-supply-consume.svg', fig_supply_consume),
    ('partner-memory-loop.svg', fig_memory_loop),
    ('partner-governance.svg', fig_governance),
    ('partner-approval.svg', fig_approval),
    ('partner-evidence-chain.svg', fig_evidence),
    ('partner-observability.svg', fig_observability),
    ('partner-evolution.svg', fig_evolution),
]

if __name__ == '__main__':
    warns = []
    for name, fn in FIGS:
        fig = fn()
        save(fig, name)
        warns += fit(fig, name)
    for w in warns:
        print('!', w)
    print('完成：%d 张' % len(FIGS))
