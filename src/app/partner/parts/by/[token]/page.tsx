import { redirect } from "next/navigation";
import { currentPartner, partnerSession } from "@/server/auth";
import { partsNoOfToken } from "@/server/parts-desk";

export const dynamic = "force-dynamic";

/** From the link's「登录填写」: signed in → straight to that inquiry's form; not signed in → the sign-in, then back here. */
export default async function PartsByToken({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!(await partnerSession())) redirect(`/partner/login?next=${encodeURIComponent(`/partner/parts/by/${token}`)}`);
  const no = await partsNoOfToken(await currentPartner(), token);
  redirect(no ? `/partner/parts/${no}` : "/partner/parts");
}
