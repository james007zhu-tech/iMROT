#!/usr/bin/env python3
"""
A customer's accounts department, 2026-12-24 (marked on our papers: "please follow correct as Tax Invoice", "show address",
"no need" on Attn, "#" → "No."): on the invoice (21) and the receipt (22) the buyer is written exactly as on the tax
invoice — Thai name, English name, address, tax ID, branch. The two templates are patched in place (they carry later
hand changes the builder does not know), so nothing else in them moves.
    python3 scripts/templates/patch_buyer_as_tax_invoice.py
"""
import re, shutil, sys, zipfile
from pathlib import Path

DIR = Path(__file__).resolve().parents[2] / "templates" / "word"

def rewrite(name, fn):
    src = DIR / name
    z = zipfile.ZipFile(src)
    xml = z.read("word/document.xml").decode("utf8")
    out = fn(xml)
    if out == xml:
        print(f"{name}: already patched"); return
    tmp = src.with_suffix(".tmp")
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as w:
        for i in z.infolist():
            w.writestr(i, out.encode("utf8") if i.filename == "word/document.xml" else z.read(i.filename))
    shutil.move(tmp, src); print(f"{name}: patched")

def must(xml, old, new, count=1):
    if xml.count(old) < 1: sys.exit(f"not found: {old}")
    return xml.replace(old, new, count)

def invoice(xml):
    if "[[BILL_TO]]" not in xml: return xml
    xml = must(xml, "[[BILL_TO]]", "[[CUSTOMER_NAME_TH]]")
    xml = must(xml, "[[BILL_BRANCH]]", "[[CUSTOMER_NAME_EN]]")
    xml = must(xml, "[[BILL_ADDRESS]]", "[[CUSTOMER_ADDRESS]]")
    xml = must(xml, "Tax ID  [[CUSTOMER_TAX_ID]]", "เลขประจำตัวผู้เสียภาษี  [[CUSTOMER_TAX_ID]]")
    xml = must(xml, "Attn: [[ATTN]]", "[[CUSTOMER_BRANCH]]")
    return must(xml, ">#</w:t>", ">No.</w:t>")

def receipt(xml):
    # two pages (original, copy); the block's lines are runs of one paragraph, a line break between them
    if "[[PAYER_ADDRESS]]" in xml: return xml
    run = re.compile(r"<w:r><w:rPr>(?:(?!</w:r>).)*?<w:t[^>]*>[^<]*\[\[PAYER_TAX_ID\]\][^<]*</w:t></w:r>", re.S)
    if len(run.findall(xml)) != xml.count("[[PAYER_BRANCH]]"): sys.exit("receipt: the payer block is not as expected")
    xml = xml.replace("[[PAYER_BRANCH]]", "[[PAYER_ADDRESS]]")
    return run.sub(lambda m: m.group(0) + "<w:r><w:br/></w:r>" + re.sub(r"(<w:t[^>]*>)[^<]*(</w:t>)", r"\1[[PAYER_BRANCH]]\2", m.group(0)), xml)

rewrite("21_Invoice.docx", invoice)
rewrite("22_Receipt.docx", receipt)
