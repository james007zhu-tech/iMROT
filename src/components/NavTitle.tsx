import { getTranslations } from "next-intl/server";

/**
 * A list page is called what the menu calls it (朱总 2026-11-29: "表单名称也就是前缀，要和左边菜单栏对应起来，例如设备档案
 * 应该是 设备档案 ATH"): the heading is the menu label itself, prefix and all, so a page is found where its name says.
 */
export async function NavTitle({ k }: { k: string }) {
  const n = await getTranslations("nav");
  return <>{n(k)}</>;
}
