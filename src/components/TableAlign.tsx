"use client";
/**
 * 表头跟着列对齐 (朱总 2026-12-30, POTH list: "金额和下面的数字要对起来，跑偏了"). `Table` draws every heading on the left, while a
 * column of money is set on the right — so the word 金额 stood far from its figures. Each page would have to remember to
 * right-align its own heading (a few do); instead the table looks at its own first rows once it is drawn and puts every
 * heading on the side its column is on. Nothing to remember on a new list.
 */
import { useEffect, useRef } from "react";

export function TableAlign() {
  const ref = useRef<HTMLTableColElement>(null);
  useEffect(() => {
    const table = ref.current?.closest("table");
    const heads = table?.tHead?.rows[0]?.cells, body = table?.tBodies[0];
    if (!heads || !body) return;
    const side: (string | undefined)[] = [];
    for (const row of [...body.rows].slice(0, 8)) {
      let col = 0;
      for (const cell of row.cells) {
        const span = cell.colSpan || 1;
        if (span === 1 && side[col] === undefined && (cell.textContent ?? "").trim()) { const a = getComputedStyle(cell).textAlign; side[col] = a === "right" || a === "end" ? "right" : a === "center" ? "center" : "left"; }
        col += span;
      }
    }
    side.forEach((a, i) => { if (a && a !== "left" && heads[i]) heads[i].style.textAlign = a; });
  });
  return <colgroup ref={ref} />;
}
