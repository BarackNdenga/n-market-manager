import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SESSION_COOKIE, authFromToken } from "./auth";

export async function getServerAuth() {
  const jar = await cookies();
  return authFromToken(jar.get(SESSION_COOKIE)?.value);
}
export async function requireAuth() {
  const a = await getServerAuth();
  if (!a) redirect("/login");
  return a;
}
