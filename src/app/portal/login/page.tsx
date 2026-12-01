import { PortalLoginForm } from "@/components/PortalLoginForm";

export default async function PortalLogin({ searchParams }: { searchParams: Promise<{ e?: string; next?: string }> }) {
  const { e, next } = await searchParams;
  return <PortalLoginForm e={e} next={next} />;
}
