/**
 * 供货品类 (朱总 2026-12-20: "我希望有他们的主要“品类”，例如我要找IGBT的供应商的时候，很快能够知道谁是合适的供应商，哪些是主力").
 * A supplier carries a few 品类 from one pool; for each it may be marked 主力. The pool has the other ways people write
 * the same thing (功率模块, igbt模块, IGBT → one tag), and for a few kinds the look of a maker's number (FP40R12KT3 is an
 * IGBT module). A tag outside the pool is allowed — after the person has seen the ones that look like it.
 */
export type CategoryDef = { tag: string; also: string[]; part?: RegExp };
export const CATEGORY_POOL: CategoryDef[] = [
  { tag: "IGBT/功率模块", also: ["igbt", "功率模块", "igbt模块", "power module"], part: /\b(FP|FF|FS|FZ|BSM|SKM|SKIIP|SEMIX|7MBR|6MBI|2MBI|1MBI|6MBP|7MBP|CM\d{2,4}|PM\d{2,4}|MG\d{2,4}|2DI|QM\d{2,3})[A-Z0-9-]{3,}/i },
  { tag: "IPM", also: ["ipm", "智能功率模块"] },
  { tag: "整流桥/可控硅", also: ["整流桥", "可控硅", "晶闸管", "二极管", "rectifier", "thyristor", "scr", "diode"] },
  { tag: "电容", also: ["电容", "电解电容", "capacitor"] },
  { tag: "驱动板/电路板", also: ["驱动板", "电路板", "控制板", "主板", "电源板", "driver board", "control board", "circuit board"] },
  { tag: "PCB 打样", also: ["pcb", "打样", "线路板"] },
  { tag: "电子元器件", also: ["元器件", "电子元件", "芯片", "ic", "光耦", "电阻", "components", "semiconductor"] },
  { tag: "变频器整机", also: ["变频器", "vfd", "inverter", "ac drive", "frequency converter"] },
  { tag: "伺服", also: ["伺服", "servo"] },
  { tag: "PLC/HMI", also: ["plc", "hmi", "触摸屏", "人机界面"] },
  { tag: "传感器/编码器", also: ["传感器", "编码器", "sensor", "encoder", "光电开关", "接近开关"] },
  { tag: "电机", also: ["电机", "马达", "motor"] },
  { tag: "电机维修", also: ["电机维修", "绕线", "rewind", "rewinding", "motor repair"] },
  { tag: "轴承", also: ["轴承", "bearing"] },
  { tag: "气动/液压", also: ["气动", "液压", "气缸", "电磁阀", "pneumatic", "hydraulic", "valve"] },
  { tag: "低压电器", also: ["低压电器", "断路器", "接触器", "继电器", "breaker", "contactor", "relay", "switchgear"] },
  { tag: "电源", also: ["电源", "开关电源", "power supply", "ups"] },
  { tag: "线缆/连接器", also: ["线缆", "电缆", "连接器", "端子", "cable", "wire", "connector", "terminal"] },
  { tag: "风扇/散热", also: ["风扇", "散热", "fan", "heatsink", "cooling"] },
  { tag: "标准件/五金", also: ["标准件", "五金", "螺丝", "紧固件", "hardware", "fastener", "bolt", "screw"] },
  { tag: "工具/仪表", also: ["工具", "仪表", "仪器", "万用表", "tool", "meter", "instrument"] },
  { tag: "控制柜/箱体", also: ["控制柜", "电柜", "箱体", "柜体", "cabinet", "enclosure", "panel"] },
  { tag: "机加工/钣金", also: ["机加工", "钣金", "喷涂", "喷粉", "machining", "sheet metal", "powder coating", "fabrication"] },
  { tag: "包装/耗材", also: ["包装", "耗材", "吨袋", "保温", "润滑脂", "grease", "packaging", "consumable"] },
  { tag: "物流/运输", also: ["物流", "运输", "快递", "货运", "logistics", "freight", "shipping", "courier", "transport"] },
];
const fold = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const ascii = (s: string) => /^[\x20-\x7e]+$/.test(s);
/** does the text name this word? Latin words need a word boundary ("ic" is not in "electric"); Chinese is found anywhere */
const names = (hay: string, word: string) => (ascii(word) ? new RegExp(`(^|[^a-z0-9])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(s|es)?([^a-z0-9]|$)`).test(hay) : hay.includes(word));

/** The pool's tag for what was typed — its own name or one of its other names; otherwise the words as typed (a new tag). */
export function canonCategory(typed: string): string {
  const k = fold(typed);
  if (!k) return "";
  const hit = CATEGORY_POOL.find((c) => fold(c.tag) === k || c.tag.split("/").some((p) => fold(p) === k) || c.also.some((a) => fold(a) === k));
  // typed in the language of the page: the tag's own English or Thai name (or one side of "A / B") is the tag
  const named = hit ? undefined : Object.entries(TAG_NAMES).find(([, n]) => [n.en, n.th].some((v) => fold(v) === k || v.split("/").some((p) => fold(p) === k)))?.[0];
  if (named) return named;
  return hit ? hit.tag : typed.normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, 40);
}
/** Pool tags a piece of text points at — what a file's 品牌 / 产品 / 备注 say it sells, or what a PRTH line asks for. Candidates, never facts. */
export function categoriesInText(text: string | null | undefined): string[] {
  const hay = fold(text ?? "");
  if (!hay) return [];
  const out = CATEGORY_POOL.filter((c) => [c.tag, ...c.tag.split("/"), ...c.also].some((w) => fold(w).length > 1 && names(hay, fold(w))) || (c.part && c.part.test(text ?? ""))).map((c) => c.tag);
  // the narrower tag wins over the general one it contains: 电机维修 is not also 电机, an IGBT module is not just "模块"
  return out.filter((t) => !(t === "电机" && out.includes("电机维修") && !/电机(?!维修)|motor(?! repair)/i.test(hay.replace(/电机维修|motor repair/g, ""))));
}
/** Pool tags and tags in use that look like a new one — shown before a new tag is made. */
export function similarCategories(typed: string, inUse: string[] = []): string[] {
  const k = fold(typed);
  if (k.length < 2) return [];
  const all = [...new Set([...CATEGORY_POOL.map((c) => c.tag), ...inUse])];
  return all.filter((t) => { const f = fold(t); return f !== k && (f.includes(k) || k.includes(f) || t.split("/").some((p) => fold(p).includes(k) || k.includes(fold(p))) || (CATEGORY_POOL.find((c) => c.tag === t)?.also ?? []).some((a) => fold(a).includes(k) || k.includes(fold(a)))); }).slice(0, 5);
}
/** Clean a set of tags as chosen: canonical, no doubles, at most 12; 主力 only among them. */
export function cleanCategories(cats: string[], main: string[] = []) {
  const categories = [...new Set(cats.map(canonCategory).filter(Boolean))].slice(0, 12);
  return { categories, mainCategories: [...new Set(main.map(canonCategory))].filter((m) => categories.includes(m)) };
}
type Tagged = { categories: string[]; mainCategories: string[] };
/** Does a search word find this supplier by its 品类 (the tag, one of its other names, or a part of it)? */
export function wordHitsCategory(word: string, s: Tagged): string | null {
  const k = fold(word);
  if (k.length < 2) return null;
  return s.categories.find((t) => { const f = fold(t); const def = CATEGORY_POOL.find((c) => c.tag === t); return f.includes(k) || (def?.also ?? []).some((a) => fold(a) === k || (k.length > 2 && fold(a).includes(k))); }) ?? null;
}
/** 主力 first, then the others that carry the tag. */
export const mainFirst = <T extends Tagged>(rows: T[], tags: string[]) => [...rows].sort((a, b) => Number(tags.some((t) => b.mainCategories.includes(t))) - Number(tags.some((t) => a.mainCategories.includes(t))));

/**
 * 关系类型 (采购反馈 2026-12-20: 西门子泰国是合作伙伴，不只是供应商): what a company on the supplier list is to us. A few
 * fixed kinds, several may hold at once (原厂 and 合作伙伴). Not the same as 合作维修 (isPartner), which is who repairs for us.
 */
export const RELATIONS = ["MANUFACTURER", "AUTHORIZED", "DISTRIBUTOR", "TRADER", "PARTNER", "REPAIRER", "PLATFORM"] as const;
export type Relation = (typeof RELATIONS)[number];
const RELATION_WORDS: Record<Relation, string[]> = { MANUFACTURER: ["原厂", "厂家", "manufacturer", "oem"], AUTHORIZED: ["授权代理", "代理", "authorized", "agent"], DISTRIBUTOR: ["经销商", "distributor", "dealer"], TRADER: ["贸易商", "trader", "trading"], PARTNER: ["合作伙伴", "伙伴", "partner"], REPAIRER: ["第三方维修", "维修商", "repairer", "repair shop"], PLATFORM: ["线上平台", "平台", "platform", "淘宝", "1688", "lazada", "shopee"] };
export function canonRelation(typed: string): Relation | null {
  const k = fold(typed);
  return RELATIONS.find((r) => r.toLowerCase() === k || RELATION_WORDS[r].some((w) => fold(w) === k)) ?? null;
}
export const cleanRelations = (xs: string[]): Relation[] => [...new Set(xs.map(canonRelation).filter((x): x is Relation => !!x))];

/**
 * 品类的名字要跟着界面语言走 (朱总 2026-12-29: "供应商页面的英文版没有翻译他们的 tag，例如整流桥，英文版还是整流桥，要完整翻译").
 * A tag is stored once, as written in the pool (Chinese); what is shown follows the language of the page. The pool and
 * the tags already in use are named here; a tag a person adds later is translated when it is saved and kept in the
 * dictionary (group `supplierTag`) — until then it shows as typed.
 */
export const TAG_NAMES: Record<string, { en: string; th: string }> = {
  "IGBT/功率模块": { en: "IGBT / power modules", th: "IGBT / เพาเวอร์โมดูล" },
  "IPM": { en: "IPM", th: "IPM" },
  "整流桥/可控硅": { en: "Rectifiers / thyristors", th: "บริดจ์เรียงกระแส / ไทริสเตอร์" },
  "电容": { en: "Capacitors", th: "คาปาซิเตอร์" },
  "驱动板/电路板": { en: "Driver / circuit boards", th: "บอร์ดไดรฟ์ / แผงวงจร" },
  "PCB 打样": { en: "PCB prototyping", th: "ทำต้นแบบ PCB" },
  "电子元器件": { en: "Electronic components", th: "ชิ้นส่วนอิเล็กทรอนิกส์" },
  "变频器整机": { en: "Complete VFDs", th: "อินเวอร์เตอร์ทั้งเครื่อง" },
  "伺服": { en: "Servo", th: "เซอร์โว" },
  "PLC/HMI": { en: "PLC / HMI", th: "PLC / HMI" },
  "传感器/编码器": { en: "Sensors / encoders", th: "เซนเซอร์ / เอ็นโค้ดเดอร์" },
  "电机": { en: "Motors", th: "มอเตอร์" },
  "电机维修": { en: "Motor repair", th: "ซ่อมมอเตอร์" },
  "轴承": { en: "Bearings", th: "ตลับลูกปืน" },
  "气动/液压": { en: "Pneumatics / hydraulics", th: "นิวเมติกส์ / ไฮดรอลิกส์" },
  "低压电器": { en: "Low-voltage switchgear", th: "อุปกรณ์ไฟฟ้าแรงต่ำ" },
  "电源": { en: "Power supplies", th: "เพาเวอร์ซัพพลาย" },
  "线缆/连接器": { en: "Cables / connectors", th: "สายไฟ / คอนเนคเตอร์" },
  "风扇/散热": { en: "Fans / cooling", th: "พัดลม / ระบายความร้อน" },
  "标准件/五金": { en: "Fasteners / hardware", th: "สกรูน็อต / ฮาร์ดแวร์" },
  "工具/仪表": { en: "Tools / instruments", th: "เครื่องมือ / เครื่องมือวัด" },
  "控制柜/箱体": { en: "Control cabinets / enclosures", th: "ตู้คอนโทรล / ตู้เหล็ก" },
  "机加工/钣金": { en: "Machining / sheet metal", th: "งานกลึง / งานโลหะแผ่น" },
  "包装/耗材": { en: "Packaging / consumables", th: "บรรจุภัณฑ์ / วัสดุสิ้นเปลือง" },
  "物流/运输": { en: "Logistics / transport", th: "โลจิสติกส์ / ขนส่ง" },
  // in use on supplier files, outside the pool
  "保温材料": { en: "Thermal insulation", th: "วัสดุฉนวนกันความร้อน" },
  "加热管": { en: "Heating elements", th: "ฮีตเตอร์แท่ง" },
  "实验室耗材": { en: "Lab consumables", th: "วัสดุสิ้นเปลืองห้องแล็บ" },
  "密封件": { en: "Seals", th: "ซีล" },
  "机器人润滑脂": { en: "Robot grease", th: "จาระบีหุ่นยนต์" },
  "机器人维修": { en: "Robot repair", th: "ซ่อมหุ่นยนต์" },
  "焊接耗材": { en: "Welding consumables", th: "วัสดุสิ้นเปลืองงานเชื่อม" },
  "真空泵/气泵": { en: "Vacuum / air pumps", th: "ปั๊มสุญญากาศ / ปั๊มลม" },
  "磁力棒": { en: "Magnetic bars", th: "แท่งแม่เหล็ก" },
  "起重设备": { en: "Lifting equipment", th: "อุปกรณ์ยก" },
  "软管": { en: "Hoses", th: "ท่ออ่อน / สายยาง" },
  "铜剂/合金材料": { en: "Copper compounds / alloys", th: "สารทองแดง / โลหะผสม" },
};
/** The name of a tag in the language of the page: Chinese is the tag itself; `more` = names kept in the dictionary for tags added later. */
export function tagName(tag: string, locale: string, more?: Record<string, string>): string {
  if (locale !== "en" && locale !== "th") return tag;
  return TAG_NAMES[tag]?.[locale] ?? more?.[tag] ?? tag;
}
