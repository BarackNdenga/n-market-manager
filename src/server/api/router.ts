/**
 * Moteur d'API REST : routage, authentification par session, RBAC, validation Zod, gestion d'erreurs.
 * Chaque route déclarée alimente aussi la documentation OpenAPI (/api/openapi.json).
 */
import { z, ZodError } from "zod";
import { SESSION_COOKIE, authFromToken, readCookie, type Auth } from "@/server/auth/auth";
import { AppError, type Ctx } from "@/server/lib/core";

export type Rc<B = unknown> = { req: Request; auth: Auth; ctx: Ctx; params: Record<string, string>; query: URLSearchParams; body: B; origin: string; ip: string };
export type PublicRc<B = unknown> = { req: Request; auth: Auth | null; params: Record<string, string>; query: URLSearchParams; body: B; origin: string; ip: string };

export type RouteDef = {
  method: string; path: string; summary: string; tag: string; perm?: string | string[]; auth: "public" | "user" | "tenant" | "platform";
  schema?: z.ZodType; handler: (c: never) => Promise<unknown>;
};
export const registry: RouteDef[] = [];

type Opts<S extends z.ZodType | undefined> = { summary: string; tag: string; perm?: string | string[]; schema?: S; auth?: RouteDef["auth"] };
type Body<S> = S extends z.ZodType ? z.output<S> : undefined;

function add<S extends z.ZodType | undefined = undefined>(method: string, path: string, o: Opts<S>, handler: (c: Rc<Body<S>>) => Promise<unknown>) {
  registry.push({ method, path, summary: o.summary, tag: o.tag, perm: o.perm, auth: o.auth ?? "tenant", schema: o.schema, handler: handler as never });
}
export function addPublic<S extends z.ZodType | undefined = undefined>(method: string, path: string, o: Omit<Opts<S>, "auth" | "perm">, handler: (c: PublicRc<Body<S>>) => Promise<unknown>) {
  registry.push({ method, path, summary: o.summary, tag: o.tag, auth: "public", schema: o.schema, handler: handler as never });
}
export const route = {
  get: <S extends z.ZodType | undefined = undefined>(p: string, o: Opts<S>, h: (c: Rc<Body<S>>) => Promise<unknown>) => add("GET", p, o, h),
  post: <S extends z.ZodType | undefined = undefined>(p: string, o: Opts<S>, h: (c: Rc<Body<S>>) => Promise<unknown>) => add("POST", p, o, h),
  patch: <S extends z.ZodType | undefined = undefined>(p: string, o: Opts<S>, h: (c: Rc<Body<S>>) => Promise<unknown>) => add("PATCH", p, o, h),
  put: <S extends z.ZodType | undefined = undefined>(p: string, o: Opts<S>, h: (c: Rc<Body<S>>) => Promise<unknown>) => add("PUT", p, o, h),
};

function match(pattern: string, path: string): Record<string, string> | null {
  const a = pattern.split("/").filter(Boolean), b = path.split("/").filter(Boolean);
  if (a.length !== b.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith(":")) params[a[i].slice(1)] = decodeURIComponent(b[i]);
    else if (a[i] !== b[i]) return null;
  }
  return params;
}

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function errorResponse(e: unknown): Response {
  if (e instanceof AppError) return json({ error: e.message, code: e.code }, e.status);
  if (e instanceof ZodError) {
    const msg = e.issues.map((i) => (i.path.length ? `${i.path.join(".")} : ` : "") + i.message).join(" ; ");
    return json({ error: `Données invalides — ${msg}`, code: "VALIDATION" }, 400);
  }
  const err = e as { code?: string; message?: string; cause?: { code?: string; message?: string; detail?: string } };
  const pg = err.cause && typeof err.cause === "object" && err.cause.code ? err.cause : err;
  if (pg.code === "23505") return json({ error: "Doublon : cette valeur existe déjà (code, SKU, e-mail ou référence).", code: "CONFLICT" }, 409);
  if (pg.code === "23503") return json({ error: "Référence invalide ou élément lié existant.", code: "CONFLICT" }, 409);
  if (pg.code === "23000" || pg.code === "23514") return json({ error: (pg.message ?? "Contrainte d'intégrité violée").replace(/^error: /i, ""), code: "INTEGRITY" }, 409);
  if (pg.code === "22P02") return json({ error: "Format de donnée invalide.", code: "VALIDATION" }, 400);
  console.error("[API] erreur inattendue", e);
  return json({ error: "Erreur interne du serveur.", code: "INTERNAL" }, 500);
}

export async function handleRequest(req: Request, segments: string[]): Promise<Response> {
  const url = new URL(req.url);
  const path = "/" + segments.join("/");
  try {
    let found: { def: RouteDef; params: Record<string, string> } | null = null;
    let pathMatched = false;
    for (const def of registry) {
      const params = match(def.path, path);
      if (!params) continue;
      pathMatched = true;
      if (def.method === req.method) { found = { def, params }; break; }
    }
    if (!found) return json({ error: pathMatched ? "Méthode non autorisée" : "Route introuvable", code: "NOT_FOUND" }, pathMatched ? 405 : 404);
    const { def, params } = found;
    for (const v of Object.values(params)) if (v.length > 80) throw new AppError("Paramètre invalide", 400);
    const idLike = Object.entries(params).find(([k, v]) => /id$/i.test(k) && !UUID.test(v));
    if (idLike) throw new AppError("Identifiant invalide.", 400);

    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? url.host;
    const proto = req.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "");
    const origin = `${proto}://${host}`;
    // Protection CSRF : les requêtes modifiantes issues d'un navigateur doivent provenir du même site
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      const o = req.headers.get("origin");
      if (o) {
        let oh = ""; try { oh = new URL(o).host; } catch { /* origine invalide */ }
        if (oh !== host) throw new AppError("Origine non autorisée.", 403, "CSRF");
      }
      if (req.headers.get("sec-fetch-site") === "cross-site") throw new AppError("Requête inter-sites refusée.", 403, "CSRF");
    }
    const ip = (req.headers.get("x-forwarded-for") ?? "local").split(",")[0].trim();

    let auth: Auth | null = null;
    if (def.auth !== "public") {
      auth = await authFromToken(readCookie(req.headers.get("cookie"), SESSION_COOKIE));
      if (!auth) throw new AppError("Session expirée ou non authentifiée.", 401, "UNAUTHORIZED");
      if (def.auth === "platform" && auth.user.role !== "super_admin") throw new AppError("Accès refusé.", 403, "FORBIDDEN");
      if (def.auth === "tenant" && !auth.ctx) throw new AppError("Cette fonction appartient à l'espace d'une entreprise.", 403, "FORBIDDEN");
      if (def.perm) {
        const needed = Array.isArray(def.perm) ? def.perm : [def.perm];
        if (!needed.some((p) => auth!.user.permissions.includes(p))) throw new AppError("Accès refusé : permission insuffisante.", 403, "FORBIDDEN");
      }
    } else {
      auth = await authFromToken(readCookie(req.headers.get("cookie"), SESSION_COOKIE)).catch(() => null);
    }

    let body: unknown = undefined;
    if (def.schema) {
      let raw: unknown = {};
      if (!["GET", "HEAD"].includes(req.method)) {
        const text = await req.text();
        if (text.length > 2_000_000) throw new AppError("Requête trop volumineuse.", 413);
        try { raw = text ? JSON.parse(text) : {}; } catch { throw new AppError("JSON invalide.", 400); }
      }
      body = def.schema.parse(raw);
    }
    const result = await def.handler({ req, auth, ctx: auth?.ctx, params, query: url.searchParams, body, origin, ip } as never);
    if (result instanceof Response) return result;
    return json(result ?? { ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}

export const qs = (q: URLSearchParams, k: string) => q.get(k) || undefined;

export function openApiDocument(origin: string) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const d of registry) {
    const p = "/api" + d.path.replace(/:(\w+)/g, "{$1}");
    let schema: unknown;
    if (d.schema) { try { schema = z.toJSONSchema(d.schema, { unrepresentable: "any", io: "input" }); } catch { schema = { type: "object" }; } }
    (paths[p] ??= {})[d.method.toLowerCase()] = {
      summary: d.summary, tags: [d.tag], security: d.auth === "public" ? [] : [{ cookieAuth: [] }],
      "x-permissions": d.perm ?? null,
      parameters: [...(d.path.match(/:(\w+)/g) ?? []).map((n) => ({ name: n.slice(1), in: "path", required: true, schema: { type: "string" } }))],
      ...(schema ? { requestBody: { required: true, content: { "application/json": { schema } } } } : {}),
      responses: { 200: { description: "Succès" }, 400: { description: "Données invalides" }, 401: { description: "Non authentifié" }, 403: { description: "Permission insuffisante" }, 404: { description: "Introuvable" }, 409: { description: "Conflit / règle métier" } },
    };
  }
  return {
    openapi: "3.0.3",
    info: { title: "N-MARKET MANAGER — API REST", version: "1.0.0", description: "ERP multi-entreprises. Authentification par cookie de session HttpOnly (POST /api/auth/login). Toutes les opérations sont isolées par entreprise (tenant)." },
    servers: [{ url: origin }],
    components: { securitySchemes: { cookieAuth: { type: "apiKey", in: "cookie", name: SESSION_COOKIE } } },
    paths,
  };
}
