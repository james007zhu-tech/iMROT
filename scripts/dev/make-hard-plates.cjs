/**
 * 第二遍放大读序列号 — the hard nameplates of its test set (朱总 2026-12-03). Invented plates of invented makers,
 * drawn the way the difficult photos look: the plate is a small part of a large picture, tilted, and the serial number
 * is stamped (low contrast), far away, or handwritten under a glare. Writes JPEGs and cases.json to fixtures/serial/.
 *   node scripts/dev/make-hard-plates.cjs      
 */
const { chromium } = require("playwright");
const fs = require("node:fs"), path = require("node:path");
const OUT = path.join(__dirname, "fixtures", "serial");
const body = (w, h, inner) => `<html><body style="margin:0;width:${w}px;height:${h}px;overflow:hidden;position:relative;background:radial-gradient(circle at 30% 25%,#5b6a66 0,#39443f 45%,#1f2623 100%)">
<div style="position:absolute;inset:0;background:repeating-linear-gradient(97deg,rgba(255,255,255,.035) 0 3px,rgba(0,0,0,.05) 3px 9px)"></div>
<div style="position:absolute;left:-200px;top:${Math.round(h * 0.55)}px;width:${w + 400}px;height:${Math.round(h * 0.2)}px;background:linear-gradient(#2a312e,#4a5550 40%,#262c2a);transform:rotate(-2deg)"></div>${inner}</body></html>`;
const plate = (css, rows, foot) => `<div style="position:absolute;${css};box-sizing:border-box;padding:22px 26px;border-radius:10px;border:3px solid #6f7675;background:linear-gradient(115deg,#c9cdcc 0,#e9ecea 38%,#b9bdbb 62%,#d8dbd9 100%);box-shadow:0 8px 30px rgba(0,0,0,.5);font-family:'DejaVu Sans','Noto Sans CJK SC',sans-serif;color:#141414">${rows}<div style="margin-top:8px;font-size:9px;color:#555">${foot}</div></div>`;
const cell = (k, v, extra = "") => `<span style="display:inline-block;border:1.5px solid #333;padding:3px 8px;margin:3px 4px 3px 0;${extra}"><span style="font-size:.72em;color:#333">${k}</span> <b>${v}</b></span>`;
const SAMPLE = "SAMPLE — invented plate for software testing";
const scenes = [
  { id: "hard-stamped", w: 3200, h: 2400, serial: "24H0871953", note: "the serial number is stamped into the No. box: low contrast, uneven; the plate is a quarter of the picture and tilted",
    html: (s) => plate("left:1650px;top:1250px;width:860px;transform:rotate(-5deg);font-size:25px", `<div style="font-size:30px;font-weight:800;letter-spacing:1px">SAMPLE MOTOR WORKS</div><div style="font-size:19px;margin-bottom:6px">3~ INDUCTION MOTOR &nbsp; IEC 60034-1</div>${cell("TYPE", "SMW 132S-4")}${cell("kW", "5.5")}${cell("V", "380 Δ")}${cell("A", "11.6")}<br>${cell("Hz", "50")}${cell("r/min", "1455")}${cell("cos φ", "0.83")}${cell("IP", "55")}${cell("Ins.", "F")}<br><span style="display:inline-block;border:1.5px solid #333;padding:3px 8px;margin:3px 4px 3px 0;min-width:420px"><span style="font-size:.72em;color:#333">No.</span> <span style="font-family:'DejaVu Sans Mono',monospace;font-size:31px;letter-spacing:5px;color:rgba(70,74,73,.42);text-shadow:1px 1px 0 rgba(255,255,255,.75),-1px -1px 0 rgba(0,0,0,.28)">${s.split("").map((c, i) => `<span style="display:inline-block;transform:translateY(${[0, 2, -1, 1, -2, 0, 2, -1, 1, 0][i % 10]}px) rotate(${[0, 2, -2, 1, 0, -1, 2, 0, -2, 1][i % 10]}deg)">${c}</span>`).join("")}</span></span>${cell("kg", "63")}`, SAMPLE) },
  { id: "hard-tiny", w: 4000, h: 3000, serial: "K7-3391056", note: "the plate is a tenth of the picture's width and the number is stamped: scaled down for the first reading it is a smudge",
    html: (s) => plate("left:2650px;top:1850px;width:400px;transform:rotate(4deg);font-size:11px;padding:9px 11px;border-width:2px", `<div style="font-size:13px;font-weight:800">SAMPLE MOTOR WORKS</div>${cell("TYPE", "SMW 100L-4")}${cell("kW", "2.2")}${cell("V", "380")}<br>${cell("A", "4.9")}${cell("Hz", "50")}${cell("r/min", "1430")}${cell("IP", "55")}<br><span style="display:inline-block;border:1.5px solid #333;padding:3px 8px;margin:3px 4px 3px 0;min-width:230px"><span style="font-size:.72em;color:#333">No.</span> <span style="font-family:'DejaVu Sans Mono',monospace;font-size:14px;letter-spacing:2px;color:rgba(70,74,73,.5);text-shadow:1px 1px 0 rgba(255,255,255,.7),-1px -1px 0 rgba(0,0,0,.25)">${s}</span></span>`, "SAMPLE — invented") },
  { id: "hard-far", w: 4000, h: 3000, serial: "3G-552107-A", note: "taken from far away: the whole plate is a seventh of the picture's width, the serial number a few pixels high once the photo is scaled down",
    html: (s) => plate("left:620px;top:540px;width:560px;transform:rotate(3deg);font-size:15px;padding:12px 14px", `<div style="font-size:18px;font-weight:800">SAMPLE DRIVES &amp; MOTORS</div><div style="font-size:11px">Three-phase motor</div>${cell("Type", "SDM-160M-4")}${cell("kW", "11")}${cell("V", "400")}${cell("A", "21.5")}<br>${cell("Hz", "50")}${cell("min⁻¹", "1470")}${cell("IP", "55")}<br>${cell("Ser.No.", s)}${cell("Year", "2023")}`, SAMPLE) },
  { id: "hard-handwritten", w: 3000, h: 4000, serial: "D2309-4417", note: "a Chinese motor plate: the number is written by hand into the 编号 box and a glare lies across the plate",
    html: (s) => plate("left:980px;top:2150px;width:900px;transform:rotate(-3deg);font-size:26px", `<div style="font-size:32px;font-weight:800">三相异步电动机</div><div style="font-size:18px;margin-bottom:6px">示例电机制造厂 SAMPLE MOTOR FACTORY &nbsp; GB/T 755</div>${cell("型号", "YE3-160L-4")}${cell("功率", "15 kW")}${cell("电压", "380 V")}<br>${cell("电流", "29.6 A")}${cell("转速", "1470 r/min")}${cell("频率", "50 Hz")}<br>${cell("接法", "Δ")}${cell("防护等级", "IP55")}${cell("绝缘等级", "F")}<br><span style="display:inline-block;border:1.5px solid #333;padding:3px 8px;margin:3px 4px 3px 0;min-width:430px"><span style="font-size:.72em;color:#333">编号</span> <span style="font-family:'DejaVu Serif',serif;font-style:italic;font-size:36px;color:#1c2f6b;opacity:.72">${s.split("").map((c, i) => `<span style="display:inline-block;transform:translateY(${[1, -3, 2, 0, -2, 3, -1, 2, 0, -2][i % 10]}px) rotate(${[-6, 4, -3, 7, -5, 2, -4, 6, -2, 5][i % 10]}deg) scale(${[1, 1.08, 0.94, 1.05, 0.97][i % 5]})">${c}</span>`).join("")}</span></span>${cell("出厂日期", "2023.09")}<div style="position:absolute;left:-40px;top:150px;width:1000px;height:150px;background:linear-gradient(100deg,transparent 0,rgba(255,255,255,.55) 45%,rgba(255,255,255,.75) 55%,transparent 100%);transform:rotate(-14deg);pointer-events:none"></div>`, SAMPLE) },
];
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const b = await chromium.launch();
  for (const s of scenes) {
    const pg = await b.newPage({ viewport: { width: s.w, height: s.h }, deviceScaleFactor: 1 });
    await pg.setContent(body(s.w, s.h, s.html(s.serial)));
    await pg.screenshot({ path: path.join(OUT, `${s.id}.jpg`), type: "jpeg", quality: 78 });
    await pg.close();
  }
  await b.close();
  fs.writeFileSync(path.join(OUT, "cases.json"), JSON.stringify(scenes.map((s) => ({ id: s.id, file: `${s.id}.jpg`, serial: s.serial, note: s.note })), null, 1) + "\n");
  console.log(`wrote ${scenes.length} plates to ${OUT}`);
})();
