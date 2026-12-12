#!/usr/bin/env python3
"""
Rebuild the customer-facing service templates in the approved print system (docs/mockups/print-templates-v0.3.html,
same blocks as the finance templates 20–27):
  04_Repair_Service_Proposal.docx  QTTH  报价建议书   — quotation: equipment, reported problem and findings, priced lines
  06_Order_Confirmation.docx       QTTH  订单确认     — the customer's PO confirmed at the quoted prices
  12_Service_Completion.docx       QTTH  服务完成确认 — DCiT confirms the work is done and tested
  13_Customer_Acceptance.docx      QTTH  客户验收单   — the customer's acceptance decision
  30 / 31 trade quotation and order confirmation (QTTH); 33 commercial invoice (IVTH) and 34 packing list (DNTH) — 国际贸易
Rules (AGENTS #17, #18, #21): Helvetica / Sarabun / Noto Sans SC; one item per line, never " · "; two-line headers
(EN above TH) in every column; signature block floats at the page foot, first slot = the person who filled the record,
name prefilled; every slot accepts an e-signature; only fields the web form holds. Line rows use [[L_*]] placeholders.
    python3 scripts/templates/build_service_templates.py
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_finance_templates import (  # noqa: E402  (shared print-system blocks)
    BASE, GREY, NAVY, TINT, TPL, C, R, Document, body_cell, borders, cell_text, clear_body, kv_table, lines, lines_table, margins,
    no_borders, para, rule, run, set_footer, set_widths, shade, signature_block, spacing, title_block, totals_block, two_blocks,
)
from docx.oxml import OxmlElement  # noqa: E402


def section(doc, en, th):
    p = doc.add_paragraph(); spacing(p, 6, 3); p.paragraph_format.keep_with_next = True  # a heading never ends a page
    run(p, en, 9, True, NAVY); run(p, "  "); run(p, th, 8.5, False, GREY)
    return p

def together(t):
    """Keep a small table on one page: no row splits, every row but the last keeps with the next."""
    for i, row in enumerate(t.rows):
        row._tr.get_or_add_trPr().append(OxmlElement("w:cantSplit"))
        if i < len(t.rows) - 1:
            for c in row.cells:
                for p in c.paragraphs: p.paragraph_format.keep_with_next = True
    return t

def footer(doc, code):
    set_footer(doc, code)  # version comes from build_finance_templates.VERSION

def customer_blocks(doc, right_pairs):
    two_blocks(doc, ("Customer", "ลูกค้า"), ["[[CUSTOMER_NAME]]", "[[CUSTOMER_DETAILS]]"], right_pairs)

def equipment_table(doc):
    section(doc, "Equipment", "อุปกรณ์")
    lines_table(doc, [("Asset no.", "รหัสเครื่อง"), ("Brand and model", "ยี่ห้อและรุ่น"), ("Serial no.", "หมายเลขเครื่อง"), ("Location", "ตำแหน่งติดตั้ง")], [1500, 4066, 2100, 2200],
                ["[[L_EQ_ASSET]]", "[[L_EQ_MODEL]]", "[[L_EQ_SERIAL]]", "[[L_EQ_LOCATION]]"], [None, None, None, None])

def priced_lines(doc, left_blocks, ref=(("Asset", "เครื่อง"), "[[L_ASSET]]", 1450)):
    """Priced lines, then totals at the right with the amount in words and the given label/value blocks at the left.
    ref = the third column: the machine for service work, the SKU for trade."""
    (head, ph, w) = ref
    lines_table(doc, [("#", "ลำดับ"), ("Description", "รายการ"), head, ("Qty", "จำนวน"), ("Unit", "หน่วย"), ("Unit price", "ราคา/หน่วย"), ("Amount", "จำนวนเงิน")],
                [600, 5116 - w, w, 650, 700, 1300, 1500], ["[[L_NO]]", "[[L_DESC]]", ph, "[[L_QTY]]", "[[L_UNIT]]", "[[L_PRICE]]", "[[L_AMOUNT]]"], [C, None, None, R, C, R, R])
    para(doc, after=3)
    totals_block(doc, [(["Subtotal", "รวมก่อน VAT"], "[[SUBTOTAL]]", False), (["VAT [[VAT_LABEL]]", "ภาษีมูลค่าเพิ่ม"], "[[VAT_AMOUNT]]", False), (["Total", "รวมทั้งสิ้น"], "[[CURRENCY]] [[TOTAL]]", True)],
                 left_lines=[[("([[TOTAL_WORDS_TH]])", 9, True, NAVY), ("[[TOTAL_WORDS_EN]]", 8, False, GREY)]] + [[(f"{en}  {th}", 8, True, NAVY), (value, 8, False, None)] for en, th, value in left_blocks])

def grid2(doc, rows, widths=(1800, 3133, 1800, 3133)):
    """Two label/value pairs per row (label in tint, EN above TH) — half the height of a full-width list."""
    t = doc.add_table(rows=len(rows), cols=4); set_widths(t, list(widths))
    for i, (l1, v1, l2, v2) in enumerate(rows):
        cells = t.rows[i].cells
        for j, (label, value) in enumerate(((l1, v1), (l2, v2))):
            lc, vc = cells[2 * j], cells[2 * j + 1]
            borders(lc); margins(lc); shade(lc, TINT); cell_text(lc, label, 8, False, NAVY, first_bold=True)
            body_cell(vc, value, size=8.5)
    return t

def deliverables_table(doc):
    section(doc, "Deliverables and results", "ผลส่งมอบและผลการทดสอบ")
    lines_table(doc, [("#", "ลำดับ"), ("Deliverable", "ผลส่งมอบ"), ("Acceptance criterion", "เกณฑ์การตรวจรับ"), ("Result", "ผล")], [600, 3400, 3166, 2700],
                ["[[L_DV_NO]]", "[[L_DV_ITEM]]", "[[L_DV_CRITERION]]", "[[L_DV_RESULT]]"], [C, None, None, None])

# ── 04 Service proposal / quotation ─────────────────────────────────────────────────────────────────────────

def build_proposal():
    doc = Document(BASE); clear_body(doc)
    title_block(doc, "ใบเสนอราคาบริการ", "SERVICE PROPOSAL", "报价建议书", "เลขที่  No.", "[[DOC_NO]]")
    rule(doc)
    customer_blocks(doc, [(["Date", "วันที่"], "[[ISSUE_DATE]]"), (["Requested on", "วันที่แจ้ง"], "[[REQUESTED_ON]]"), (["Service", "ประเภทงาน"], "[[SERVICE_KIND]]"), (["Our contact", "ผู้ติดต่อ"], "[[OUR_CONTACT]]")])
    equipment_table(doc)
    section(doc, "Reported problem and findings", "อาการที่แจ้งและผลการตรวจสอบ")
    together(grid2(doc, [(["Reported problem", "อาการที่แจ้ง"], "[[SYMPTOM]]", ["Findings", "ผลการตรวจสอบ"], "[[FINDINGS]]"),
                (["Production impact", "ผลกระทบต่อการผลิต"], "[[IMPACT]]", ["Recommendation", "ข้อแนะนำ"], "[[RECOMMENDATION]]")]))
    section(doc, "Scope and price", "ขอบเขตงานและราคา")
    priced_lines(doc, [])
    section(doc, "Terms", "เงื่อนไข")
    together(kv_table(doc, [(["Payment terms", "เงื่อนไขการชำระเงิน"], "[[PAYMENT_TERMS]]"), (["Warranty", "การรับประกัน"], "[[WARRANTY]]"), (["To proceed", "การยืนยัน"], "[[TO_PROCEED]]"), (["You will receive", "เอกสารที่ท่านจะได้รับ"], "[[DELIVERABLE_DOCS]]")], (2200, 7666)))
    signature_block(doc, [("Prepared by", "ผู้จัดทำ", "[[PREPARED_BY]]"), ("Authorised by", "ผู้มีอำนาจลงนาม", "[[AUTHORISED_BY]]"), ("Accepted by customer", "ลูกค้าตกลงตามข้อเสนอ", "[[CUSTOMER_SIGNATORY]]")])
    footer(doc, "SAL-RSP")
    doc.save(TPL / "04_Repair_Service_Proposal.docx")

# ── 06 Order confirmation ───────────────────────────────────────────────────────────────────────────────────

def build_order_confirmation():
    doc = Document(BASE); clear_body(doc)
    title_block(doc, "ใบยืนยันคำสั่งซื้อ", "ORDER CONFIRMATION", "订单确认", "เลขที่  No.", "[[DOC_NO]]")
    rule(doc)
    customer_blocks(doc, [(["Confirmed on", "วันที่ยืนยัน"], "[[CONFIRMED_ON]]"), (["Customer PO", "ใบสั่งซื้อลูกค้า"], "[[CUSTOMER_PO]]"), (["Our quotation", "ใบเสนอราคา"], "[[QUOTE_REF]]"), (["Payment terms", "เงื่อนไขการชำระเงิน"], "[[PAYMENT_TERMS]]")])
    equipment_table(doc)
    section(doc, "Confirmed scope and price", "ขอบเขตงานและราคาที่ยืนยัน")
    priced_lines(doc, [("Deliver to", "สถานที่ส่งมอบ", "[[DELIVER_TO]]"), ("Warranty", "การรับประกัน", "[[WARRANTY]]")])
    para(doc, before=4, after=0)
    lines(doc, ["We confirm your order for the work above at the prices shown. Any change to the scope or price is agreed in writing before the work continues.",
                "บริษัทยืนยันการรับคำสั่งซื้อสำหรับงานข้างต้นตามราคาที่ระบุ การเปลี่ยนแปลงขอบเขตงานหรือราคาจะตกลงเป็นลายลักษณ์อักษรก่อนดำเนินงานต่อ"], 7.5, GREY, after=0)
    signature_block(doc, [("Confirmed by", "ผู้ยืนยันคำสั่งซื้อ", "[[CONFIRMED_BY]]"), ("Authorised by", "ผู้มีอำนาจลงนาม", "[[AUTHORISED_BY]]"), ("Customer acknowledgement", "ลูกค้ารับทราบ", "[[CUSTOMER_SIGNATORY]]")])
    footer(doc, "SAL-OC")
    doc.save(TPL / "06_Order_Confirmation.docx")

# ── 12 Service completion ───────────────────────────────────────────────────────────────────────────────────

def completion_refs():
    return [(["Completed on", "วันที่แล้วเสร็จ"], "[[COMPLETED_ON]]"), (["Customer PO", "ใบสั่งซื้อลูกค้า"], "[[CUSTOMER_PO]]"), (["Service reports", "รายงานบริการ"], "[[REPORTS]]"), (["Delivery note", "ใบส่งของ"], "[[DELIVERY_NOTES]]")]

def build_completion():
    doc = Document(BASE); clear_body(doc)
    title_block(doc, "ใบยืนยันงานบริการแล้วเสร็จ", "SERVICE COMPLETION", "服务完成确认", "เลขที่  No.", "[[DOC_NO]]")
    rule(doc)
    customer_blocks(doc, completion_refs())
    equipment_table(doc)
    deliverables_table(doc)
    para(doc, after=3)
    together(kv_table(doc, [(["Outstanding items", "งานคงค้าง"], "[[PUNCH_LIST]]"), (["Warranty", "การรับประกัน"], "[[WARRANTY]]")], (2200, 7666)))
    para(doc, before=4, after=0)
    lines(doc, ["DCiT confirms the work above is complete and has been tested as recorded in the service reports listed. The customer's acceptance is recorded on the Customer Acceptance Record.",
                "บริษัทยืนยันว่างานข้างต้นแล้วเสร็จและผ่านการทดสอบตามรายงานบริการที่ระบุ การตรวจรับของลูกค้าบันทึกในบันทึกการตรวจรับงาน"], 7.5, GREY, after=0)
    signature_block(doc, [("Completed by", "ผู้ดำเนินงาน", "[[COMPLETED_BY]]"), ("Customer representative", "ผู้แทนลูกค้า", "[[CUSTOMER_SIGNATORY]]")])
    footer(doc, "OPS-SCC")
    doc.save(TPL / "12_Service_Completion.docx")

# ── 13 Customer acceptance ──────────────────────────────────────────────────────────────────────────────────

def build_acceptance():
    doc = Document(BASE); clear_body(doc)
    title_block(doc, "บันทึกการตรวจรับงาน", "CUSTOMER ACCEPTANCE", "客户验收单", "เลขที่  No.", "[[DOC_NO]]")
    rule(doc)
    customer_blocks(doc, [(["Accepted on", "วันที่ตรวจรับ"], "[[ACCEPTED_ON]]"), (["Customer PO", "ใบสั่งซื้อลูกค้า"], "[[CUSTOMER_PO]]"), (["Service reports", "รายงานบริการ"], "[[REPORTS]]"), (["Delivery note", "ใบส่งของ"], "[[DELIVERY_NOTES]]")])
    equipment_table(doc)
    deliverables_table(doc)
    section(doc, "Acceptance decision", "ผลการตรวจรับ")
    together(kv_table(doc, [(["Decision", "ผล"], ["[[CHK_ACCEPTED]]  Accepted  ตรวจรับ", "[[CHK_CONDITIONAL]]  Accepted with conditions  ตรวจรับโดยมีเงื่อนไข", "[[CHK_REJECTED]]  Not accepted  ไม่ผ่านการตรวจรับ"]),
                   (["Outstanding items", "งานคงค้าง"], "[[PUNCH_LIST]]"), (["Warranty", "การรับประกัน"], "[[WARRANTY]]")], (2200, 7666)))
    signature_block(doc, [("Recorded by", "ผู้บันทึก", "[[RECORDED_BY]]"), ("Accepted by customer", "ผู้ตรวจรับ (ลูกค้า)", "[[CUSTOMER_SIGNATORY]]")])
    footer(doc, "OPS-ACC")
    doc.save(TPL / "13_Customer_Acceptance.docx")

# ── 30 / 31 Trade quotation and order confirmation (贸易, 2026-11-09: SKUs only, no machine) ────────────────

SKU_COL = (("SKU", "รหัสสินค้า"), "[[L_SKU]]", 2000)
# 朱总 2026-12-12: on the quotation the model stood in the description AND in the SKU column — the column now says how
# long (工期), and the terms say once what the days count from. The order confirmation (31) keeps the SKU.
LEAD_COL = (("Lead time", "ระยะเวลา"), "[[L_LEAD]]", 1250)

def build_trade_quotation():
    doc = Document(BASE); clear_body(doc)
    title_block(doc, "ใบเสนอราคา", "QUOTATION", "报价单", "เลขที่  No.", "[[DOC_NO]]")
    rule(doc)
    customer_blocks(doc, [(["Date", "วันที่"], "[[ISSUE_DATE]]"), (["Your reference", "อ้างอิงลูกค้า"], "[[CUSTOMER_REF]]"), (["Our contact", "ผู้ติดต่อ"], "[[OUR_CONTACT]]")])
    section(doc, "Items and price", "รายการและราคา")
    # what the days count from stands beside the totals (space that was empty); the four terms take two rows, not four
    priced_lines(doc, [("Lead time", "ระยะเวลา", "[[LEAD_TERMS]]")], LEAD_COL)
    section(doc, "Terms", "เงื่อนไข")
    terms = grid2(doc, [(["Delivery terms", "เงื่อนไขการส่งมอบ"], "[[DELIVERY_TERMS]]", ["Payment terms", "เงื่อนไขการชำระเงิน"], "[[PAYMENT_TERMS]]"),
                        (["To proceed", "การยืนยัน"], "[[TO_PROCEED]]", ["You will receive", "เอกสารที่ท่านจะได้รับ"], "[[DELIVERABLE_DOCS]]")])
    together(terms)
    # the terms stay with the signatures: a short quotation is one page, a longer one never ends on a page of signatures alone
    for c in terms.rows[-1].cells:
        for q in c.paragraphs: q.paragraph_format.keep_with_next = True
    signature_block(doc, [("Prepared by", "ผู้จัดทำ", "[[PREPARED_BY]]"), ("Authorised by", "ผู้มีอำนาจลงนาม", "[[AUTHORISED_BY]]"), ("Accepted by customer", "ลูกค้าตกลงตามข้อเสนอ", "[[CUSTOMER_SIGNATORY]]")])
    footer(doc, "SAL-QT")
    doc.save(TPL / "30_Sales_Quotation.docx")

def build_trade_order_confirmation():
    doc = Document(BASE); clear_body(doc)
    title_block(doc, "ใบยืนยันคำสั่งซื้อ", "ORDER CONFIRMATION", "订单确认", "เลขที่  No.", "[[DOC_NO]]")
    rule(doc)
    customer_blocks(doc, [(["Confirmed on", "วันที่ยืนยัน"], "[[CONFIRMED_ON]]"), (["Customer PO", "ใบสั่งซื้อลูกค้า"], "[[CUSTOMER_PO]]"), (["Our quotation", "ใบเสนอราคา"], "[[QUOTE_REF]]"), (["Payment terms", "เงื่อนไขการชำระเงิน"], "[[PAYMENT_TERMS]]")])
    section(doc, "Confirmed items and price", "รายการและราคาที่ยืนยัน")
    priced_lines(doc, [("Deliver to", "สถานที่ส่งมอบ", "[[DELIVER_TO]]")], SKU_COL)
    para(doc, before=4, after=0)
    lines(doc, ["We confirm your order for the items above at the prices shown. Any change to the items or prices is agreed in writing before delivery.",
                "บริษัทยืนยันการรับคำสั่งซื้อสำหรับรายการข้างต้นตามราคาที่ระบุ การเปลี่ยนแปลงรายการหรือราคาจะตกลงเป็นลายลักษณ์อักษรก่อนส่งมอบ"], 7.5, GREY, after=0)
    signature_block(doc, [("Confirmed by", "ผู้ยืนยันคำสั่งซื้อ", "[[CONFIRMED_BY]]"), ("Authorised by", "ผู้มีอำนาจลงนาม", "[[AUTHORISED_BY]]"), ("Customer acknowledgement", "ลูกค้ารับทราบ", "[[CUSTOMER_SIGNATORY]]")])
    footer(doc, "SAL-SOC")
    doc.save(TPL / "31_Sales_Order_Confirmation.docx")

# ── 33 / 34 Commercial invoice and packing list (国际贸易, 2026-11-09) ─────────────────────────────────────────
# The CI is the IVTH of an export order (order currency, VAT 0 %), the PL is its DNTH. Customs and the forwarder read
# both, so English leads; Thai stays under every header (rule 18).

def grid3(doc, pairs, widths=(1480, 1808)):
    """Three label/value pairs per row — the shipment block of the export documents in three rows."""
    rows = [pairs[i:i + 3] for i in range(0, len(pairs), 3)]
    t = doc.add_table(rows=len(rows), cols=6); set_widths(t, list(widths) * 3)
    for i, row in enumerate(rows):
        cells = t.rows[i].cells
        for j in range(3):
            label, value = row[j] if j < len(row) else (["", ""], "")
            lc, vc = cells[2 * j], cells[2 * j + 1]
            borders(lc); margins(lc); shade(lc, TINT); cell_text(lc, label, 7.5, False, NAVY, first_bold=True)
            body_cell(vc, value, size=8)
    return t

def shipment_kv(doc, last):
    """Ports, transport and documents; `last` = the final pair (CI: packing list, PL: shipping marks)."""
    section(doc, "Shipment", "การขนส่ง")
    together(grid3(doc, [(["Port of loading", "ท่าต้นทาง"], "[[PORT_LOADING]]"), (["Port of discharge", "ท่าปลายทาง"], "[[PORT_DISCHARGE]]"), (["Destination", "ประเทศปลายทาง"], "[[DEST_COUNTRY]]"),
                         (["Transport", "การขนส่ง"], "[[TRANSPORT]]"), (["Departure", "วันออกเดินทาง"], "[[DEPARTURE]]"), (["Transport doc.", "เอกสารขนส่ง"], "[[TRANSPORT_DOC]]"),
                         (["Export entry", "ใบขนขาออก"], "[[EXPORT_ENTRY]]"), last]))

def export_invoice(file, th, en, zh, declaration, code):
    """35 proforma invoice (the PFTH — the export order's invoice) and 33 commercial invoice (the same PFTH printed for
    customs once the goods are packed): one layout, the title and the closing statement differ."""
    doc = Document(BASE); clear_body(doc)
    title_block(doc, th, en, zh, "Invoice No.", "[[DOC_NO]]")
    rule(doc)
    two_blocks(doc, ("Buyer / consignee", "ผู้ซื้อ / ผู้รับสินค้า"), ["[[CUSTOMER_NAME]]", "[[CUSTOMER_DETAILS]]"],
               [(["Invoice date", "วันที่"], "[[ISSUE_DATE]]"), (["Customer PO", "ใบสั่งซื้อลูกค้า"], "[[CUSTOMER_PO]]"),
                (["Incoterms", "เงื่อนไขการส่งมอบ"], "[[INCOTERMS]]"), (["Payment terms", "เงื่อนไขการชำระเงิน"], "[[PAYMENT_TERMS]]")])
    shipment_kv(doc, (["Packing list", "รายการบรรจุ"], "[[PACKING_LIST_NO]]"))
    para(doc, after=4)
    lines_table(doc, [("#", "ลำดับ"), ("Description", "รายการ"), ("SKU", "รหัสสินค้า"), ("HS code", "พิกัดศุลกากร"), ("Origin", "แหล่งกำเนิด"), ("Qty", "จำนวน"), ("Unit", "หน่วย"), ("Unit price", "ราคา/หน่วย"), ("Amount", "จำนวนเงิน")],
                [560, 2306, 1300, 1050, 950, 650, 650, 1100, 1300], ["[[L_NO]]", "[[L_DESC]]", "[[L_SKU]]", "[[L_HS]]", "[[L_ORIGIN]]", "[[L_QTY]]", "[[L_UNIT]]", "[[L_PRICE]]", "[[L_AMOUNT]]"], [C, None, None, None, C, R, C, R, R], size=8.5)
    para(doc, after=3)
    # the VAT basis sits in the VAT row label; the statement closes the left column (no extra paragraph: one page)
    totals_block(doc, [(["Subtotal", "รวม"], "[[SUBTOTAL]]", False), (["VAT [[VAT_LABEL]]", "ภาษีมูลค่าเพิ่ม"], "[[VAT_AMOUNT]]", False), (["Total [[INCOTERM_CODE]]", "รวมทั้งสิ้น"], "[[CURRENCY]] [[TOTAL]]", True)],
                 left_lines=[[("[[TOTAL_WORDS_EN]]", 8.5, True, NAVY)], [("Bank transfer  โอนเงิน", 8, True, NAVY), ("[[BANK_LINES]]", 7.5, False, None)],
                             [(declaration[0], 7.5, False, GREY), (declaration[1], 7.5, False, GREY)]])
    signature_block(doc, [("Prepared by", "ผู้จัดทำ", "[[PREPARED_BY]]"), ("Authorised by", "ผู้มีอำนาจลงนาม", "[[AUTHORISED_BY]]")])
    footer(doc, code)
    doc.save(TPL / file)

def build_commercial_invoice():
    export_invoice("33_Commercial_Invoice.docx", "ใบกำกับสินค้า", "COMMERCIAL INVOICE", "商业发票",
                   ("We certify this invoice is true and correct and the goods are of the origin stated.", "ขอรับรองว่าใบกำกับสินค้านี้ถูกต้องตามความเป็นจริง และสินค้ามีแหล่งกำเนิดตามที่ระบุ"), "EXP-CI")

def build_proforma_invoice():
    export_invoice("35_Proforma_Invoice.docx", "ใบแจ้งหนี้ล่วงหน้า", "PROFORMA INVOICE", "形式发票",
                   ("Proforma invoice for the order above. This is not a tax invoice.", "ใบแจ้งหนี้ล่วงหน้าสำหรับคำสั่งซื้อข้างต้น ไม่ใช่ใบกำกับภาษี"), "EXP-PFI")

def build_packing_list():
    doc = Document(BASE); clear_body(doc)
    title_block(doc, "รายการบรรจุหีบห่อ", "PACKING LIST", "装箱单", "No.", "[[DOC_NO]]")
    rule(doc)
    two_blocks(doc, ("Buyer / consignee", "ผู้ซื้อ / ผู้รับสินค้า"), ["[[CUSTOMER_NAME]]", "[[CUSTOMER_DETAILS]]"],
               [(["Date", "วันที่"], "[[ISSUE_DATE]]"), (["Commercial invoice", "ใบกำกับสินค้า"], "[[INVOICE_NO]]"), (["Customer PO", "ใบสั่งซื้อลูกค้า"], "[[CUSTOMER_PO]]"), (["Incoterms", "เงื่อนไขการส่งมอบ"], "[[INCOTERMS]]")])
    shipment_kv(doc, (["Shipping marks", "เครื่องหมาย"], "[[MARKS]]"))
    section(doc, "Packing", "การบรรจุ")
    lines_table(doc, [("#", "ลำดับ"), ("Description", "รายการ"), ("SKU", "รหัสสินค้า"), ("HS code", "พิกัดศุลกากร"), ("Qty", "จำนวน"), ("Packages", "หีบห่อ"), ("Net kg", "น้ำหนักสุทธิ กก."), ("Gross kg", "น้ำหนักรวม กก.")],
                [550, 2716, 1400, 1100, 900, 1100, 1050, 1050], ["[[L_NO]]", "[[L_DESC]]", "[[L_SKU]]", "[[L_HS]]", "[[L_QTY]]", "[[L_PKGS]]", "[[L_NET]]", "[[L_GROSS]]"], [C, None, None, None, R, R, R, R], size=8.5)
    para(doc, after=3)
    together(grid2(doc, [(["Total packages", "จำนวนหีบห่อรวม"], "[[TOTAL_PACKAGES]]", ["Measurement", "ปริมาตร"], "[[TOTAL_CBM]]"),
                         (["Total net weight", "น้ำหนักสุทธิรวม"], "[[TOTAL_NET]]", ["Total gross weight", "น้ำหนักรวมทั้งหมด"], "[[TOTAL_GROSS]]")]))
    signature_block(doc, [("Packed and checked by", "ผู้บรรจุและตรวจสอบ", "[[PREPARED_BY]]"), ("Authorised by", "ผู้มีอำนาจลงนาม", "[[AUTHORISED_BY]]")])
    footer(doc, "EXP-PL")
    doc.save(TPL / "34_Packing_List.docx")

if __name__ == "__main__":
    build_proposal(); build_order_confirmation(); build_completion(); build_acceptance()
    build_trade_quotation(); build_trade_order_confirmation(); build_commercial_invoice(); build_proforma_invoice(); build_packing_list()
    print("built 04, 06, 12, 13, 30, 31, 33, 34, 35")
