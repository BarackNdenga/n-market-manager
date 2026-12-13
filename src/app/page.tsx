import { redirect } from "next/navigation";
import { getServerAuth } from "@/server/auth/server";
import { needsSetup } from "@/server/modules/admin";

export const dynamic = "force-dynamic";

export default async function Home() {
  const a = await getServerAuth();
  if (a) redirect(a.user.role === "super_admin" ? "/plateforme" : "/dashboard");
  if (await needsSetup()) redirect("/setup");
  redirect("/login");
}
