/**
 * 联系人籍贯 (朱总 2027-01-01: "给联系人加上籍贯，注意需要国家、省份/州、城市、县区，其中国家和省份是必填"). Where a contact person
 * comes from — country, province / state, city, county / district. Country and province are required wherever a
 * contact's file is written or changed by hand; a contact caught in passing (the person at the gate on a delivery, a
 * portal sign-up) has none yet and reads 籍贯待补. Pure: no I/O.
 */
export const ORIGIN_COUNTRIES = [
  ["TH", "泰国", "Thailand", "ไทย"], ["CN", "中国", "China", "จีน"], ["MY", "马来西亚", "Malaysia", "มาเลเซีย"], ["VN", "越南", "Vietnam", "เวียดนาม"],
  ["MM", "缅甸", "Myanmar", "เมียนมา"], ["LA", "老挝", "Laos", "ลาว"], ["KH", "柬埔寨", "Cambodia", "กัมพูชา"], ["SG", "新加坡", "Singapore", "สิงคโปร์"],
  ["ID", "印度尼西亚", "Indonesia", "อินโดนีเซีย"], ["PH", "菲律宾", "Philippines", "ฟิลิปปินส์"], ["JP", "日本", "Japan", "ญี่ปุ่น"], ["KR", "韩国", "South Korea", "เกาหลีใต้"],
  ["IN", "印度", "India", "อินเดีย"], ["TW", "中国台湾", "Taiwan, China", "ไต้หวัน (จีน)"], ["HK", "中国香港", "Hong Kong, China", "ฮ่องกง (จีน)"],
  ["DE", "德国", "Germany", "เยอรมนี"], ["US", "美国", "United States", "สหรัฐอเมริกา"], ["GB", "英国", "United Kingdom", "สหราชอาณาจักร"], ["OTHER", "其他", "Other", "อื่น ๆ"],
] as const;
export type OriginCountry = (typeof ORIGIN_COUNTRIES)[number][0];
const CODES = new Set<string>(ORIGIN_COUNTRIES.map((c) => c[0]));

export const countryName = (code: string | null | undefined, locale: string): string => {
  const c = ORIGIN_COUNTRIES.find((x) => x[0] === code);
  return c ? (locale === "zh" ? c[1] : locale === "th" ? c[3] : c[2]) : code ?? "";
};

/** Suggestions for the province / state box (typing anything else is fine): China's provinces and Thailand's. */
export const PROVINCE_HINTS: readonly string[] = [
  "湖南", "湖北", "广东", "广西", "浙江", "江苏", "上海", "北京", "天津", "重庆", "四川", "云南", "贵州", "福建", "江西", "安徽", "山东", "山西", "河南", "河北", "陕西", "甘肃", "青海", "宁夏", "新疆", "西藏", "内蒙古", "辽宁", "吉林", "黑龙江", "海南",
  "Bangkok", "Rayong", "Chonburi", "Chachoengsao", "Samut Prakan", "Pathum Thani", "Nonthaburi", "Ayutthaya", "Saraburi", "Prachinburi", "Nakhon Ratchasima", "Khon Kaen", "Udon Thani", "Chiang Mai", "Chiang Rai", "Lampang", "Phitsanulok", "Nakhon Sawan", "Ubon Ratchathani", "Buriram", "Surin", "Sisaket", "Roi Et", "Maha Sarakham", "Kalasin", "Sakon Nakhon", "Nakhon Phanom", "Nong Khai", "Loei", "Chaiyaphum", "Lopburi", "Suphan Buri", "Kanchanaburi", "Ratchaburi", "Nakhon Pathom", "Samut Sakhon", "Phetchaburi", "Prachuap Khiri Khan", "Chanthaburi", "Trat", "Sa Kaeo", "Nakhon Nayok", "Songkhla", "Surat Thani", "Nakhon Si Thammarat", "Phuket", "Krabi", "Trang", "Pattani", "Yala", "Narathiwat",
];

export interface Origin { originCountry?: string | null; originProvince?: string | null; originCity?: string | null; originDistrict?: string | null }
const clean = (v: unknown, max = 80) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, max) : "") || null;

/**
 * The four parts as they are stored, or the reason they cannot be: country (one of the list) and province are required.
 * `required: false` is for a contact caught in passing — then all four may be empty, but a province without a country is still refused.
 */
export function readOrigin(i: Origin, required = true): { ok: true; data: { originCountry: string | null; originProvince: string | null; originCity: string | null; originDistrict: string | null } } | { ok: false; error: "CONTACT_ORIGIN_REQUIRED" | "CONTACT_ORIGIN_COUNTRY_UNKNOWN" } {
  const country = clean(i.originCountry, 8)?.toUpperCase() ?? null, province = clean(i.originProvince), city = clean(i.originCity), district = clean(i.originDistrict);
  if (country && !CODES.has(country)) return { ok: false, error: "CONTACT_ORIGIN_COUNTRY_UNKNOWN" };
  const any = !!(country || province || city || district);
  if ((required || any) && (!country || !province)) return { ok: false, error: "CONTACT_ORIGIN_REQUIRED" };
  return { ok: true, data: { originCountry: country, originProvince: province, originCity: city, originDistrict: district } };
}

/** 籍贯 in one line: 中国 · 湖南 · 岳阳 · 华容 — empty when the contact has none yet. */
export const originText = (k: Origin, locale: string): string => (k.originCountry ? [countryName(k.originCountry, locale), k.originProvince, k.originCity, k.originDistrict].filter(Boolean).join(" · ") : "");
