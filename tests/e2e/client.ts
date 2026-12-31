/** Client HTTP de test : passe par le vrai routeur (session, droits, validation), sans serveur. */
import { expect } from "vitest";
import { handleRequest } from "@/server/api/router";
import "@/server/api/routes";
import { createUser } from "@/server/modules/admin";
import type { Ctx } from "@/server/lib/core";
import type { Role } from "@/lib/permissions";
import { PASSWORD, uid } from "../helpers";

const send = (method: string, path: string, body?: unknown, cookie = "") => handleRequest(new Request(`http://localhost:3000/api${path}`, {
  method, headers: { "content-type": "application/json", host: "localhost:3000", cookie }, body: body === undefined ? undefined : JSON.stringify(body),
}), path.split("?")[0].split("/").filter(Boolean));

export type Client = Awaited<ReturnType<typeof client>>;
export async function client(who: string | { ctx: Ctx }, role?: Role) {
  const email = typeof who === "string" ? who : `${role}-${uid()}@test.local`;
  if (typeof who !== "string") await createUser(who.ctx, { name: `Test ${role}`, email, role: role as "cashier", password: PASSWORD });
  const r = await send("POST", "/auth/login", { email, password: PASSWORD });
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
  const call = (method: string, path: string, body?: unknown) => send(method, path, body, cookie);
   
  const ok = async (method: string, path: string, body?: unknown): Promise<any> => { const x = await call(method, path, body); const j = await x.json(); expect(x.status, `${method} ${path} : ${JSON.stringify(j).slice(0, 400)}`).toBeLessThan(300); return j; };
  return { call, ok, email };
}
