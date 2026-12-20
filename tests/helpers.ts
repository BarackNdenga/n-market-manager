import { sql, eq } from "drizzle-orm";
import { db } from "@/db";
import { tenants } from "@/db/schema";
import { createTenant } from "@/server/modules/admin";
import { ALL_PERMISSIONS } from "@/lib/permissions";
import type { Ctx } from "@/server/lib/core";
import { users } from "@/db/schema";

export const PASSWORD = "Motdepasse-Test1";
export const uid = () => Math.random().toString(36).slice(2, 8);

export async function newTenant(label = "Test") {
  const id = uid();
  const r = await createTenant({ name: `${label} ${id}`, country: "CD", fxRate: 2800, adminName: `Admin ${id}`, adminEmail: `admin-${id}@test.local`, adminPassword: PASSWORD });
  const ctx: Ctx = { tenantId: r.tenant.id, workspaceId: r.workspaceId, userId: r.admin.id, userName: `Admin ${id}`, role: "company_admin", permissions: ALL_PERMISSIONS };
  return { tenantId: r.tenant.id, workspaceId: r.workspaceId, ctx, email: r.admin.email };
}

export async function purgeTenant(tenantId: string) {
  await db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.allow_purge', 'on', true)`);
    await tx.delete(tenants).where(eq(tenants.id, tenantId));
  });
}
export { users };
