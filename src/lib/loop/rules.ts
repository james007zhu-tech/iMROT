/** Rule catalogue seeded into ReminderRule. Thresholds live in ReminderConfig, not here. */
export interface RuleSeed {
  id: string;
  scenario: string;
  trigger: string;
  recipientRole: string;
  templateKey: string;
  severity: "INFO" | "WARN" | "URGENT";
  phase: "P0" | "P1" | "P2";
}

const r = (id: string, scenario: string, trigger: string, recipientRole: string, severity: RuleSeed["severity"], phase: RuleSeed["phase"], templateKey = "tpl" + id.replace(/[^A-Za-z0-9]/g, "")): RuleSeed =>
  ({ id, scenario, trigger, recipientRole, templateKey, severity, phase });

export const RULES: RuleSeed[] = [
  r("G1", "GENERAL", "SWEEP_CONDITION", "OWNER", "WARN", "P0", "tplG1"),
  r("G2", "GENERAL", "TIME_AFTER_DATE", "OWNER", "WARN", "P0", "tplG2"),
  r("G3", "GENERAL", "SWEEP_CONDITION", "OWNER", "WARN", "P0", "tplG3"),
  r("G6", "GENERAL", "VALIDATION", "OWNER", "WARN", "P0", "tplG6"),
  r("D1", "DECISION", "EVENT", "DONGSHENG", "INFO", "P0", "tplD1"),
  r("D2", "DECISION", "TIME_AFTER_DATE", "REQUESTER", "WARN", "P0", "tplD2"),
  r("D3", "DECISION", "EVENT", "REQUESTER", "INFO", "P0", "tplD3"),
  r("COL-N0", "COLLECTION", "EVENT", "FINANCE", "WARN", "P0", "tplColN0"),
  r("COL-N0b", "COLLECTION", "VALIDATION", "FINANCE", "WARN", "P0", "tplColN0b"),
  r("COL-N1", "COLLECTION", "TIME_BEFORE_DATE", "SALES", "WARN", "P0", "tplColN1"),
  r("COL-N2", "COLLECTION", "TIME_AFTER_DATE", "SALES", "WARN", "P0", "tplColN2"),
  r("COL-N2b", "COLLECTION", "TIME_AFTER_DATE", "SALES", "WARN", "P0", "tplColN2b"),
  r("COL-N3", "COLLECTION", "TIME_AFTER_DATE", "SALES", "WARN", "P0", "tplColN3"),
  r("COL-N4", "COLLECTION", "TIME_AFTER_DATE", "DONGSHENG", "URGENT", "P0", "tplColN4"),
  r("COL-N5", "COLLECTION", "TIME_AFTER_DATE", "DONGSHENG", "URGENT", "P0", "tplColN5"),
  r("COL-P", "COLLECTION", "TIME_AFTER_DATE", "SALES", "WARN", "P0", "tplColP"),
  r("COL-X", "COLLECTION", "EVENT", "SALES", "WARN", "P0", "tplColX"),
  r("Q1", "CUST_QUOTE", "TIME_BEFORE_DATE", "SALES", "WARN", "P1", "tplQ1"),
  r("Q2", "CUST_QUOTE", "SWEEP_CONDITION", "DONGSHENG", "INFO", "P1", "tplQ2"),
  r("Q3", "CUST_QUOTE", "TIME_AFTER_DATE", "SALES", "WARN", "P1", "tplQ3"),
  r("Q4", "CUST_QUOTE", "TIME_BEFORE_DATE", "SALES", "WARN", "P1", "tplQ4"),
  r("Q6", "CUST_QUOTE", "TIME_AFTER_DATE", "SALES", "URGENT", "P1", "tplQ6"),
  r("V-1", "CUST_QUOTE", "SWEEP_CONDITION", "DONGSHENG", "URGENT", "P1", "tplV1"),
  r("M3", "QUOTE_CHANGE", "EVENT", "DONGSHENG", "WARN", "P1", "tplM3"),
  r("M5", "QUOTE_CHANGE", "SWEEP_CONDITION", "SALES", "INFO", "P1", "tplM5"),
  r("QC-L", "QUOTE_CHANGE", "TIME_AFTER_STATE", "SALES", "WARN", "P1", "tplQcL"),
  r("R2", "REPAIR", "TIME_AFTER_STATE", "ENGINEER", "WARN", "P1", "tplR2"),
  r("R3", "REPAIR", "TIME_AFTER_STATE", "ENGINEER", "WARN", "P1", "tplR3"),
  r("R4", "REPAIR", "TIME_AFTER_STATE", "FINANCE", "WARN", "P1", "tplR4"),
  r("V-2", "REPAIR", "VALIDATION", "ENGINEER", "WARN", "P1", "tplV2"),
  r("W1", "REWORK", "TIME_AFTER_STATE", "SALES", "WARN", "P1", "tplW1"),
  r("W2", "REWORK", "TIME_AFTER_STATE", "SALES", "WARN", "P1", "tplW2"),
  r("W3", "REWORK", "TIME_BEFORE_DATE", "ENGINEER", "WARN", "P1", "tplW3"),
  r("W4", "REWORK", "TIME_AFTER_DATE", "DONGSHENG", "URGENT", "P1", "tplW4"),
  r("W5", "REWORK", "TIME_AFTER_DATE", "ENGINEER", "WARN", "P1", "tplW5"),
  r("W6", "REWORK", "VALIDATION", "SALES", "WARN", "P1", "tplW6"),
  r("S1", "SUP_RFQ", "TIME_BEFORE_DATE", "PURCHASER", "WARN", "P2", "tplS1"),
  r("S2", "SUP_RFQ", "TIME_AFTER_DATE", "PURCHASER", "WARN", "P2", "tplS2"),
  r("S3", "SUP_RFQ", "TIME_AFTER_STATE", "PURCHASER", "WARN", "P2", "tplS3"),
  r("S4", "SUP_RFQ", "TIME_AFTER_DATE", "PURCHASER", "WARN", "P2", "tplS4"),
  r("V-3", "SUP_RFQ", "EVENT", "PURCHASER", "WARN", "P2", "tplV3"),
  r("P1", "PURCHASE", "TIME_AFTER_STATE", "PURCHASER", "WARN", "P2", "tplP1"),
  r("P2", "PURCHASE", "TIME_AFTER_DATE", "PURCHASER", "WARN", "P2", "tplP2"),
  r("P3", "PURCHASE", "TIME_AFTER_DATE", "WAREHOUSE", "WARN", "P2", "tplP3"),
  r("P4", "PURCHASE", "TIME_AFTER_DATE", "FINANCE", "WARN", "P2", "tplP4"),
  r("O1", "SALES_ORDER", "TIME_BEFORE_DATE", "SALES", "WARN", "P2", "tplO1"),
  r("O2", "SALES_ORDER", "TIME_AFTER_STATE", "SALES", "WARN", "P2", "tplO2"),
  r("O3", "SALES_ORDER", "TIME_AFTER_STATE", "SALES", "WARN", "P2", "tplO3"),
  r("T1", "STATEMENT", "TIME_AFTER_STATE", "FINANCE", "WARN", "P2", "tplT1"),
  r("T2", "STATEMENT", "TIME_AFTER_DATE", "FINANCE", "WARN", "P2", "tplT2"),
  r("T3", "STATEMENT", "SWEEP_CONDITION", "FINANCE", "WARN", "P2", "tplT3"),
  r("H2", "RECRUIT", "TIME_BEFORE_DATE", "RECRUITER", "WARN", "P2", "tplH2"),
  r("H3", "RECRUIT", "TIME_AFTER_DATE", "RECRUITER", "WARN", "P2", "tplH3"),
  r("H4", "RECRUIT", "TIME_AFTER_DATE", "RECRUITER", "WARN", "P2", "tplH4"),
  r("H5", "RECRUIT", "TIME_AFTER_DATE", "RECRUITER", "WARN", "P2", "tplH5"),
  r("H7", "RECRUIT", "TIME_AFTER_DATE", "RECRUITER", "WARN", "P2", "tplH7"),
];
