/**
 * Brands made where they are needed (朱总 2026-12-24: "料号要可以增加品牌，infineon 是常用的，要把这些常用的都加进去").
 * `ensureBrand` finds a brand by its name or code whatever the letter case, and makes it when it is not there — the
 * same brand is never made twice. `COMMON_PART_BRANDS` are the makers of the parts a drive / motor repair shop buys
 * every week; the release backfill adds the ones the library does not have yet.
 */
import { prisma } from "@/lib/db";

const codeFrom = (name: string, len: number) => name.normalize("NFKD").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, len) || "X";
const ci = (v: string) => ({ equals: v, mode: "insensitive" as const });

export async function ensureBrand(name: string) {
  const n = name.trim().replace(/\s+/g, " ").slice(0, 60);
  if (!n) throw new Error("BRAND_NEEDS_NAME");
  const have = await prisma.brand.findFirst({ where: { OR: [{ name: ci(n) }, { code: ci(n) }] } });
  if (have) return { brand: have, created: false };
  let code = codeFrom(n, 3);
  for (let i = 2; await prisma.brand.findUnique({ where: { code } }); i++) code = `${codeFrom(n, 3)}${i}`;
  return { brand: await prisma.brand.create({ data: { code, name: n } }), created: true };
}

/** Power semiconductors, capacitors, sensors, bearings, fuses and control gear — written as each maker writes its own name. */
export const COMMON_PART_BRANDS = [
  "Infineon", "SEMIKRON", "Fuji Electric", "Mitsubishi Electric", "IXYS", "Powerex", "Vishay", "STMicroelectronics", "onsemi", "Toshiba", "ROHM",
  "Texas Instruments", "Analog Devices", "Microchip", "NXP", "Broadcom", "Littelfuse", "Bussmann", "Mersen", "TDK EPCOS", "Nichicon", "Rubycon",
  "Nippon Chemi-Con", "KEMET", "Panasonic", "LEM", "Vicor", "MEAN WELL", "Omron", "Schneider Electric", "Phoenix Contact", "Weidmüller", "WAGO",
  "Yaskawa", "Inovance", "Allen-Bradley", "SKF", "NSK", "FAG", "NTN", "ebm-papst", "Sunon", "Heidenhain", "Tamagawa",
];
/** Adds the common makers the library lacks; returns how many were added. */
export async function addCommonBrands(): Promise<number> {
  let n = 0;
  for (const b of COMMON_PART_BRANDS) if ((await ensureBrand(b)).created) n++;
  return n;
}
