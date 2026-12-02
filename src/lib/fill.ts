/**
 * 只填空栏 (朱总 2026-12-02): whether recognition may write into a field. It fills an empty field, replaces what
 * recognition itself wrote earlier, and sets a pick-list or tick box the person has not touched. What a person typed,
 * and what the record already held, stays; nothing is ever emptied.
 */
export function mayFillField(field: { value: string; /** the person typed or picked here */ touched: boolean; /** the value was written by recognition */ ai: boolean; /** a pick-list or a tick box */ pick: boolean }, incoming: string): boolean {
  if (!incoming.trim()) return false;
  if (field.touched) return false;
  if (field.ai || field.pick) return true;
  return !field.value.trim();
}
