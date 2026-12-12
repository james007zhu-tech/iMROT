# 闭环提醒 · 字段与现有提醒映射

对照的代码是 `fix/dispatch-v2` 的 `694dee4`（2026-12-12 12:38 +0700，签章 PDF）。`origin/main` 停在 2026-11-16 的 PR #64。其余远程分支更早。所以实现基线是 `fix/dispatch-v2`，不是 `main`。说明书 §2 对照的是 2026-11-09 的快照，下面凡是和那份快照不一致的，以现在的代码为准。

## 现有提醒（不要再做一套）

现在的「AI 提醒」不是一张提醒表，也没有微信推送。

| 现有 | 在哪 | 本功能怎么接 |
|---|---|---|
| 消息中心 | `src/server/notify.ts` + `src/lib/notify.ts`，每次打开页面现算，铃铛展示，没有已读状态 | 活开关打开后，闭环提醒并进同一只铃铛。报价未回、应收、应付、催开票、流程卡住若和闭环是同一张单，旧的那条去掉，避免一天两条（用例 X1）。影子模式不进铃铛。 |
| 流程调度 | `src/server/flow.ts`，`Playbook` / `FlowEvent`，进程启动后每小时跑，超时步骤进铃铛 `flowStuck` | 保留。它按「这一步通常要几天」追。闭环按配置的工作日阈值追。活开关下同一单号不双发。 |
| 人才池提醒 | `src/server/talent.ts`，候选人阶段和面试记在 `Candidate` / `CandidateEvent` | 招聘规则读这套档案，不另建候选人表。补了同意日、保存期限、到场结果。 |
| 加班假日 | `Holiday`（按法人）+ `src/lib/shift.ts` 班次 08:30–17:30，休息日默认只有周日 | 提醒日历另用 `BusinessCalendar`，默认周一至周五，扫描时再并上 `Holiday`。班次起止和代码一致。周六：加班算工作日，提醒默认不算，配置键 `calendar.workweek` 可改成 `MON-SAT`。 |
| 微信 / 邮件 / LINE | 只有 `Employee.wechatId`、`lineId`、`email`，没有发送代码 | 站内待办是权威渠道。出站表留着，微信发送等有账号再接。 |
| 收款开关 | `src/lib/closure.ts`，`BUSINESS_CLOSURE`，默认 off | 催款在开关关闭时不生成提醒（F9）。本变更不改这个环境变量。 |

## 说明书字段 → 现在的模型

记号：已有 = 代码里本来就有；新增 = 这次加上的可空列或新表；改口径 = 说明书和代码不一致，按代码来。

| 说明书 | 落地 | 说明 |
|---|---|---|
| Loop 及证据、流水、规则、配置、提醒、出站、汇总、租约、日指标 | 新表 `Loop` `LoopEvidence` `LoopTransition` `ReminderRule` `ReminderRuleVersion` `ReminderConfig` `ReminderEvent` `NotificationOutbox` `DigestRun` `JobLock` `LoopMetricDaily` `LoopEvent` | 外键用字符串指向员工和单据，不加回 Employee 的关系，避免动现有查询和内存测试桩。 |
| DecisionRequest | 新表 | 选项至少两个、推荐项、催办时点。只有 MD 能标 `DECIDED`。 |
| 工作日历 | 新表 `BusinessCalendar`，并读取已有 `Holiday` | 快照里写「没有节假日表」已过时。 |
| 报价期限、有效期、版本、东升确认 | `ServiceOrder.customerQuoteDeadline` `quoteValidUntil` `quoteVersion` `quoteApprovedById` `quoteApprovedAt` | 新增。`quoteSentAt` `marginApproval` 仍是原字段。 |
| 毛利下限 50% | 改口径 | 代码按业务模式：维修 50%、合作维修 33%、维保 50%、项目 20%、内贸 20%、外贸 10%（`DEFAULT_MARGIN_FLOOR`）。配置 `quote.margin_floor` 默认 50，`quote.use_mode_floors` 默认开，所以监测用模式底线，不用一刀切 50%。Q12 的「一律 50%」会把贸易单天天标红，和规则 28 冲突，按代码。 |
| 所有报价都要东升确认 | `quote.require_ds_for_all` 默认开 | 只在 `LOOP_ENGINE=on` 时拦住「标成已发出」。影子模式只记 V-1，不改现有保存。低于模式底线仍走原来的 `marginApproval`。 |
| 丢单原因 | 已有 `QuoteDecline.reason`（PRICE/REPLACE/LEAD_TIME/SELF/OTHER） | 闭环关档另允许 `NO_REPLY`。渠道记在 `Loop.closeChannel`，不改拒绝报价那张表的枚举。 |
| 报价行成本来源 | `QuoteLine.costSourceType` 等 | 新增，可空。`unitCost` `costRef` 保留。 |
| 客户已下 PO | 改口径 | 没有单独字段。判定：状态已过报价，或 `quoteConfirmedAt` 有值，或 `poLines` 非空。 |
| 供应商邀请 | 新表 `RfqInvite`；`PurchaseInquiry.rfqType` | `SupplierQuote` 仍是收到的报价。`serviceOrderId` 已有，不另加 `linkedServiceOrderId`。 |
| 采购货期 | 已有 `PurchaseOrder.expectedAt` | 不另加 `promisedDeliveryDate`。 |
| 供应商确认、到货 | `supplierConfirmedAt` `arrivedAt` 新增 | 现有入库 `StockMovement`（direction IN）既是到货也是入库。`arrivedAt` 空着时不做「到货未入库」，避免把正常入库报成漏记。 |
| 承运人 | `StockMovement.carrier` 新增；已有 `counterpartySigned` | 委外交接时间仍用 `SUBCONTRACT_OUT` 的 `movedAt`。 |
| 约定交期 | `ServiceOrder.agreedDeliveryDate` 新增 | `DeliveryNote.deliverOn` 是计划送货日，不等于客户约定交期。 |
| 对账单状态 | `MonthlyStatement.confirmStatus` `sentAt` | 已有单据。供应商对账是新表 `SupplierStatement`。差异是 `StatementDiff`。 |
| 维修结果、返修、挂账、交还、运行确认 | `ServiceOrder` 上对应的可空列 | `transferredFromId` 是转合作维修，不是返修，所以返修用 `isRework` + `originalOrderId`。 |
| 保修起算 | 已有 `Acceptance.warrantyStart` | 规则函数 `warrantyStart(returnedAt)` 用交还日。不自动改历史验收行。 |
| 根因 | 新表 `RcaReport` | 关闭要 `sopRef`；`rca.require_ds_ack` 默认要东升确认（Q16）。 |
| 报价变动 | `QuoteChange` `QuoteCostEventLog` `QuoteChangeLog` | 低于阈值只写日志（Q14）。已下 PO 的涨价不重算售价，只记日志（Q10）。 |
| 承诺付款日、暂停赊账 | `Invoice.promisedPayDate`；`Customer.creditHold` | 暂停赊账只有决策选项 B 且状态 `DECIDED` 能写。 |
| 工时 | 已有 `RepairJob.laborHours` 为实际；`estimatedLaborHours` 新增 | 加价没有事先书面同意则拒绝（`LABOR_SURCHARGE_NO_PRIOR_CONSENT`）。 |
| 招聘 | 已有 `Candidate` `CandidateEvent` | 不新建第二套候选人。职责标签 `Employee.duties` 含 `RECRUITER`，不改 `EmployeeRole`。采购职责同理，角色仍是 `PURCHASING`。 |
| 无设备的闭环 | 改口径 | 招聘、对账单、没挂订单的询价允许 `assetCodes` 为空，改带客户、供应商或候选人。规则 1 的现有写入没有一条总闸会挡住这些表。 |
| 催款锚点 | 已有 `Invoice`（IVTH） | 不用税票 `TaxInvoice` 的到期日，税票上没有。 |
| 升级对象 | 已有 `Employee.managerId` | 没有上级则到 MD（Q4）。 |
| 审计 | 已有 `AuditLog` | 规则、配置、决定、反馈都写一条。 |

## 和说明书建议值不同、按代码保留的

1. 毛利不用单一 50%，用各模式已有底线。配置可以关掉 `quote.use_mode_floors` 改回一刀切。
2. 提醒的周六默认休息，加班的周六仍上班。两套日历不合并。
3. 到货和入库没有分开的历史数据。新列 `arrivedAt` 只对以后填了的采购单生效。
4. 旧单据服务在事务里不逐个发 `LoopEvent`。扫描是规格里的兜底，去重键保证和事件路径不会各写一条。`LoopEvent` 表留着，给以后的写入点用。
5. ADMIN 这个角色在权限里已经当成销售。技术配置由 MD 保存，和现在的 `/admin` 权限一致。
