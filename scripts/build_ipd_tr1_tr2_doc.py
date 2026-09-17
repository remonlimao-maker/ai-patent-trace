from pathlib import Path
from datetime import date
from PIL import Image, ImageDraw, ImageFont
from docx import Document
from docx.shared import Inches, Pt, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT, WD_CELL_VERTICAL_ALIGNMENT
from docx.enum.section import WD_SECTION
from docx.oxml import OxmlElement
from docx.oxml.ns import qn


ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "docs"
ASSETS = OUT / "assets"
OUT.mkdir(exist_ok=True)
ASSETS.mkdir(exist_ok=True)
DOCX_PATH = OUT / "AI_Patent_Trace_IPD_TR1_TR2_设计评审文档_V1.1.docx"

# Keep the project-wide Chinese typography requirement in the Word artifact.
# The PDF renderer uses a fontconfig alias to a local CJK sans-serif when the
# proprietary Microsoft YaHei font is unavailable on the build machine.
DOC_FONT = "Microsoft YaHei"

NAVY = "17223B"
BLUE = "284B7A"
LIGHT_BLUE = "EAF1F8"
PALE = "F5F7FA"
GRAY = "D9D9D9"
MID = "687386"
BLACK = "000000"
WHITE = "FFFFFF"
ORANGE = "C8762B"
GREEN = "3C7D68"
RED = "A6504A"


def font_path():
    candidates = [
        "/System/Library/Fonts/PingFang.ttc",
        "/System/Library/Fonts/STHeiti Medium.ttc",
        "/Library/Fonts/Microsoft Yahei.ttf",
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ]
    for candidate in candidates:
        if Path(candidate).exists():
            return candidate
    return None


FONT_PATH = font_path()


def pil_font(size, bold=False):
    if FONT_PATH:
        try:
            return ImageFont.truetype(FONT_PATH, size=size, index=0)
        except Exception:
            return ImageFont.truetype(FONT_PATH, size=size)
    return ImageFont.load_default()


def rounded(draw, xy, fill, outline=None, radius=20, width=2):
    draw.rounded_rectangle(xy, radius=radius, fill=fill, outline=outline, width=width)


def centered(draw, xy, text, font, fill, anchor="mm"):
    draw.text(xy, text, font=font, fill=fill, anchor=anchor, align="center")


def arrow(draw, start, end, color=(77, 96, 126), width=5):
    draw.line([start, end], fill=color, width=width)
    x2, y2 = end
    draw.polygon([(x2, y2), (x2 - 18, y2 - 10), (x2 - 18, y2 + 10)], fill=color)


def make_architecture(path):
    img = Image.new("RGB", (1800, 1040), "white")
    d = ImageDraw.Draw(img)
    title = pil_font(48)
    label = pil_font(30)
    small = pil_font(24)
    centered(d, (900, 58), "AI Patent Trace 逻辑架构", title, (23, 34, 59))
    layers = [
        ("访问层", "团队登录页  工作区  文件下载", (234, 241, 248)),
        ("应用层", "专利资产  监测范围  公开扫描  证据复查  目标管线", (244, 246, 250)),
        ("智能编排层", "本地候选召回  提交 Agent  复核 Agent  程序化证据门禁", (234, 241, 248)),
        ("数据层", "SQLite 事实库  sqlite vec 向量索引  原始文件  按专利归档", (244, 246, 250)),
        ("运行层", "Node.js 服务  Docker Compose  Caddy HTTPS  腾讯云新加坡节点", (234, 241, 248)),
    ]
    y = 135
    for name, detail, fill in layers:
        rounded(d, (120, y, 1375, y + 135), fill, (199, 209, 222), 18, 2)
        rounded(d, (150, y + 29, 360, y + 106), (23, 34, 59), radius=12)
        centered(d, (255, y + 68), name, label, "white")
        d.text((405, y + 52), detail, font=small, fill=(53, 65, 86))
        y += 165
    rounded(d, (1460, 205, 1720, 415), (249, 244, 231), (226, 197, 137), 18, 2)
    centered(d, (1590, 255), "搜索服务", label, (92, 72, 35))
    centered(d, (1590, 325), "Tavily", title, (126, 91, 35))
    centered(d, (1590, 377), "检索与正文提取", small, (92, 72, 35))
    rounded(d, (1460, 480, 1720, 730), (237, 242, 252), (163, 181, 214), 18, 2)
    centered(d, (1590, 530), "模型服务", label, (42, 65, 105))
    centered(d, (1590, 602), "DeepSeek", title, (40, 75, 122))
    centered(d, (1590, 656), "可扩展 OpenAI Kimi", small, (42, 65, 105))
    d.line([(1375, 367), (1460, 310)], fill=(119, 128, 147), width=4)
    d.line([(1375, 532), (1460, 600)], fill=(119, 128, 147), width=4)
    centered(d, (900, 985), "外部服务仅接收完成当前任务所需的检索词或候选文本  API 密钥保留在服务器", small, (92, 101, 119))
    img.save(path, quality=95)


def make_workflow(path):
    img = Image.new("RGB", (1900, 720), "white")
    d = ImageDraw.Draw(img)
    title = pil_font(45)
    label = pil_font(27)
    small = pil_font(21)
    centered(d, (950, 52), "从专利资产到人工复查的主数据流", title, (23, 34, 59))
    boxes = [
        ("公司专利资产", "PDF  XLSX  TXT", (232, 239, 249)),
        ("结构化与向量索引", "权利要求  特征  384 维", (240, 244, 249)),
        ("公开资料发现", "目标厂商优先  行业补充", (249, 244, 231)),
        ("候选专利召回", "向量相似度加术语信号", (232, 239, 249)),
        ("双 Agent 门禁", "提交者初筛  复核者审核", (239, 235, 251)),
        ("可疑证据包", "正文  链接  哈希  引文", (232, 245, 240)),
        ("具名人工复查", "技术判断与法律结论", (247, 238, 237)),
    ]
    x, y, w, h, gap = 50, 195, 225, 220, 38
    for i, (name, detail, fill) in enumerate(boxes):
        rounded(d, (x, y, x + w, y + h), fill, (190, 201, 217), 17, 2)
        centered(d, (x + w / 2, y + 72), f"{i + 1:02d}", title, (44, 75, 118))
        centered(d, (x + w / 2, y + 130), name, label, (34, 43, 63))
        centered(d, (x + w / 2, y + 178), detail, small, (92, 101, 119))
        if i < len(boxes) - 1:
            arrow(d, (x + w + 5, y + h / 2), (x + w + gap - 8, y + h / 2))
        x += w + gap
    rounded(d, (260, 500, 1640, 630), (249, 250, 252), (215, 219, 228), 16, 2)
    centered(d, (950, 540), "硬门禁", label, (23, 34, 59))
    centered(d, (950, 588), "5G 范围核验  厂商身份核验  原文引文逐字核验  复核 Agent 批准  人工最终判断", small, (72, 82, 101))
    img.save(path, quality=95)


def make_feature_sequence(path):
    img = Image.new("RGB", (1900, 1160), "white")
    d = ImageDraw.Draw(img)
    title = pil_font(43)
    label = pil_font(26)
    small = pil_font(20)
    centered(d, (950, 52), "公开扫描与双 Agent 复核关键时序", title, (23, 34, 59))
    actors = [
        ("操作人员", 145),
        ("Web 服务", 445),
        ("扫描编排", 745),
        ("搜索服务", 1045),
        ("双 Agent", 1345),
        ("证据库", 1645),
    ]
    for name, x in actors:
        rounded(d, (x - 105, 105, x + 105, 175), (23, 34, 59), radius=11)
        centered(d, (x, 140), name, label, "white")
        d.line([(x, 175), (x, 1085)], fill=(194, 202, 215), width=3)

    messages = [
        (145, 445, "启动扫描  确认 API 费用", 230),
        (445, 745, "创建 scan run 与预算上限", 325),
        (745, 1045, "按目标厂商和 5G 范围检索", 420),
        (1045, 745, "返回链接  摘要与正文", 515),
        (745, 745, "URL 与 SHA 256 去重  本地候选召回", 610),
        (745, 1345, "提交 Agent 初筛", 705),
        (1345, 745, "结构化结果与逐字引文", 800),
        (745, 1345, "复核 Agent 独立审核", 895),
        (1345, 745, "批准  降级或驳回", 990),
        (745, 1645, "通过门禁后冻结证据包", 1060),
    ]
    for start_x, end_x, text, y in messages:
        if start_x == end_x:
            rounded(d, (start_x - 255, y - 30, start_x + 255, y + 30), (245, 247, 250), (205, 212, 222), 10, 2)
            centered(d, (start_x, y), text, small, (53, 65, 86))
            continue
        direction = 1 if end_x > start_x else -1
        line_start = (start_x + 12 * direction, y)
        line_end = (end_x - 18 * direction, y)
        d.line([line_start, line_end], fill=(73, 91, 120), width=4)
        if direction > 0:
            d.polygon([(line_end[0], y), (line_end[0] - 16, y - 9), (line_end[0] - 16, y + 9)], fill=(73, 91, 120))
        else:
            d.polygon([(line_end[0], y), (line_end[0] + 16, y - 9), (line_end[0] + 16, y + 9)], fill=(73, 91, 120))
        centered(d, ((start_x + end_x) / 2, y - 22), text, small, (53, 65, 86))
    img.save(path, quality=95)


def make_ui_map(path):
    img = Image.new("RGB", (1800, 980), (245, 246, 249))
    d = ImageDraw.Draw(img)
    title = pil_font(44)
    label = pil_font(28)
    small = pil_font(21)
    rounded(d, (50, 50, 1750, 930), "white", (211, 215, 225), 24, 2)
    rounded(d, (50, 50, 390, 930), (23, 18, 52), radius=24)
    centered(d, (220, 115), "AI PATENT TRACE", label, "white")
    modules = ["资产概览", "专利资产库", "监测范围", "公开扫描", "证据复查", "待核实线索", "目标管线", "权利要求", "证据比对", "执行记录"]
    y = 185
    for i, module in enumerate(modules):
        if i == 0:
            rounded(d, (85, y - 24, 355, y + 30), (46, 39, 83), radius=10)
        d.text((112, y - 8), f"{i + 1:02d}   {module}", font=small, fill=(225, 222, 241) if i == 0 else (167, 162, 191))
        y += 62
    d.text((460, 92), "资产概览", font=title, fill=(30, 35, 55))
    d.text((460, 148), "以公司专利资产为基线  从公开资料发现可复核线索", font=small, fill=(107, 113, 131))
    cards = [("公司专利", "7 件", (234, 241, 248)), ("外部资料", "1 份", (244, 240, 250)), ("公开扫描", "9 条", (249, 244, 231))]
    x = 460
    for name, value, fill in cards:
        rounded(d, (x, 220, x + 365, 380), fill, (218, 221, 229), 15, 2)
        d.text((x + 28, 250), name, font=small, fill=(93, 100, 120))
        d.text((x + 28, 300), value, font=title, fill=(34, 40, 62))
        x += 405
    rounded(d, (460, 430, 1648, 820), (248, 249, 251), (218, 221, 229), 16, 2)
    d.text((500, 470), "系统工作流", font=label, fill=(35, 42, 65))
    flow = ["专利批量导入", "目标厂商配置", "双 Agent 扫描", "证据包复查", "结果归档下载"]
    x = 500
    for i, item in enumerate(flow):
        rounded(d, (x, 560, x + 190, 685), (255, 255, 255), (202, 208, 220), 13, 2)
        centered(d, (x + 95, 595), f"0{i + 1}", label, (79, 86, 120))
        centered(d, (x + 95, 647), item, small, (54, 62, 83))
        if i < len(flow) - 1:
            arrow(d, (x + 195, 622), (x + 235, 622), width=4)
        x += 230
    d.text((500, 748), "界面采用统一团队登录  所有登录成员拥有相同完整权限  运行外部 API 前显示费用提醒", font=small, fill=(100, 106, 123))
    img.save(path, quality=95)


def set_cell_shading(cell, fill):
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = tc_pr.find(qn("w:shd"))
    if shd is None:
        shd = OxmlElement("w:shd")
        tc_pr.append(shd)
    shd.set(qn("w:fill"), fill)


def set_cell_margins(cell, top=120, start=140, bottom=120, end=140):
    tc = cell._tc
    tc_pr = tc.get_or_add_tcPr()
    tc_mar = tc_pr.first_child_found_in("w:tcMar")
    if tc_mar is None:
        tc_mar = OxmlElement("w:tcMar")
        tc_pr.append(tc_mar)
    for margin, value in (("top", top), ("start", start), ("bottom", bottom), ("end", end)):
        node = tc_mar.find(qn(f"w:{margin}"))
        if node is None:
            node = OxmlElement(f"w:{margin}")
            tc_mar.append(node)
        node.set(qn("w:w"), str(value))
        node.set(qn("w:type"), "dxa")


def set_table_borders(table, color=GRAY, size=6):
    tbl_pr = table._tbl.tblPr
    borders = tbl_pr.first_child_found_in("w:tblBorders")
    if borders is None:
        borders = OxmlElement("w:tblBorders")
        tbl_pr.append(borders)
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        tag = borders.find(qn(f"w:{edge}"))
        if tag is None:
            tag = OxmlElement(f"w:{edge}")
            borders.append(tag)
        tag.set(qn("w:val"), "single")
        tag.set(qn("w:sz"), str(size))
        tag.set(qn("w:color"), color)


def repeat_header(row):
    tr_pr = row._tr.get_or_add_trPr()
    tbl_header = OxmlElement("w:tblHeader")
    tbl_header.set(qn("w:val"), "true")
    tr_pr.append(tbl_header)


def keep_row_together(row):
    tr_pr = row._tr.get_or_add_trPr()
    cant_split = OxmlElement("w:cantSplit")
    tr_pr.append(cant_split)


def set_keep(paragraph, next_=False):
    p_pr = paragraph._p.get_or_add_pPr()
    keep = OxmlElement("w:keepNext" if next_ else "w:keepLines")
    p_pr.append(keep)


def set_repeat_table_layout(table, widths=None):
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    set_table_borders(table)
    repeat_header(table.rows[0])
    if widths:
        twips = [int(round(width * 1440)) for width in widths]
        total_twips = sum(twips)
        tbl_pr = table._tbl.tblPr
        tbl_w = tbl_pr.find(qn("w:tblW"))
        if tbl_w is None:
            tbl_w = OxmlElement("w:tblW")
            tbl_pr.append(tbl_w)
        tbl_w.set(qn("w:w"), str(total_twips))
        tbl_w.set(qn("w:type"), "dxa")
        tbl_ind = tbl_pr.find(qn("w:tblInd"))
        if tbl_ind is None:
            tbl_ind = OxmlElement("w:tblInd")
            tbl_pr.append(tbl_ind)
        # Match the visible border to the body-text start after the cell inset.
        tbl_ind.set(qn("w:w"), "140")
        tbl_ind.set(qn("w:type"), "dxa")
        for grid_col, width_twips in zip(table._tbl.tblGrid.gridCol_lst, twips):
            grid_col.set(qn("w:w"), str(width_twips))
        for row in table.rows:
            for idx, width_twips in enumerate(twips):
                cell = row.cells[idx]
                cell.width = Inches(widths[idx])
                tc_w = cell._tc.get_or_add_tcPr().find(qn("w:tcW"))
                tc_w.set(qn("w:w"), str(width_twips))
                tc_w.set(qn("w:type"), "dxa")
    for row_idx, row in enumerate(table.rows):
        keep_row_together(row)
        for cell in row.cells:
            cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
            set_cell_margins(cell)
            if row_idx == 0:
                set_cell_shading(cell, NAVY)
                for para in cell.paragraphs:
                    for run in para.runs:
                        run.font.color.rgb = RGBColor.from_string(WHITE)
                        run.font.bold = True
            elif row_idx % 2 == 0:
                set_cell_shading(cell, PALE)


def add_table(doc, headers, rows, widths=None, font_size=9.2):
    table = doc.add_table(rows=1, cols=len(headers))
    table.style = "Table Grid"
    for i, value in enumerate(headers):
        p = table.rows[0].cells[i].paragraphs[0]
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.add_run(str(value))
    for row in rows:
        cells = table.add_row().cells
        for i, value in enumerate(row):
            p = cells[i].paragraphs[0]
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER if len(str(value)) < 18 else WD_ALIGN_PARAGRAPH.LEFT
            run = p.add_run(str(value))
            run.font.size = Pt(font_size)
    set_repeat_table_layout(table, widths)
    doc.add_paragraph().paragraph_format.space_after = Pt(0)
    return table


def set_font(run, name=DOC_FONT, size=None, bold=None, color=None):
    run.font.name = name
    run._element.rPr.rFonts.set(qn("w:eastAsia"), name)
    if size is not None:
        run.font.size = Pt(size)
    if bold is not None:
        run.font.bold = bold
    if color:
        run.font.color.rgb = RGBColor.from_string(color)


def add_body(doc, text, bold_lead=None):
    p = doc.add_paragraph()
    p.style = doc.styles["Normal"]
    if bold_lead and text.startswith(bold_lead):
        lead = p.add_run(bold_lead)
        lead.bold = True
        p.add_run(text[len(bold_lead):])
    else:
        p.add_run(text)
    set_keep(p)
    return p


def add_bullets(doc, items, level=0):
    for item in items:
        p = doc.add_paragraph(style="List Bullet" if level == 0 else "List Bullet 2")
        p.add_run(item)
        set_keep(p)


def add_numbered(doc, items):
    for number, item in enumerate(items, start=1):
        p = doc.add_paragraph(style="Normal")
        p.paragraph_format.left_indent = Inches(0.32)
        p.paragraph_format.first_line_indent = Inches(-0.24)
        p.add_run(f"{number}.  {item}")
        set_keep(p)


def add_caption(doc, text):
    p = doc.add_paragraph(text)
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.style = doc.styles["Caption"]
    set_keep(p, next_=False)
    return p


def set_last_picture_alt(doc, text):
    """Attach accessible title/description to the most recently added image."""
    doc_pr = doc.inline_shapes[-1]._inline.docPr
    doc_pr.set("title", text)
    doc_pr.set("descr", text)


def page_break(doc):
    doc.add_page_break()


def add_page_number(paragraph):
    run = paragraph.add_run()
    fld_char1 = OxmlElement("w:fldChar")
    fld_char1.set(qn("w:fldCharType"), "begin")
    instr_text = OxmlElement("w:instrText")
    instr_text.set(qn("xml:space"), "preserve")
    instr_text.text = " PAGE "
    fld_char2 = OxmlElement("w:fldChar")
    fld_char2.set(qn("w:fldCharType"), "end")
    run._r.append(fld_char1)
    run._r.append(instr_text)
    run._r.append(fld_char2)


def hyperlink(paragraph, text, url):
    part = paragraph.part
    rel_id = part.relate_to(url, "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink", is_external=True)
    link = OxmlElement("w:hyperlink")
    link.set(qn("r:id"), rel_id)
    run = OxmlElement("w:r")
    r_pr = OxmlElement("w:rPr")
    color = OxmlElement("w:color")
    color.set(qn("w:val"), BLUE)
    underline = OxmlElement("w:u")
    underline.set(qn("w:val"), "single")
    r_pr.append(color)
    r_pr.append(underline)
    run.append(r_pr)
    text_node = OxmlElement("w:t")
    text_node.text = text
    run.append(text_node)
    link.append(run)
    paragraph._p.append(link)


def configure_document(doc):
    section = doc.sections[0]
    section.page_width = Inches(8.5)
    section.page_height = Inches(11)
    section.top_margin = Inches(0.72)
    section.bottom_margin = Inches(0.72)
    section.left_margin = Inches(0.78)
    section.right_margin = Inches(0.78)
    styles = doc.styles
    normal = styles["Normal"]
    normal.font.name = DOC_FONT
    normal._element.rPr.rFonts.set(qn("w:eastAsia"), DOC_FONT)
    normal.font.size = Pt(10.5)
    normal.font.color.rgb = RGBColor.from_string("2F3542")
    normal.paragraph_format.line_spacing = 1.32
    normal.paragraph_format.space_after = Pt(6)
    for style_name, size, before, after in (("Title", 27, 0, 18), ("Heading 1", 18, 18, 9), ("Heading 2", 14, 14, 7), ("Heading 3", 11.5, 10, 5)):
        style = styles[style_name]
        style.font.name = DOC_FONT
        style._element.rPr.rFonts.set(qn("w:eastAsia"), DOC_FONT)
        style.font.size = Pt(size)
        style.font.bold = True
        style.font.color.rgb = RGBColor.from_string(BLACK)
        style.paragraph_format.space_before = Pt(before)
        style.paragraph_format.space_after = Pt(after)
        style.paragraph_format.keep_with_next = True
    styles["Title"].paragraph_format.alignment = WD_ALIGN_PARAGRAPH.CENTER
    title_ppr = styles["Title"].element.get_or_add_pPr()
    title_border = title_ppr.find(qn("w:pBdr"))
    if title_border is not None:
        title_ppr.remove(title_border)
    styles["Caption"].font.name = DOC_FONT
    styles["Caption"]._element.rPr.rFonts.set(qn("w:eastAsia"), DOC_FONT)
    styles["Caption"].font.size = Pt(9)
    styles["Caption"].font.color.rgb = RGBColor.from_string(MID)
    for style_name in ("List Bullet", "List Bullet 2", "List Number"):
        styles[style_name].font.name = DOC_FONT
        styles[style_name]._element.rPr.rFonts.set(qn("w:eastAsia"), DOC_FONT)
        styles[style_name].font.size = Pt(10.5)
    header = section.header.paragraphs[0]
    header.text = "AI Patent Trace   IPD TR1 TR2 设计评审文档"
    header.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    for run in header.runs:
        set_font(run, size=8.5, color=MID)
    footer = section.footer.paragraphs[0]
    footer.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = footer.add_run("内部评审资料   V1.1   第 ")
    set_font(r, size=8.5, color=MID)
    add_page_number(footer)
    r = footer.add_run(" 页")
    set_font(r, size=8.5, color=MID)


def build_document():
    architecture = ASSETS / "architecture.png"
    workflow = ASSETS / "workflow.png"
    ui_map = ASSETS / "ui_map.png"
    feature_sequence = ASSETS / "feature_sequence.png"
    make_architecture(architecture)
    make_workflow(workflow)
    make_ui_map(ui_map)
    make_feature_sequence(feature_sequence)

    doc = Document()
    configure_document(doc)

    p = doc.add_paragraph()
    p.style = doc.styles["Title"]
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_after = Pt(10)
    title_run = p.add_run("AI Patent Trace\nIPD TR1 TR2 设计评审文档")
    set_font(title_run, size=24, bold=True, color=BLACK)
    subtitle = doc.add_paragraph("架构和 DFX 需求评审及系统和特性设计评审")
    subtitle.alignment = WD_ALIGN_PARAGRAPH.CENTER
    for run in subtitle.runs:
        set_font(run, size=12.5, color=MID)
    doc.add_picture(str(ui_map), width=Inches(5.8))
    set_last_picture_alt(doc, "AI Patent Trace 系统模块与五步工作流示意图")
    doc.paragraphs[-1].alignment = WD_ALIGN_PARAGRAPH.CENTER
    meta = add_table(doc, ["文档属性", "内容"], [
        ["文档版本", "V1.1"],
        ["对应系统版本", "AI Patent Trace v1.4.1"],
        ["文档状态", "IPD 技术评审稿"],
        ["编制日期", "2026 年 9 月 15 日"],
        ["适用对象", "研发  专利  法务  信息安全  运维  产品管理"],
        ["保密级别", "内部资料"],
    ], widths=[1.55, 4.85], font_size=9.5)
    for row in meta.rows:
        row.cells[0].paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.CENTER
    page_break(doc)

    doc.add_heading("文档结论", level=1)
    add_body(doc, "本文件将 AI Patent Trace 作为企业内部专利线索发现产品进行评审。当前原型已经完成专利批量导入、目标厂商维护、5G 与 5G Advanced 公开资料扫描、本地候选召回、双 Agent 门禁、证据包留存、人工复查、归档下载、团队登录和云端 HTTPS 部署。系统用于形成可追溯的调查线索，不自动给出侵权法律结论。")
    add_body(doc, "建议结论为 TR1 通过，TR2 带条件通过并进入受控试点。TR1 已形成架构、场景和 DFX 需求基线。TR2 已形成系统与特性设计、SR/AR 分解、接口和 DFX 设计，但仍需完成接口字段级规格、LLT 覆盖映射、数据分级、恢复演练、访问审计和第三方模型数据合规确认。")
    add_table(doc, ["评审关口", "评审对象", "建议结论", "主要依据", "放行条件"], [
        ["TR1", "架构设计与 DFX 需求", "建议通过", "模块边界  场景  隔离约束和 DFX 需求已定义", "确认交付件清单和试点责任人"],
        ["TR2", "系统与特性设计", "建议带条件通过", "SR/AR 已分解  核心接口和时序已定义  54 项测试通过", "完成字段级接口  LLT  安全合规和灾备整改"],
    ], widths=[0.65, 1.1, 1.05, 2.35, 1.35])

    doc.add_heading("文档目的和评审口径", level=1)
    add_body(doc, "本文用于支持 IPD 技术评审会议。本文按项目参考口径编制：TR1 交付架构设计、DFX 需求说明和场景设计；TR2 交付系统与特性设计、SR/AR 分解分配、0 层和组件接口、DFX 设计、影响分析与产品差异分析。具体清单仍应以项目质量计划或系统工程师指定的文档列表为准。")
    add_body(doc, "文档依据是当前工程代码、README、部署脚本和 2026 年 9 月 15 日的自动化测试结果。涉及节省工时、召回率、准确率和商业收益的数字尚无真实试点数据，因此本文把这些内容列为试点指标，不作为已实现收益。")

    doc.add_heading("文档结构", level=2)
    add_numbered(doc, [
        "系统概览说明产品定位、用户、主流程和当前实现状态。",
        "TR1 评审给出架构、场景、隔离约束、系统需求和 DFX 需求基线。",
        "TR2 评审给出系统与特性设计、SR/AR 分解、接口、DFX 设计和影响分析。",
        "后续计划列出试点前必须完成的工作与评审签署项。",
    ])
    page_break(doc)

    doc.add_heading("系统概览", level=1)
    doc.add_heading("产品定位", level=2)
    add_body(doc, "AI Patent Trace 是专利资产驱动的公开证据调查工作台。公司专利构成知识基线，其他厂商的产品说明书、拆解报告、技术白皮书、认证材料和工程博客构成外部输入。系统先用本地向量与术语方法召回候选专利，再用两个隔离的模型请求完成提交和复核，最后由人类专家判断是否继续调查以及能否形成法律意见。")
    add_body(doc, "首个领域范围固定为无线通信 5G 与 5G Advanced。系统优先扫描已配置目标厂商的官网和产品资料，行业公开来源仅作补充。该范围减少与专利主题无关的搜索结果，也控制模型与搜索接口费用。")

    doc.add_heading("用户和职责", level=2)
    add_table(doc, ["角色", "主要任务", "系统权限", "责任边界"], [
        ["专利工程师", "导入专利  核对权利要求  复查候选", "完整工作区", "确认技术特征和证据定位"],
        ["技术专家", "核对产品实现和版本", "完整工作区", "判断技术事实 不替代法律意见"],
        ["专利代理师或律师", "审查权利范围和法律状态", "完整工作区", "形成具名人工意见"],
        ["产品管理员", "维护目标厂商  扫描策略和模型路由", "完整工作区", "控制范围  成本和数据质量"],
        ["运维与安全", "部署  备份  密钥和访问控制", "服务器侧", "保证可用性和安全基线"],
    ], widths=[1.1, 2.0, 1.25, 2.15])

    doc.add_heading("系统页面和模块", level=2)
    doc.add_picture(str(ui_map), width=Inches(5.2))
    set_last_picture_alt(doc, "AI Patent Trace 资产概览页面与功能模块示意图")
    doc.paragraphs[-1].alignment = WD_ALIGN_PARAGRAPH.CENTER
    add_caption(doc, "图 1 系统界面模块示意  当前正式入口为 https://aiworkfordesign.com")
    add_body(doc, "团队成员使用统一账号登录同一个工作区。侧栏覆盖资产、范围、扫描、证据、目标和执行记录。所有登录成员当前拥有相同权限；每次启动双 Agent 或联网搜索前，界面会再次提示可能消耗 API 额度。")

    doc.add_heading("当前实现基线", level=2)
    add_table(doc, ["项目", "当前状态", "证据"], [
        ["系统版本", "v1.4.1", "登录页  字体规范  团队会话和完整工作区已部署"],
        ["部署", "已上线", "腾讯云新加坡 Ubuntu 24.04  Docker Compose  Caddy HTTPS"],
        ["正式域名", "可访问", "https://aiworkfordesign.com"],
        ["模型与搜索", "可配置", "DeepSeek 为当前主模型  可扩展 OpenAI Kimi 和兼容接口  Tavily 执行搜索与提取"],
        ["数据存储", "已实现", "SQLite 事实库  sqlite vec 向量索引  原始文件和按专利归档目录"],
        ["验证", "54 项通过", "2026 年 9 月 15 日执行完整自动化测试  无失败项"],
    ], widths=[1.05, 1.0, 4.45])
    doc.add_heading("TR1 架构设计和 DFX 需求评审", level=1)
    doc.add_heading("TR1 交付件基线", level=2)
    add_table(doc, ["交付件", "本文件对应内容", "评审重点"], [
        ["架构设计和系统分析", "产品定位  逻辑架构  模块边界  外部依赖和接口约束", "架构能否支持核心场景  约束是否可执行"],
        ["DFX 需求说明书", "可靠性  可用性  安全性  隐私  韧性  成本  可维护性", "每项需求是否有标识  验收方法和责任边界"],
        ["场景设计", "资产导入  目标维护  公开扫描  双 Agent  复查和归档", "正常  异常和回退流程是否完整"],
        ["隔离设计和用户接口", "外部调用隔离  工作区隔离  权限边界和费用提示", "多形态或定制是否通过配置隔离  页面输入输出是否明确"],
    ], widths=[1.45, 3.0, 2.05])

    doc.add_heading("架构设计", level=2)
    doc.add_picture(str(architecture), width=Inches(6.55))
    set_last_picture_alt(doc, "AI Patent Trace 访问层、应用层、智能编排层、数据层和运行层逻辑架构图")
    doc.paragraphs[-1].alignment = WD_ALIGN_PARAGRAPH.CENTER
    add_caption(doc, "图 2 TR1 逻辑架构和系统边界")
    add_body(doc, "浏览器通过 Caddy HTTPS 入口访问 Node.js 服务。资产、范围、扫描、证据和复查组成应用层；本地召回、提交 Agent、复核 Agent 和程序校验组成智能编排层；SQLite、sqlite vec、原始文件和证据归档组成数据层。Tavily 和模型服务位于系统边界之外，可通过适配器替换。")
    add_table(doc, ["模块边界", "职责", "主要约束"], [
        ["访问与认证", "登录  会话  页面和下载", "未认证请求不能访问工作区  写操作校验来源和令牌"],
        ["资产与范围", "专利主数据  目标厂商和产品线", "导入不自动调用外部模型  事实数据不能被派生结果覆盖"],
        ["扫描与智能编排", "检索  提取  去重  召回和双 Agent", "限定 5G 范围  查询预算  引文逐字校验"],
        ["证据与复查", "冻结正文  版本  模型轨迹和人工意见", "模型不能写入人工法律结论  历史版本不可覆盖"],
        ["运行与外部依赖", "HTTPS  容器  备份  搜索和模型适配", "密钥仅服务器保存  外部故障不得破坏事实数据"],
    ], widths=[1.35, 2.2, 2.95])

    doc.add_heading("业务问题", level=2)
    add_body(doc, "专利团队通常需要在大量公开材料中寻找与公司权利要求相关的产品实现线索。材料分散在厂商网站、产品手册、白皮书、认证报告、拆解机构和专家博客中。人工逐份阅读成本高，且来源链接、版本、原文定位和判断过程容易分离，后续难以复查。")
    add_body(doc, "本产品把专利资产、外部资料、候选匹配、模型意见和人工复查放入同一条可追溯链路。目标不是自动确定侵权，而是减少无关材料、保存原始证据并把值得专家审查的候选排在前面。")

    doc.add_heading("需求范围", level=2)
    add_table(doc, ["范围内", "范围外"], [
        ["公司专利文本和 Excel 清单导入", "自动确认专利有效性或权属"],
        ["5G 与 5G Advanced 公开资料发现", "绕过登录  付费墙  反爬限制或访问控制"],
        ["目标厂商官网和产品资料优先扫描", "对全部行业和技术领域进行无限制爬取"],
        ["本地候选召回和双 Agent 审查", "用模型直接作出侵权法律结论"],
        ["正文  链接  哈希  模型轨迹和人工意见留存", "替代律师  专利代理师或技术专家的最终判断"],
        ["扫描归档下载和云端协作", "自动发函  提起诉讼或对外发布指控"],
    ], widths=[3.25, 3.25])

    doc.add_heading("核心使用场景", level=2)
    add_numbered(doc, [
        "资产管理员批量导入 XLSX 或一批专利文件，系统生成可编辑预览并检查重复。",
        "专利工程师核对权利要求原文、从属关系、技术特征和法律状态。",
        "产品管理员设置目标公司正式名称、别名、网站、市场、产品线和优先级。",
        "系统按周期或人工触发搜索公开资料，提取正文并按 URL 与正文哈希去重。",
        "本地向量与术语检索召回候选专利，两个 Agent 分别提交和复核候选。",
        "通过门禁的资料形成证据包，具名专家复查后决定补证、排除、继续调查或提交法律审查。",
        "团队按专利查看归档目录，下载扫描资料包用于离线复核和备份。",
    ])

    doc.add_heading("场景和隔离设计", level=2)
    add_table(doc, ["场景", "主流程", "异常或回退", "隔离要求"], [
        ["SC 01 专利导入", "上传 XLSX 或专利文件  预览  校验  入库  建索引", "重复或缺少专利号时阻断并返回行级错误", "导入阶段不调用搜索或模型服务"],
        ["SC 02 目标配置", "维护正式名称  别名  官网  产品线和优先级", "名称冲突时拒绝  停用后保留历史", "厂商差异保存在配置和数据中  不复制业务代码"],
        ["SC 03 公开扫描", "确认费用  生成有限查询  搜索  提取  去重和过滤", "外部超时可取消  已保存结果不回滚", "每轮查询  提取和模型调用都有独立上限"],
        ["SC 04 双 Agent", "本地召回  提交 Agent 初筛  复核 Agent 审核  程序校验", "复核拒绝或引文无效时不生成证据包", "两个请求隔离  角色和结果分别记录"],
        ["SC 05 人工复查", "核对型号  版本  引文和权利要求  保存具名意见", "可补证  延后  排除或升级法务", "模型字段与人工字段分区  模型不能覆盖人工结论"],
        ["SC 06 归档下载", "按候选专利生成目录和压缩包", "归档失败不删除数据库记录  可重建", "下载需要有效会话  归档与运行数据关联"],
    ], widths=[1.15, 2.15, 1.75, 1.45], font_size=8.5)
    add_body(doc, "当前产品是单工作区形态，厂商和模型差异通过配置隔离。统一团队账号满足小范围试点，但不能隔离成员权限或识别真实操作者。正式使用前必须用个人账号、角色权限和操作日志替代统一账号。")

    doc.add_heading("系统需求 SR 基线", level=2)
    functional_rows = [
        ["SR 01", "专利资产导入", "P0", "支持 XLSX PDF TXT Markdown  单批 XLSX 最多 200 件  其他文件最多 20 份  显示预览和重复提示"],
        ["SR 02", "专利知识建模", "P0", "保存权利要求原文  从属关系  技术特征  人工核对状态和法律状态"],
        ["SR 03", "向量索引", "P0", "为专利原文和特征建立 384 维本地索引  支持重建和状态查看"],
        ["SR 04", "目标厂商范围", "P0", "维护正式名称  别名  官网  市场  产品线  优先级和启停状态"],
        ["SR 05", "公开资料扫描", "P0", "优先扫描目标厂商产品文档  支持 6 小时至 1 周周期和人工立即运行"],
        ["SR 06", "质量过滤", "P0", "过滤非 5G 内容  无法核验厂商资料  社交视频论坛和低质量聚合来源"],
        ["SR 07", "双 Agent 门禁", "P0", "提交者和复核者使用两个隔离请求  复核者可以批准  降级或驳回"],
        ["SR 08", "证据可追溯", "P0", "保存正文快照  原始链接  SHA 256  引文  候选专利  两次模型判断和时间"],
        ["SR 09", "人工复查", "P0", "具名保存复查人  角色  状态  依据和结论  每次修改保留历史"],
        ["SR 10", "归档与下载", "P0", "按候选专利创建目录并保存可读说明  原文  链接  元数据和模型记录  支持打包下载"],
        ["SR 11", "模型扩展", "P1", "支持 DeepSeek OpenAI Kimi 和自定义兼容接口  提交者与复核者可独立选择"],
        ["SR 12", "团队访问", "P0", "统一登录页  12 小时会话  登录后完整权限  退出后会话失效"],
    ]
    add_table(doc, ["编号", "需求", "优先级", "验收口径"], functional_rows, widths=[0.62, 1.15, 0.62, 4.11], font_size=8.8)

    doc.add_heading("DFX 需求说明书", level=2)
    add_table(doc, ["编号", "可信属性", "需求和约束", "验证方式"], [
        ["DFX REL 01", "可靠性", "部署前备份  数据卷独立于镜像  容器健康检查  扫描失败不破坏已保存事实数据", "重启  中断和数据一致性测试"],
        ["DFX AVA 01", "可用性", "HTTPS 入口可监测  应用异常自动重启  计划维护和外部依赖故障可识别", "健康检查和故障注入"],
        ["DFX SEC 01", "安全性", "公网仅开放 80 443 22  应用端口不暴露  安全 Cookie  主机来源校验  密钥不返回浏览器", "配置检查  未登录访问和渗透测试"],
        ["DFX PRI 01", "隐私", "导入不自动发送文件  主动任务仅向批准的供应商发送必要文本  保留数据流记录", "接口检查和数据流审查"],
        ["DFX RES 01", "韧性", "数据库  原始文件  证据归档和密钥可以在独立主机恢复  RTO RPO 由试点评审确认", "异机恢复演练"],
        ["DFX AUD 01", "可追溯", "证据正文  链接  哈希  模型角色  判断和人工修改历史可以复查", "抽样追溯完整证据链"],
        ["DFX PER 01", "性能", "2 核 2 GB 试点节点支持批量导入  页面查询和受限并发扫描", "容量和长任务压测"],
        ["DFX CST 01", "成本", "定时扫描默认关闭  外部调用前提醒  每轮查询  提取和模型复核均设上限", "账单与运行记录核对"],
        ["DFX EXT 01", "可扩展与裁剪", "模型和向量后端可替换  搜索  双 Agent 和定时扫描可以按配置启停", "替换适配器和动态裁剪测试"],
        ["DFX USA 01", "易用性", "页面明确显示当前模块  输入要求  运行状态  费用提醒和错误处理建议", "任务走查和用户试用"],
    ], widths=[0.7, 0.85, 3.35, 1.6], font_size=8.8)

    doc.add_heading("试点指标", level=2)
    add_body(doc, "以下指标是 TR1 后的试点测量计划，不是当前已验证收益。试点应选取一组已由专家完成判断的专利和公开资料，建立可复现的对照集。")
    add_table(doc, ["指标", "定义", "建议试点目标", "数据来源"], [
        ["候选召回率", "专家确认相关资料中被系统召回的比例", "不低于 85 百分比", "标注对照集与扫描结果"],
        ["高优先候选准确率", "高优先结果中专家认为值得继续调查的比例", "不低于 60 百分比", "具名人工复查记录"],
        ["证据完整率", "包含正文  链接  哈希  引文和候选专利的证据包比例", "100 百分比", "证据包审计"],
        ["人工节省时间", "与纯人工筛选相比的平均工时下降", "试点后确定", "任务工时记录"],
        ["单轮外部调用成本", "模型和搜索接口的实际费用", "在批准预算内", "运行记录与供应商账单"],
        ["严重误报", "不相关资料进入正式法律判断的数量", "0  起", "专家复核和问题单"],
    ], widths=[1.1, 2.35, 1.4, 1.65])

    doc.add_heading("TR1 可行性判断", level=2)
    add_bullets(doc, [
        "技术可行性已经由可运行原型验证。核心流程、数据库、向量召回、双 Agent、归档和云部署均有代码与测试。",
        "业务可行性仍需试点数据验证。系统能减少无关材料并提升可追溯性，但尚未量化对专利团队工时和维权转化率的影响。",
        "法律可行性取决于人工门禁。系统必须持续把模型输出标为线索，不得自动形成对外侵权指控。",
        "运营可行性取决于数据治理和成本控制。目标厂商、扫描频率、每轮查询量和复核量需要责任人批准。",
    ])

    doc.add_heading("TR1 评审清单", level=2)
    add_table(doc, ["检查项", "当前判断", "评审意见或待办"], [
        ["架构和系统边界明确", "满足", "五层逻辑架构  外部服务边界和模块约束已定义"],
        ["场景和用户接口明确", "满足", "六个核心场景包含正常流  异常流和费用提示"],
        ["隔离和裁剪策略明确", "条件满足", "厂商和模型差异已配置化  个人权限隔离待补充"],
        ["P0 系统需求可验收", "满足", "SR 01 至 SR 10 和 SR 12 已给出验收口径"],
        ["DFX 需求完整", "条件满足", "十项 DFX 需求已编号  RTO RPO 和容量阈值待试点确认"],
        ["第三方数据边界明确", "条件满足", "需由法务确认模型与搜索供应商的数据条款"],
        ["试点 KPI 和对照集明确", "待完成", "指定样本专利  标注资料和统计责任人"],
        ["试点预算明确", "待完成", "确定 DeepSeek 和 Tavily 月度额度及超限处理"],
    ], widths=[2.2, 1.1, 3.2])
    doc.add_heading("TR2 系统和特性设计评审", level=1)
    doc.add_heading("TR2 交付件基线", level=2)
    add_table(doc, ["交付件", "本文件对应内容", "完成标准"], [
        ["系统设计文档", "系统数据流  组件  数据  安全  部署和恢复设计", "功能和非功能设计均能追溯到 SR 和 DFX 需求"],
        ["特性功能设计", "七项特性  关键时序  异常处理和 AR 分配", "覆盖全部 SR  并导出模块级 AR"],
        ["SR AR 分解分配", "SR 到组件  数据  接口和 LLT 的映射", "无遗漏  无冲突  非功能需求一并分配"],
        ["0 层和组件接口", "HTTP API  字段约束  返回码和内部组件契约", "新增或修改接口形成字段级规格  LLT 覆盖 100 百分比"],
        ["DFX 设计说明书", "可靠性  可用性  安全性  韧性等设计与验证", "每项 DFX 需求有设计机制和验证方法"],
        ["差异和影响分析", "云端与本地形态  动态裁剪  数据和部署影响", "差异不通过复制代码实现  影响项有迁移和回退方案"],
        ["设计审计记录", "高优先级特性审计清单和问题闭环", "问题有责任人  级别  状态和验证证据"],
    ], widths=[1.45, 2.95, 2.1], font_size=8.6)
    doc.add_heading("设计原则", level=2)
    add_bullets(doc, [
        "专利原文和公开资料快照是事实主数据。向量索引和模型意见可以重建，不能覆盖原始材料。",
        "候选召回与法律判断分离。模型只排序和说明线索，具名人员保留最终判断责任。",
        "每条结论必须回到原文。无法在保存正文中逐字核验的引文不能进入可疑证据包。",
        "外部调用最小化。导入和本地索引不调用模型，只有主动分析或扫描才发送必要内容。",
        "先满足受控试点，再为规模化部署保留数据库、模型和向量后端的替换接口。",
    ])

    doc.add_heading("系统设计基线", level=2)
    add_body(doc, "TR2 继承 TR1 冻结的五层逻辑架构，不重新划分系统边界。系统设计把每项 SR 分配到应用组件、数据对象、0 层接口和 LLT 验证项。事实数据与派生结果分离，外部搜索和模型服务只能通过适配器访问，失败时不得覆盖已保存的专利原文或证据快照。")

    doc.add_heading("主数据流", level=2)
    doc.add_picture(str(workflow), width=Inches(6.55))
    set_last_picture_alt(doc, "从公司专利资产到公开资料发现、双 Agent 门禁、证据包和人工复查的数据流图")
    doc.paragraphs[-1].alignment = WD_ALIGN_PARAGRAPH.CENTER
    add_caption(doc, "图 3 专利资产到人工复查的数据流")
    add_body(doc, "流程把召回、模型筛选和人工判断分成独立阶段。每个阶段都保存输入、输出或关联标识，使团队可以解释某条资料为什么关联到某件专利，也可以退回、补证或重建索引。")

    doc.add_heading("特性功能设计", level=2)
    add_table(doc, ["特性", "覆盖 SR", "主流程和异常处理", "导出 AR"], [
        ["FT 01 专利资产", "SR 01 SR 02 SR 03", "文件解析  行级预览  重复校验  入库和索引  失败行不写入", "AR IMP 01  AR PAT 01  AR VEC 01"],
        ["FT 02 目标范围", "SR 04", "名称和别名归一  冲突拒绝  启停保留历史", "AR SCP 01"],
        ["FT 03 公开扫描", "SR 05 SR 06", "确认费用  查询规划  搜索  提取  去重  质量过滤  支持取消", "AR SCN 01  AR SRC 01"],
        ["FT 04 候选召回", "SR 03 SR 07", "向量和术语合并  只返回可解释候选  无候选不调用模型", "AR VEC 02"],
        ["FT 05 双 Agent", "SR 07 SR 08", "提交初筛  独立复核  引文和 ID 校验  驳回不建证据包", "AR MOD 01  AR GAT 01"],
        ["FT 06 证据与复查", "SR 08 SR 09 SR 10", "冻结快照  版本化证据  具名复查  按专利归档下载", "AR EVD 01  AR REV 01  AR ARC 01"],
        ["FT 07 团队和扩展", "SR 11 SR 12", "统一登录  会话保护  模型适配  配置测试和费用提示", "AR AUT 01  AR PRV 01"],
    ], widths=[1.3, 1.35, 2.55, 1.3], font_size=8.3)

    doc.add_heading("关键特性时序", level=2)
    doc.add_picture(str(feature_sequence), width=Inches(6.55))
    set_last_picture_alt(doc, "操作人员、Web 服务、扫描编排、搜索服务、双 Agent 与证据库的关键交互时序图")
    doc.paragraphs[-1].alignment = WD_ALIGN_PARAGRAPH.CENTER
    add_caption(doc, "图 4 公开扫描与双 Agent 复核关键时序")
    add_body(doc, "时序中的两个 Agent 调用必须分别保存角色、模型、时间和结果。复核 Agent 只能在提交 Agent 给出的候选集合内批准或降级；任一引文不能在保存正文中逐字定位时，程序门禁拒绝该结果。")

    doc.add_heading("SR AR 分解分配", level=2)
    add_table(doc, ["SR", "架构需求 AR", "分配组件", "数据和接口", "LLT 验证"], [
        ["SR 01 SR 02", "AR IMP 01  AR PAT 01", "Importer  Patent Import  Store", "projects  files  POST projects batch", "导入预览  重复  行级错误  权利要求校验"],
        ["SR 03", "AR VEC 01  AR VEC 02", "Vector  Store", "patent vectors  vector metadata  vector status rebuild", "确定性向量  重建  混合召回"],
        ["SR 04", "AR SCP 01", "Scope API  Store", "workspace scope  scope companies", "名称归一  冲突  启停和上限"],
        ["SR 05 SR 06", "AR SCN 01  AR SRC 01", "Scanner  Search Client", "monitoring config  runs  items", "查询限制  去重  质量过滤  取消"],
        ["SR 07 SR 08", "AR MOD 01  AR GAT 01  AR EVD 01", "Model Client  Evidence Case", "scan items  evidence cases", "结构输出  双请求  引文校验  复核驳回"],
        ["SR 09", "AR REV 01", "Review API  Evidence Case", "review cases  human review", "具名复查  状态校验  历史保留"],
        ["SR 10", "AR ARC 01", "Archive  Download", "evidence library  monitoring archive", "目录生成  重建  压缩下载"],
        ["SR 11", "AR PRV 01", "Provider Adapters  Settings", "settings json  settings test", "DeepSeek  OpenAI  Kimi  兼容接口"],
        ["SR 12", "AR AUT 01", "Auth  Session  Caddy", "auth login logout  Cookie  token", "未登录  错误密码  登录  退出  来源校验"],
    ], widths=[0.75, 1.25, 1.55, 1.6, 1.35], font_size=7.9)
    add_body(doc, "表中 LLT 是现有自动化测试与待补充低层测试的归类，不等同于当前已达到 100 百分比覆盖。TR2 退出前，应把每个新增或修改的 0 层接口字段、返回码和异常分支映射到测试用例，并由 SE 与 QA 确认覆盖率。")

    doc.add_heading("组件设计", level=2)
    add_table(doc, ["组件", "职责", "关键输入", "关键输出"], [
        ["Importer", "解析 XLSX PDF TXT Markdown  保存原文件和哈希", "用户上传文件", "提取文本  文件记录  导入预览"],
        ["Patent Import", "识别专利号  标题  权利要求并检查重复", "提取文本或 Excel 行", "专利资产记录"],
        ["Vector", "生成 384 维本地向量并执行近邻检索", "专利原文  特征  外部资料", "候选专利和相似信号"],
        ["Scanner", "计划搜索  提取正文  去重  过滤  调用双 Agent", "范围  扫描策略  专利主题", "扫描记录  可疑证据包"],
        ["Model Client", "适配 Responses 和 Chat Completions 接口", "角色提示  候选文本", "结构化模型结果"],
        ["Evidence Case", "冻结正文快照和判断历史  接收人工复查", "扫描结果  候选专利", "版本化证据包"],
        ["Archive", "按专利写入可读文件并提供压缩下载", "证据和专利关联", "归档目录  tar.gz 下载"],
        ["Store", "统一保存事实记录和向量元数据", "业务对象", "SQLite 数据和查询结果"],
    ], widths=[1.15, 2.3, 1.55, 1.5], font_size=8.7)

    doc.add_heading("组件接口设计", level=2)
    add_table(doc, ["调用方", "被调用方", "接口契约", "错误和约束"], [
        ["Web API", "Importer", "文件名  MIME  Base64 或文本  返回 fileId  sha256  text", "类型  大小或解析失败返回 4xx  不产生资产记录"],
        ["Patent Import", "Vector", "project 对象入索引  返回 points 数量", "索引失败保留专利事实记录  可通过 rebuild 重建"],
        ["Scanner", "Search Client", "query  includeDomains  excludeDomains  maxResults  signal", "超时或取消写入运行事件  不伪造空结果"],
        ["Scanner", "Model Client", "task  data  JSON schema  operationName", "非 JSON  超额  超时或 schema 错误均拒绝进入门禁"],
        ["Scanner", "Evidence Case", "scanItem  runId  assessments  consensus", "仅 suspicious 且复核批准的数据可以同步"],
        ["Review API", "Evidence Case", "status  conclusion  reviewerRole  reviewer  note", "复查人必填  非法枚举或缺少依据返回 4xx"],
        ["Evidence Case", "Archive", "专利关联  快照  链接  哈希  模型和人工历史", "归档可重建  写盘失败不覆盖数据库记录"],
    ], widths=[1.1, 1.25, 2.75, 1.4], font_size=8.3)

    doc.add_heading("数据架构", level=2)
    add_table(doc, ["数据对象", "主要存储", "关键字段和约束", "生命周期"], [
        ["专利资产", "projects", "专利号  原文  权利要求  特征  法律状态  产品", "导入后长期保留  修改前归档旧比对"],
        ["工作区范围", "workspace_scope", "目标厂商  别名  官网  市场  产品线  优先级", "人工维护  暂停不删除历史"],
        ["扫描任务", "scan_runs", "状态  进度  调用次数  事件", "用于运行审计"],
        ["扫描发现", "scan_items", "规范 URL  正文哈希  快照  分类  模型判断", "URL 去重  正文变化保留新版本"],
        ["待核实线索", "evidence_documents", "扫描引用或上传文件  元数据  候选专利  处理历史", "可接受  延后  排除或退回"],
        ["证据包", "evidence_cases", "全文快照  双 Agent 历史  人工复查历史", "不可覆盖历史版本"],
        ["向量索引", "patent_vectors  vector_metadata", "384 维向量  项目标识  特征标识", "可从专利事实数据重建"],
        ["原始文件", "data files", "文件名  MIME  SHA 256  二进制副本", "与资产和证据记录关联"],
        ["模型密钥", "data settings json", "按提供商分离的密钥和配置", "服务器保存  权限 0600  不进入普通备份"],
    ], widths=[1.15, 1.35, 2.55, 1.45], font_size=8.6)

    doc.add_heading("向量数据库方案", level=2)
    add_body(doc, "当前实现使用 SQLite 加 sqlite vec。专利原文或已拆解特征生成 384 维 hash ngram v1 向量，外部资料按文本片段查询近邻，再与可解释的术语匹配合并。该方案完全本地运行，不发送专利文本，适合当前试点规模。")
    add_body(doc, "该算法擅长捕捉术语和局部文本相似性，不等同于深度语义 Embedding。专利数量、跨语言需求或同义改写召回显著增加时，可保持 projects 和 evidence 数据结构不变，把向量适配层迁移到多语言 Embedding 与 Qdrant。迁移前必须建立标注对照集，比较召回率、误报率、延迟和成本。")

    doc.add_heading("双 Agent 设计", level=2)
    add_table(doc, ["阶段", "职责", "输入", "门禁"], [
        ["搜索规划", "根据目标厂商  产品线和专利技术方向生成有限检索式", "范围配置和专利标签", "限制查询数量和来源类型"],
        ["本地召回", "向量和术语方法选择候选专利", "保存的公开资料正文", "仅返回可解释候选"],
        ["提交 Agent", "识别产品型号  判断优先级  提供理由和原文引文", "正文和候选特征", "只有高或中优先进入复核"],
        ["复核 Agent", "独立审核提交内容并批准  降级或驳回", "正文  候选特征  提交意见", "必须存在第二次独立调用"],
        ["程序校验", "核对项目 ID  产品型号和逐字引文", "两次结构化输出", "虚构引文或无效 ID 直接拒绝"],
        ["人工复查", "确认产品身份  版本  市场  权利解释和法律状态", "完整证据包", "具名人员保存最终意见"],
    ], widths=[1.15, 2.05, 1.75, 1.55], font_size=8.8)
    add_body(doc, "仅有 DeepSeek API 时，提交者和复核者可以使用同一个模型配置，但系统仍执行两个隔离请求。隔离的是调用与职责，不代表使用了两个不同供应商。以后可将任一角色切换为 OpenAI、Kimi 或其他兼容接口。")

    doc.add_heading("0 层接口设计", level=2)
    add_body(doc, "本系统的 0 层接口是 HTTPS JSON 接口和文件下载接口。参考要求中的 Bit 级精确性，在本软件中落实为字段级定义：类型、是否必填、长度或范围、枚举、默认值、返回码、幂等性和使用约束。下表列出当前接口基线；完整字段字典是 TR2 退出前的独立交付件。")
    add_table(doc, ["接口组", "方法和路径", "关键字段或返回", "约束和错误"], [
        ["认证", "POST /api/auth/login  POST /api/auth/logout", "username string  password string  Set Cookie", "错误凭据 401  单来源 15 分钟最多 10 次失败"],
        ["资产", "GET /api/projects  POST /api/projects/batch/preview  POST /api/projects/batch", "items array  fileId  patentNumber  claims", "单批 Excel 最多 200 件  总量最多 5000 件  重复拒绝"],
        ["范围", "GET /api/scope  POST /api/scope/companies  PATCH /api/scope/companies/:id", "name  aliases  websites  markets  productLines  priority  status", "名称或别名冲突 400  厂商最多 100 家"],
        ["扫描", "GET /api/monitoring  PATCH /api/monitoring/config  POST /api/monitoring/runs", "intervalHours  maxQueries  lanes  aiAgent  archiveFocused", "未配置范围或密钥 400  启动成功 202"],
        ["扫描项", "PATCH /api/monitoring/items/:id", "status enum new reviewed ignored promoted", "无效枚举 400  未找到 404"],
        ["线索", "GET POST /api/evidence  POST /api/evidence/:id/attach", "title  text  url  targetCompanyId  projectId  product fields", "最多 1000 份  关联目标或专利必须存在"],
        ["复查", "GET PATCH /api/review-cases/:id", "status  conclusion  reviewerRole  reviewer  note", "复查人和依据必填  历史版本只追加"],
        ["向量", "GET /api/vector/status  POST /api/vector/rebuild", "dimensions  points  patents  reindexedAt", "重建调用需要写令牌  事实数据不改变"],
        ["归档", "GET /api/monitoring/archive", "application gzip  attachment filename", "归档目录未配置或不可读时返回错误"],
        ["设置", "GET POST /api/settings  POST /api/settings/test  POST /api/settings/test-search", "provider  apiStyle  model  baseUrl  keyConfigured", "读取接口不返回密钥明文  测试失败保留原配置"],
    ], widths=[0.8, 2.1, 2.25, 1.35], font_size=7.8)
    add_table(doc, ["通用项", "规定"], [
        ["认证", "除登录接口外均要求有效会话 Cookie；所有写操作同时要求 X App Token"],
        ["编码", "UTF 8 JSON；文件接口使用应用定义的 Base64 或文本载荷；时间使用 ISO 8601"],
        ["返回码", "200 查询或修改成功  201 创建成功  202 异步任务已接受  400 输入错误  401 未认证  404 不存在  409 冲突  500 内部错误"],
        ["幂等与并发", "GET 幂等；重建和启动扫描不是幂等调用；修改前按对象 ID 读取最新状态  当前无 ETag"],
        ["审计", "现有运行和复查历史覆盖部分接口；登录  上传  配置  下载和删除类动作需补充统一审计事件"],
    ], widths=[1.25, 5.25])

    doc.add_heading("安全设计", level=2)
    add_table(doc, ["控制面", "当前实现", "TR2 判断"], [
        ["身份认证", "网站登录页  统一账号密码  12 小时内存会话  HttpOnly SameSite Cookie", "试点可用  正式使用需个人账号"],
        ["暴力尝试", "单来源 15 分钟最多 10 次失败尝试", "满足基础防护  需增加告警"],
        ["请求保护", "来源校验  主机白名单  写操作 X App Token  CSP  防点击劫持", "满足当前 Web 基线"],
        ["传输安全", "Caddy HTTPS  HSTS  应用端口仅绑定回环地址", "满足公网试点"],
        ["密钥保护", "API 密钥仅保存在服务器  接口不返回明文", "满足  需建立轮换制度"],
        ["静态数据", "SQLite 和文件权限 0600  依赖磁盘与云主机安全", "条件满足  缺少应用层加密"],
        ["操作审计", "模型运行和人工复查有历史  统一账号无法识别真实操作者", "正式使用前必须整改"],
    ], widths=[1.1, 3.3, 2.1], font_size=8.7)
    add_body(doc, "统一账号是用户当前选择，适合小范围试用，但不支持最小权限和可归责审计。具名复查字段由成员自行填写，不能替代认证身份。正式保存核心专利资产前，应评估个人账号、多因素认证、角色权限、登录审计和敏感操作日志。")

    doc.add_heading("DFX 设计说明书", level=2)
    add_table(doc, ["DFX 需求", "设计机制", "验证和退出标准"], [
        ["DFX REL 01", "SQLite 事务  文件哈希  事实与派生数据分离  容器健康检查  部署前备份", "中断扫描和重启后数据一致  原文和历史记录不丢失"],
        ["DFX AVA 01", "Caddy 健康代理  unless stopped 自动重启  外部调用超时和取消", "应用故障可检测  外部服务失败不阻断资产查询和人工复查"],
        ["DFX SEC 01", "HTTPS HSTS  HttpOnly SameSite Cookie  来源主机校验  写令牌  登录限速", "安全配置审计和渗透测试通过  高风险问题关闭"],
        ["DFX PRI 01", "本地导入和召回  服务商适配器  密钥不返回浏览器  主动任务才外发必要文本", "形成数据分级和供应商批准矩阵  抽样核对外发载荷"],
        ["DFX RES 01", "数据卷与镜像分离  14 天备份  密钥独立备份计划", "完成一次异机恢复  记录实测 RTO RPO 和缺口"],
        ["DFX AUD 01", "SHA 256  来源时间  模型角色与结果  复查历史  运行事件", "随机证据可以从结论追溯到原文  链接  模型和人工记录"],
        ["DFX PER 01", "分页或摘要查询  扫描批处理  每批 6 条候选  受限调用并发", "在试点数据量下测量 P95 响应  导入时长和扫描吞吐"],
        ["DFX CST 01", "默认关闭定时任务  单轮调用上限  执行前费用提示  运行计数", "账单与运行计数可核对  超预算自动停止方案评审通过"],
        ["DFX EXT 01", "模型适配器  向量适配层  配置化厂商范围  搜索和 Agent 动态启停", "至少完成一次模型替换和功能裁剪回归测试"],
        ["DFX USA 01", "统一导航  上传预览  状态反馈  错误提示  归档下载", "试点用户可独立完成六个核心场景并记录问题"],
    ], widths=[1.05, 3.35, 2.1], font_size=8.0)

    doc.add_heading("部署设计", level=2)
    add_table(doc, ["层次", "当前方案", "说明"], [
        ["域名入口", "aiworkfordesign.com", "DNS 指向腾讯云新加坡公网地址"],
        ["反向代理", "Caddy", "自动申请和续期 HTTPS 证书  压缩响应  设置安全响应头"],
        ["应用运行", "Node.js 24 Docker 容器", "健康检查  自动重启  端口 4317 仅回环映射"],
        ["数据持久化", "/opt/ai-patent-trace/data", "宿主机目录挂载  镜像更新不覆盖数据"],
        ["更新", "push-to-server.sh 脚本", "同步代码  部署前备份  构建镜像  重启并健康检查"],
        ["备份", "/opt/ai-patent-trace/backups", "默认保留 14 天  settings.json 密钥文件不进入普通备份"],
    ], widths=[1.1, 2.15, 3.25])

    doc.add_heading("产品差异和裁剪设计", level=2)
    add_table(doc, ["形态或能力", "当前状态", "差异实现方式", "结论"], [
        ["云端团队版", "腾讯云新加坡节点已部署", "域名  HTTPS  云主机数据卷和统一团队登录", "当前基线"],
        ["Mac 本地试用", "本地 Node.js 或 Docker 可运行", "使用 localhost 入口  数据保存在本机目录", "代码共用  配置差异"],
        ["企业私有部署", "尚未验证", "计划使用相同容器  私有域名  企业身份和内部模型", "需新增部署与安全验证"],
        ["搜索能力裁剪", "可动态关闭", "关闭定时扫描或不配置 Tavily  仍可人工上传资料", "支持动态裁剪"],
        ["双 Agent 裁剪", "扫描配置可启停", "关闭后仅规则和本地召回  不得自动进入证据结论", "支持动态裁剪  需回归"],
        ["模型供应商差异", "DeepSeek 当前使用  其他适配器可配置", "通过 Provider Adapter 和 settings 选择  不复制业务流程", "配置隔离"],
        ["静态裁剪", "未实现", "当前构建产物包含全部模块", "如产品形态要求再设计构建开关"],
    ], widths=[1.3, 1.4, 2.65, 1.15], font_size=8.4)

    doc.add_heading("影响性分析", level=2)
    add_table(doc, ["变更或新增项", "对流程和数据的影响", "对代码和部署的影响", "兼容与回退"], [
        ["引入 SR AR 编号", "需求  证据和测试增加稳定标识", "文档和后续审计数据需要保存 requirementId", "旧数据允许为空  新数据开始强制"],
        ["字段级接口规格", "前后端按明确枚举  长度和返回码协作", "需抽取 OpenAPI 或 JSON Schema 并补 LLT", "保持现有路径  先增加校验再收紧"],
        ["个人账号和 RBAC", "成员数据和操作历史增加 userId 与 role", "认证  会话  API 鉴权和数据库迁移", "迁移统一账号为首个管理员  保留只读回退"],
        ["静态数据加密", "备份和文件读取增加密钥依赖", "部署需要 KMS 或加密卷  恢复流程变化", "先加密备份  再评估在线数据加密"],
        ["多语言向量后端", "向量版本和召回结果变化  事实数据不变", "新增 Embedding 和 Qdrant 适配器", "保留 sqlite vec 索引  可切回旧版本"],
        ["扫描 PDF OCR", "新增页码  OCR 置信度和文本版本", "增加异步解析和资源消耗", "原文件保留  OCR 失败回到人工处理"],
    ], widths=[1.35, 2.0, 1.85, 1.3], font_size=8.2)

    doc.add_heading("可靠性和恢复", level=2)
    add_bullets(doc, [
        "应用容器设置 unless stopped 自动重启，Caddy 仅在应用健康后提供服务。",
        "部署前自动生成数据备份，数据库和证据文件存放在代码目录之外的持久化卷。",
        "当前是单节点架构，服务器或磁盘故障会导致服务中断。试点前应把加密备份复制到独立位置。",
        "必须执行一次恢复演练，验证 SQLite、文件、证据归档和模型配置能够在新主机上恢复。",
        "settings 文件含 API 密钥且不在普通备份中，应建立独立的加密密钥备份和轮换流程。",
    ])

    doc.add_heading("测试和验收", level=2)
    add_body(doc, "当前自动化测试覆盖专利导入、批量 Excel、权利要求校验、向量索引、候选召回、来源可信度、双 Agent 拒绝门禁、证据包版本、人工复查历史、归档、供应商适配、接口安全和团队登录。2026 年 9 月 15 日完整执行 54 项测试，结果全部通过。")
    add_table(doc, ["验收域", "已验证", "TR2 后补充"], [
        ["功能", "54 项自动化测试  核心流程无失败", "真实专利和目标厂商端到端试点"],
        ["安全", "未登录 401  HTTPS  Cookie  CSRF Token  Host Origin 校验", "渗透测试  审计日志  密钥轮换"],
        ["数据", "哈希去重  版本保留  向量重建  归档下载", "恢复演练  保留与删除策略"],
        ["模型", "结构化输出  引文核验  双 Agent 驳回", "建立标注集并测量召回和准确率"],
        ["性能", "2 核 2 GB 节点可运行当前样本", "批量专利  并发用户和长时间扫描压测"],
        ["兼容", "现代浏览器  XLSX PDF TXT Markdown", "扫描 PDF OCR  移动端和企业浏览器验证"],
    ], widths=[1.0, 3.0, 2.5])
    add_body(doc, "现有 54 项测试证明当前实现通过回归，但尚未形成 SR AR 到 LLT 用例的一对一覆盖报告。TR2 退出要求是：全部 SR 和 AR 至少有一项验证，新增或修改的 0 层接口在正常值、边界值、默认值、错误码和权限分支上实现 100 百分比 LLT 覆盖。")

    doc.add_heading("设计审计", level=2)
    add_table(doc, ["审计对象", "优先级", "审计要点", "当前结论", "待办"], [
        ["FT 03 公开扫描", "高", "查询边界  站点条款  去重  取消  预算和失败恢复", "条件通过", "法务确认来源使用规则  增加费用告警"],
        ["FT 05 双 Agent", "高", "双请求隔离  引文校验  模型分歧  供应商数据边界", "条件通过", "建立标注集  审查外发数据和模型条款"],
        ["FT 06 证据与复查", "高", "快照不可覆盖  具名意见  下载审计  保留与删除", "条件通过", "个人身份  操作日志和删除策略"],
        ["DFX 安全与韧性", "高", "静态加密  密钥轮换  备份隔离  RTO RPO", "待验证", "完成渗透测试和异机恢复演练"],
        ["0 层接口", "高", "字段类型  边界  默认值  返回码  幂等  LLT", "待补充", "形成接口字段字典和覆盖报告"],
        ["产品差异和裁剪", "中", "配置隔离  静态动态裁剪  多形态回归", "条件通过", "验证关闭搜索和双 Agent 的降级流程"],
    ], widths=[1.25, 0.65, 2.2, 1.0, 1.4], font_size=8.2)
    add_body(doc, "QA 应为每条审计问题记录编号、责任人、严重级别、计划完成日期、关闭证据和复验结论。若项目质量计划未列入 DFX 设计说明书或可靠性相关交付件，应由 QA 与 SE 根据当前流程口径完成澄清，不能直接省略。")

    doc.add_heading("TR2 风险和措施", level=2)
    add_table(doc, ["风险", "等级", "影响", "措施", "建议时点"], [
        ["统一账号无法归责", "高", "无法确认谁上传  修改或运行任务", "个人账号  RBAC  操作日志  关键动作二次确认", "正式使用前"],
        ["专利与证据未应用层加密", "高", "主机或备份泄露可能暴露资料", "磁盘加密  加密备份  密钥管理  数据分级", "试点前"],
        ["第三方模型数据合规", "高", "候选文本可能进入外部处理", "法务审查条款  明确数据边界  必要时部署私有模型", "试点前"],
        ["模型误判或幻觉", "中", "误报  漏报或错误引文", "本地召回  双 Agent  逐字引文校验  人工复查", "持续"],
        ["公开来源使用限制", "中", "违反站点条款或材料不可留存", "遵守 robots 和服务条款  保存来源时间  设置删除流程", "试点前"],
        ["搜索服务费用和依赖", "中", "预算超支或扫描中断", "查询上限  费用提醒  预算告警  支持手工导入", "持续"],
        ["SQLite 单节点并发", "中", "多人写入和规模增长受限", "监测锁等待  压测  达阈值后迁移 PostgreSQL", "规模化前"],
        ["本地向量语义能力有限", "中", "同义表达和跨语言召回不足", "标注对照集  多语言 Embedding  Qdrant 评估", "试点后"],
        ["单节点故障", "中", "服务和数据同时不可用", "异地加密备份  恢复演练  监控告警", "试点前"],
    ], widths=[1.35, 0.55, 1.55, 2.15, 0.9], font_size=8.4)

    doc.add_heading("TR2 评审清单", level=2)
    add_table(doc, ["检查项", "当前判断", "退出条件"], [
        ["SR 完整分解到 AR", "条件满足", "SR 编号与 AR  组件  数据  接口和 LLT 建立一对一映射"],
        ["特性设计覆盖全部 SR", "满足", "七项特性给出主流程  异常处理  时序和 AR 分配"],
        ["0 层接口字段精确定义", "待完成", "类型  必填  范围  枚举  默认值  返回码和约束形成独立规格"],
        ["新增修改接口 LLT 覆盖", "待完成", "正常  边界  默认  异常和权限分支达到 100 百分比"],
        ["组件接口遵从架构约束", "满足", "七组内部契约明确输入  输出  错误和数据保护"],
        ["DFX 需求落实到设计", "条件满足", "完成安全  性能  恢复验证并补齐实测指标"],
        ["事实数据与派生结果分离", "满足", "原文不可被模型输出覆盖  索引可重建"],
        ["外部服务边界明确", "条件满足", "完成供应商数据条款和跨境处理评估"],
        ["灾备可执行", "待完成", "完成一次异机恢复演练并留存记录"],
        ["访问和操作可归责", "待完成", "试点限定人数  正式使用前实现个人身份"],
        ["差异和影响分析完整", "条件满足", "关闭搜索和 Agent 的降级流程完成回归  变更有迁移和回退"],
        ["设计审计问题闭环", "待完成", "高优先级特性由 QA 留存审计和复验记录"],
    ], widths=[2.35, 1.15, 3.0])
    doc.add_heading("TR2 后实施计划", level=1)
    add_table(doc, ["优先级", "工作项", "完成标准", "建议责任角色"], [
        ["P0", "0 层接口字段规格", "为新增和修改接口定义类型  范围  默认值  返回码  幂等和权限约束", "SE  研发  测试"],
        ["P0", "SR AR 和 LLT 覆盖审计", "全部 SR AR 有验证项  新增修改接口 LLT 覆盖 100 百分比", "SE  QA  测试"],
        ["P0", "数据分级和供应商合规审查", "明确哪些专利和证据可发送给外部模型  形成批准记录", "产品负责人  法务  信息安全"],
        ["P0", "备份与恢复演练", "在独立主机恢复数据库  文件  归档和密钥  记录 RTO RPO", "运维"],
        ["P0", "试点对照集和 KPI", "完成专家标注样本  可以计算召回率  准确率  工时和成本", "专利团队  产品负责人"],
        ["P0", "运行预算和告警", "设置月度额度  单轮上限  超限停止和账单核对", "产品负责人  财务  运维"],
        ["P1", "个人账号和角色权限", "登录身份可归责  管理员  分析人员  只读角色最小授权", "研发  信息安全"],
        ["P1", "操作审计", "记录登录  上传  配置修改  扫描启动  证据状态变化和下载", "研发  信息安全"],
        ["P1", "监控和告警", "覆盖服务健康  磁盘  备份  外部接口失败  任务积压和成本", "运维"],
        ["P1", "OCR 和文件质量", "扫描 PDF 可识别并显示页码  低质量文件明确拦截", "研发  专利团队"],
        ["P1", "设计审计问题闭环", "高优先级特性问题记录责任人  日期  关闭证据和 QA 复验", "SE  QA  研发"],
        ["P2", "多语言语义召回", "在标注集上优于现有 hash ngram 且成本可控", "算法  专利团队"],
        ["P2", "数据库扩展", "达到容量或并发阈值时迁移 PostgreSQL 和 Qdrant", "架构  运维"],
    ], widths=[0.65, 1.9, 2.75, 1.2], font_size=8.5)

    doc.add_heading("建议试点范围", level=2)
    add_bullets(doc, [
        "选择 20 至 50 件已授权且允许进入试点环境的 5G 或 5G Advanced 专利。",
        "选择 3 至 5 家目标厂商，每家限定 1 至 3 条产品线，避免范围无限扩大。",
        "准备一组专家已知相关和不相关的公开资料，用于测量召回和误报。",
        "试点成员控制在 5 至 10 人，所有扫描和下载由指定责任人执行。",
        "试点周期建议 4 至 6 周，每周复盘证据质量、模型分歧、人工工时和 API 成本。",
    ])

    doc.add_heading("评审结论和签署", level=1)
    add_body(doc, "TR1 已形成架构、场景、隔离约束、SR 和 DFX 需求基线，可以进入 TR2 设计评审。TR2 已覆盖系统设计、特性时序、SR/AR 分解、接口、DFX、差异和影响分析，但接口字段字典、LLT 覆盖报告、设计审计闭环、安全合规和灾备验证仍未全部关闭。因此建议 TR1 通过，TR2 带条件通过并进入受控试点。评审组应在下表记录最终决定；本文的建议结论不替代公司正式评审授权。")
    add_table(doc, ["评审项", "选择", "意见"], [
        ["TR1 结论", "通过  带条件通过  不通过", ""],
        ["TR2 结论", "通过  带条件通过  不通过", ""],
        ["是否进入受控试点", "是  否", ""],
        ["试点开始条件", "P0 项全部关闭", ""],
    ], widths=[1.5, 2.0, 3.0])
    doc.add_paragraph()
    add_table(doc, ["角色", "姓名", "意见", "日期"], [
        ["产品负责人", "", "", ""],
        ["研发负责人", "", "", ""],
        ["专利负责人", "", "", ""],
        ["法务负责人", "", "", ""],
        ["信息安全负责人", "", "", ""],
        ["运维负责人", "", "", ""],
    ], widths=[1.5, 1.3, 2.6, 1.1])

    doc.add_heading("附录 A 需求与设计追溯", level=1)
    add_table(doc, ["需求", "设计组件", "主要数据", "主要验证"], [
        ["SR 01 SR 02", "AR IMP 01  AR PAT 01", "projects  files", "导入  重复  权利要求校验测试"],
        ["SR 03", "AR VEC 01  AR VEC 02", "patent_vectors  vector_metadata", "确定性向量  近邻召回  重建测试"],
        ["SR 04", "AR SCP 01", "workspace_scope", "别名归一化  冲突和启停测试"],
        ["SR 05 SR 06", "AR SCN 01  AR SRC 01", "monitoring_config  scan_runs  scan_items", "查询计划  来源质量  去重和过滤测试"],
        ["SR 07 SR 08", "AR MOD 01  AR GAT 01  AR EVD 01", "scan_items  evidence_cases", "结构校验  引文核验  复核拒绝测试"],
        ["SR 09", "AR REV 01", "evidence_cases", "具名复查  历史保留测试"],
        ["SR 10", "AR ARC 01", "evidence_library  scan_archive", "归档生成  压缩下载测试"],
        ["SR 11", "AR PRV 01", "settings.json", "DeepSeek OpenAI Kimi 兼容性测试"],
        ["SR 12", "AR AUT 01", "内存会话  环境配置", "未登录  错误密码  登录  退出测试"],
    ], widths=[1.0, 2.0, 2.0, 1.5], font_size=8.6)

    doc.add_heading("附录 B DFX 需求与设计追溯", level=1)
    add_table(doc, ["DFX 需求", "主要设计", "当前验证", "TR2 退出项"], [
        ["REL AVA", "事务  健康检查  自动重启  超时取消", "自动化回归和容器健康检查", "中断和故障注入"],
        ["SEC PRI", "HTTPS  会话  来源校验  本地导入  密钥隐藏", "接口安全测试", "渗透测试  数据流和供应商审查"],
        ["RES", "独立数据卷  部署备份  密钥独立计划", "备份生成", "异机恢复和 RTO RPO 记录"],
        ["AUD", "链接  哈希  快照  双 Agent 和人工历史", "证据版本和复查历史测试", "操作身份和下载审计"],
        ["PER CST", "批处理  调用上限  默认关闭定时任务", "2 核 2 GB 当前样本可运行", "容量压测  预算告警和账单核对"],
        ["EXT USA", "适配器  动态启停  导航  预览和错误提示", "供应商适配和界面回归", "裁剪回归和试点用户走查"],
    ], widths=[1.0, 2.5, 1.75, 1.25], font_size=8.5)

    doc.add_heading("附录 C 术语", level=1)
    glossary_table = add_table(doc, ["术语", "说明"], [
        ["IPD", "Integrated Product Development  集成产品开发流程"],
        ["TR1", "本文指架构设计  场景设计和 DFX 需求评审"],
        ["TR2", "本文指系统与特性设计  SR AR 分解  接口  DFX 影响分析和验证评审"],
        ["SR", "System Requirement  系统需求"],
        ["AR", "Architecture Requirement  由系统需求分配到架构组件的设计要求"],
        ["DFX", "Design for X  可靠性  可用性  安全性  韧性等可信属性的需求与设计"],
        ["LLT", "Low Level Test  针对模块和接口低层行为的测试"],
        ["候选召回", "从专利库中找出可能与外部资料相关的少量专利  不代表侵权"],
        ["双 Agent", "提交者和复核者通过两个隔离模型请求完成初筛和审核"],
        ["证据包", "保存正文  链接  哈希  引文  候选专利  模型轨迹和人工记录的数据对象"],
        ["RTO", "故障后恢复服务的目标时间"],
        ["RPO", "故障发生时可接受的数据丢失时间范围"],
    ], widths=[1.4, 5.1], font_size=8.0)
    for row in glossary_table.rows:
        for cell in row.cells:
            set_cell_margins(cell, top=45, start=100, bottom=45, end=100)
            for paragraph in cell.paragraphs:
                paragraph.paragraph_format.space_before = Pt(0)
                paragraph.paragraph_format.space_after = Pt(0)
                paragraph.paragraph_format.line_spacing = 1.0

    link_p = doc.add_paragraph()
    link_p.add_run("系统入口  ")
    hyperlink(link_p, "访问 AI Patent Trace 正式系统", "https://aiworkfordesign.com")

    for paragraph in doc.paragraphs:
        for run in paragraph.runs:
            if run.font.name is None:
                set_font(run)
    for table in doc.tables:
        for row in table.rows:
            for cell in row.cells:
                for paragraph in cell.paragraphs:
                    for run in paragraph.runs:
                        set_font(run, size=run.font.size.pt if run.font.size else 9.2)
    doc.core_properties.title = "AI Patent Trace IPD TR1 TR2 设计评审文档"
    doc.core_properties.subject = "TR1 架构和 DFX 需求评审及 TR2 系统和特性设计评审"
    doc.core_properties.author = "AI Patent Trace 项目组"
    doc.core_properties.keywords = "IPD TR1 TR2 专利 AI Agent 系统设计"
    doc.save(DOCX_PATH)
    print(DOCX_PATH)


if __name__ == "__main__":
    build_document()
