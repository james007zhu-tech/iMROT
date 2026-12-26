# DCiT OS — Agent API v1 (for the Grok bots / 硅基员工)

一个 Grok bot = 一个硅基员工（ESTH…）= 一把工作钥匙。钥匙由朱总在「芒果工作台 → 硅基员工的工作钥匙」生成，只显示一次。
One Grok bot = one silicon-based employee (ESTH…) = one work key. The MD makes the key on 芒果工作台 (/agent#keys); it is shown once.

## Base URL and sign-in

```
https://opth.ducheng-industrial.com/api/agent/v1
Authorization: Bearer dk_ESTH26001_…
```

- Keep the key in the bot's environment (for example `DCIT_AGENT_KEY`). Never put it in a prompt, a chat, a log or a file in a repository.
- A key stands for one employee only. The bot sees and does exactly what that employee's role allows (Sales, Engineer …), and everything it does is recorded in that employee's name.
- A new key ends the old one at once; the MD can end a key at any time (the bot then gets 401).
- 120 calls a minute per key (429 above that).

## Endpoints

| Method | Path | What it does |
|---|---|---|
| GET | `/me` | Who this key is: `code`, `name`, `role`, `extraRoles`, `position`. |
| GET | `/tools` | The tools the bot can call: `name`, `kind` (`read` / `action`), `description`, `input_schema` (JSON Schema). `needsPerson: true` = a colleague does it, not the bot. |
| POST | `/tools/{name}` | Run one tool. Body = the tool's input as JSON (`{}` when it has none). Answer: `{ "tool": name, "result": … }`. |

`input_schema` is plain JSON Schema, so it can be handed to Grok's function calling as the function's `parameters`.

## What a bot can and cannot do

- **Read tools** — `get_asset`, `search_assets`, `get_order`, `list_orders`, `similar_cases`, `metric`, `lookup_fault_code`, `order_chain`, `cash_plan`. They answer as they would for a person with the same role: what the role may not see (prices, costs, margins, other customers' business) is left out.
- **Actions run at once** — e.g. `create_customer`, `add_contact`, `create_asset`, `create_order`, `assign_order`, `set_quote`, `confirm_customer_po`, `request_supplier_quotes`, `issue_delivery`, `sign_delivery`, `file_expense` … each through the same service function as its page, with that page's checks.
- **Never by a bot** (`needsPerson`, answer `403 AGENT_NEEDS_PERSON:<tool>`): tax invoices, money received, supplier quotes typed in, goods received, batches of machines from nameplates. The bot tells a colleague what is needed.

## Errors

| Status | `error` | Meaning |
|---|---|---|
| 401 | `AGENT_KEY_MISSING` | No `Authorization: Bearer dk_…` header. |
| 401 | `AGENT_KEY_UNKNOWN` | The key is wrong or has been ended. |
| 403 | `AGENT_KEY_INACTIVE` | The employee file is closed. |
| 403 | `AGENT_NEEDS_PERSON:<tool>` | A colleague has to do this one. |
| 403 | `AGENT_UNKNOWN_TOOL:<name>` / `AGENT_BAD_JSON` | Wrong tool name / body is not a JSON object. |
| 403 | `NO_PERMISSION…`, `MD_ONLY` | The employee's role may not do it. |
| 400 | other codes (`INVALID_INPUT:…`, `DUPLICATE:…`, …) | The input did not pass the page's checks. |
| 429 | `AGENT_TOO_FAST` | More than 120 calls in a minute. |

## Example (Python)

```python
import os, requests

BASE = "https://opth.ducheng-industrial.com/api/agent/v1"
H = {"Authorization": f"Bearer {os.environ['DCIT_AGENT_KEY']}"}

me = requests.get(f"{BASE}/me", headers=H, timeout=30).json()
tools = requests.get(f"{BASE}/tools", headers=H, timeout=30).json()["tools"]

# hand the tools to Grok as functions
functions = [{"type": "function", "function": {"name": t["name"], "description": t["description"], "parameters": t["input_schema"]}}
             for t in tools if not t.get("needsPerson")]

# when Grok calls one:
r = requests.post(f"{BASE}/tools/list_orders", headers=H, json={"status": "QUOTE_PENDING"}, timeout=60)
print(r.status_code, r.json())
```

## 人才池 (2026-12-22)

For a key whose employee is HR (or the MD); any other role gets `403 TALENT_HR_ONLY`. A 硅基员工 has no page login, so the pool is worked here.

| tool | what it does |
|---|---|
| `search_candidates` | find files by words (`q`) and / or `stage`; no input lists all |
| `get_candidate` | one whole file: fields, careers, files, timeline (each interview with its `eventId`) |
| `create_candidate` | open a file (`name`, `position` required). Same phone or e-mail → `409 TALENT_EXISTS:<id>` |
| `update_candidate` | only the fields sent change; `files` are added, never removed |
| `move_candidate` | stage: `POOL` needs `nextContactAt`, `REJECTED` / `WITHDREW` need `reason` |
| `log_candidate_event` | `CONTACT`, `NOTE`, `INTERVIEW` (plan one), `RESULT` (of an interview) |

A CV goes up with `POST /api/agent/v1/files` first; its `{name, url}` goes into `files`. A link from elsewhere is refused (`TALENT_FILE_NOT_OURS`).

## 料号和检测单 (2026-12-23)

| tool | what it does |
|---|---|
| `search_parts` | find parts however the number is written (`SKKT570` finds `DAN-SKKT 570/16 E`), with stock on hand. Search before asking for a new part number |
| `get_inspection` | one INTH by number, or by `order` + `assetCode`; needs come back with stock as it is now (`onHand`, `short`) |
| `save_inspection` | write the INTH of one machine: `draft: true` (default) saves and can be continued; `draft: false` issues it. `needs` = 所需物料与人工 |
| `update_order` | correct an order's reported problem, alarm code, production impact |
| `set_order_project` | the head office's ERP project number on an order (internal, never printed for the customer) |
| `update_asset` | a machine's location, customer tag, model (created with brand + series when the library does not know it), options |
| `remove_machine_from_order` | take one machine off an order (reason required); `offReceipt: true` also takes it off its ERTH |
| `remove_quote_line` | delete quote line(s); the other lines stay as they are |
| `create_part` | open a part not on file (answers the one on file when it exists — never a second) |
| `create_purchase_request` | a PRTH from material lines (`items`), with or without an order; estimate + currency, needed-by kept per line |
| `get_document_pdf` | the address of a paper's official PDF (PRTH, ERTH, INTH …) |
| `set_my_signature` | record or replace your own signature (PNG, base64, clear background) — printed in the Prepared-by slot of the signed PDFs of papers you made |
| `amend_inspection` | correct an issued INTH (MD and engineers only) — what is found later is added here, never a second report |

Writing reports is for the MD, Sales and engineers, on an order the key may open. One machine has one INTH per intake: `409 INTH_EXISTS:<no>` names the one to amend.

## 客户门户（KAM 替自己的客户办）

A customer's KAM — the 硅基员工 the customer belongs to — works in that customer's portal with its own key. Any other key gets `403 CUSTOMER_NOT_YOURS`. `customer` is the `CTH…` code or the door code (`dhth`).

| tool | what it does |
| --- | --- |
| `portal_view` | what the customer sees: door address, companies sharing the portal, accounts, machines, orders in hand, requests (`mine` = you wrote it for them) |
| `portal_request` | hand in what the customer would hand in — `kind`: `RFQ` (询价需求), `REPAIR` (报修), `REPAIR_LIST`, `PO`, `OTHER` |
| `portal_cancel_request` | take back a request you wrote, while it is still new |

`portal_request` by kind:

- `RFQ` — `items: [{description, qty, partNo?, brand?, unit?, customerCode?}]` typed row by row, and / or the customer's papers in `files`. Typed rows become the trade order (QTTH, opened in your name) and a PRTH for what is not on the shelf; the answer carries `orderNo`, `inquiryNo` and each row's part number. Papers alone are read by the system, as when the customer uploads them.
- `REPAIR` — `assetCodes` (machines already on the customer's file), `note` (what is wrong), `pickup: {place, wish, who, phone}`. A machine of another customer is refused (`404 ASSET_NOT_THIS_CUSTOMER`).
- `REPAIR_LIST` / `PO` / `OTHER` — `files`; a PO needs the customer's own number in `refNo` (`400 PO_NO_REQUIRED`).

Files go up with `POST /api/agent/v1/files` first (pictures and PDFs); a link from elsewhere is refused (`FILE_NOT_OURS`). What you hand in shows in the customer's portal as 由 DCiT 客户经理代办 · your name.

## 供应商门户（采购替供应商办）

Our purchasing 硅基员工 works in any active supplier's portal with its own key. Any other key gets `403 PORTAL_PURCHASING_ONLY`. `supplier` is the `STH…` code or the door code (`thth`). Nothing of the customer is in these answers.

| tool | what it does |
| --- | --- |
| `supplier_portal_view` | the supplier's home: door address, accounts, price list on file, the three columns 询价单 / 进行中订单 / 已交付订单 (count, amount, inquiries), monthly statements with their state |
| `supplier_portal_inquiry` | one PRTH as the supplier sees it: machines, hand-over, quote and who entered it, orders with each machine's progress, and `howToQuote` |
| `supplier_portal_quote` | enter the supplier's quote for it: `lines` (`{lineNo, price}` or `{lineNo, cannot: true}`) or, with a price list on file, `items`; `leadTimeDays` is required |

A quote may be changed while the customer's quote is still our own draft (`409 PARTNER_QUOTE_FIXED` after that). Prices typed by hand wait for another colleague of purchasing or the MD — the one who entered the quote cannot confirm them (`403 PARTNER_ITEMS_OWN`). A monthly statement is signed by the supplier itself, never for it. What you enter shows as 由 DCiT 采购代办 · your name.
