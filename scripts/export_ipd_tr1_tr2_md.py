#!/usr/bin/env python3
"""Export the generated IPD TR1/TR2 Word document to maintainable Markdown."""

from pathlib import Path

from docx import Document
from docx.document import Document as _Document
from docx.table import Table
from docx.text.paragraph import Paragraph
from docx.oxml.table import CT_Tbl
from docx.oxml.text.paragraph import CT_P


ROOT = Path(__file__).resolve().parents[1]
DOCX = ROOT / "docs" / "AI_Patent_Trace_IPD_TR1_TR2_设计评审文档_V1.1.docx"
MARKDOWN = ROOT / "docs" / "AI_Patent_Trace_IPD_TR1_TR2_设计评审文档_V1.1.md"


def iter_blocks(parent):
    if not isinstance(parent, _Document):
        raise TypeError("Only whole-document export is supported")
    for child in parent.element.body.iterchildren():
        if isinstance(child, CT_P):
            yield Paragraph(child, parent)
        elif isinstance(child, CT_Tbl):
            yield Table(child, parent)


def text_of(paragraph):
    text = paragraph.text.strip()
    if text:
        return text
    return "".join(node.text or "" for node in paragraph._p.xpath(".//w:t")).strip()


def escape_cell(text):
    return text.replace("|", "\\|").replace("\n", "<br>").strip()


def table_markdown(table):
    rows = []
    for row in table.rows:
        values = []
        for cell in row.cells:
            values.append(escape_cell("\n".join(p.text.strip() for p in cell.paragraphs if p.text.strip())))
        rows.append(values)
    if not rows:
        return ""
    width = max(len(row) for row in rows)
    rows = [row + [""] * (width - len(row)) for row in rows]
    lines = ["| " + " | ".join(rows[0]) + " |"]
    lines.append("| " + " | ".join(["---"] * width) + " |")
    lines.extend("| " + " | ".join(row) + " |" for row in rows[1:])
    return "\n".join(lines)


def sequence_diagram_mermaid():
    """Return the editable UML sequence diagram used by the Markdown edition."""
    return """```mermaid
sequenceDiagram
    autonumber
    actor OP as 操作人员
    participant WEB as Web 服务
    participant SCN as 扫描编排
    participant SRC as 搜索服务
    participant SUB as 提交 Agent
    participant REV as 复核 Agent
    participant EVD as 证据库

    OP->>WEB: 启动公开扫描并确认 API 费用
    WEB->>SCN: 创建 scan_run 并设置预算上限
    SCN->>SRC: 按目标厂商和 5G 范围检索
    SRC-->>SCN: 返回链接、摘要与正文
    SCN->>SCN: 规范化 URL、计算 SHA-256 并去重
    SCN->>SCN: 本地向量与术语召回候选专利
    SCN->>SUB: 提交候选正文和专利特征进行初筛
    SUB-->>SCN: 返回结构化判断和逐字引文
    SCN->>REV: 独立复核提交 Agent 的候选结果
    REV-->>SCN: 批准、降级或驳回
    SCN->>SCN: 校验产品 ID、专利 ID 和原文引文

    alt 复核批准且程序校验通过
        SCN->>EVD: 冻结正文、链接、哈希和双 Agent 轨迹
        EVD-->>WEB: 返回证据包 ID 和待人工复查状态
    else 复核驳回或程序校验失败
        SCN-->>WEB: 保存驳回原因，不创建证据包
    end

    WEB-->>OP: 返回扫描进度和候选结果
```"""


def export():
    document = Document(DOCX)
    output = [
        "<!--",
        "  AI Patent Trace IPD TR1/TR2 设计评审文档",
        "  Markdown 为工程协作版；DOCX/PDF 为评审发布版。",
        "-->",
        "",
    ]
    picture_index = 0
    pictures = [
        ("AI Patent Trace 系统模块与五步工作流示意图", "assets/ui_map.png"),
        ("AI Patent Trace 资产概览页面与功能模块示意图", "assets/ui_map.png"),
        ("AI Patent Trace 逻辑架构图", "assets/architecture.png"),
        ("专利资产到人工复查的数据流图", "assets/workflow.png"),
        ("公开扫描与双 Agent 复核关键时序图", "assets/feature_sequence.png"),
    ]
    title_seen = False

    for block in iter_blocks(document):
        if isinstance(block, Table):
            output.extend([table_markdown(block), ""])
            continue

        has_picture = bool(block._p.xpath(".//w:drawing"))
        if has_picture:
            if picture_index == 4:
                output.extend([sequence_diagram_mermaid(), ""])
            elif picture_index < len(pictures):
                alt, path = pictures[picture_index]
                output.extend([f"![{alt}]({path})", ""])
            picture_index += 1
            continue

        text = text_of(block)
        if not text:
            continue

        if not title_seen and text.startswith("AI Patent Trace"):
            output.extend(["# AI Patent Trace — IPD TR1/TR2 设计评审文档", ""])
            title_seen = True
            continue
        if text == "需求与概念评审及系统方案与概要设计评审":
            output.extend([
                f"*{text}*",
                "",
                "> 维护说明：本 Markdown 文件是便于 Git 版本管理和协作修改的工程协作版；同目录 DOCX/PDF 为评审发布版，当前三种格式内容一致。",
                "",
            ])
            continue
        if text.startswith("系统入口"):
            output.extend(["系统入口：[访问 AI Patent Trace 正式系统](https://aiworkfordesign.com/)", ""])
            continue

        style = block.style.name if block.style else ""
        if style.startswith("Heading "):
            if output and output[-1] != "":
                output.append("")
            level = int(style.split()[-1])
            output.extend([f"{'#' * (level + 1)} {text}", ""])
        elif style.startswith("List Bullet"):
            indent = "  " if style.endswith("2") else ""
            output.append(f"{indent}- {text}")
        elif style == "Caption":
            output.extend([f"*{text}*", ""])
        else:
            output.extend([text, ""])

    content = "\n".join(output).rstrip() + "\n"
    replacements = {
        "SQLite 加 sqlite vec": "SQLite + `sqlite-vec`",
        "hash ngram v1": "`hash-ngram-v1`",
        "POST api auth login  POST api auth logout": "`POST /api/auth/login`  `POST /api/auth/logout`",
        "GET POST api projects  POST api projects batch": "`GET/POST /api/projects`  `POST /api/projects/batch`",
        "GET api scope  POST PATCH api scope companies": "`GET /api/scope`  `POST/PATCH /api/scope/companies`",
        "GET api monitoring  POST api monitoring runs": "`GET /api/monitoring`  `POST /api/monitoring/runs`",
        "GET PATCH api monitoring items id": "`GET/PATCH /api/monitoring/items/:id`",
        "GET POST api evidence  POST api evidence id attach": "`GET/POST /api/evidence`  `POST /api/evidence/:id/attach`",
        "GET PATCH api review cases id": "`GET/PATCH /api/review/cases/:id`",
        "GET api vector status  POST api vector rebuild": "`GET /api/vector/status`  `POST /api/vector/rebuild`",
        "GET api monitoring archive": "`GET /api/monitoring/archive`",
        "GET POST api settings  POST api settings test": "`GET/POST /api/settings`  `POST /api/settings/test`",
        "opt ai patent trace data": "`/opt/ai-patent-trace/data`",
        "push to server 脚本": "`push-to-server.sh` 脚本",
        "opt ai patent trace backups": "`/opt/ai-patent-trace/backups`",
        "settings 密钥文件": "`settings.json` 密钥文件",
        "settings 文件": "`settings.json` 文件",
        "settings json": "`settings.json`",
    }
    for old, new in replacements.items():
        content = content.replace(old, new)
    MARKDOWN.write_text(content, encoding="utf-8")
    print(MARKDOWN)


if __name__ == "__main__":
    export()
