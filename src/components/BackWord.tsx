import { useTranslations } from "next-intl";
/** The one word on every back button: 返回 / Back / กลับ. */
export function BackWord() { return <>{useTranslations("common")("back")}</>; }
