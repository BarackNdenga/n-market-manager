import { handleRequest } from "@/server/api/router";
import "@/server/api/routes";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Ctx = { params: Promise<{ path: string[] }> };
const h = async (req: Request, c: Ctx) => handleRequest(req, (await c.params).path);

export const GET = h;
export const POST = h;
export const PATCH = h;
export const PUT = h;
export const DELETE = h;
