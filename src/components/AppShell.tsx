"use client";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import Image from "next/image";
import { usePathname, useRouter } from "next/navigation";
import {
  BarChart3, BookOpen, Boxes, Building2, Calculator, ClipboardList, Factory, GraduationCap, Landmark, LayoutDashboard, LogOut, Menu, QrCode,
  Search, Settings, Sparkles, ShoppingBag, ShoppingCart, Store, Truck, Users, Wallet, Bell, X, PackageSearch, CheckCircle2, AlertCircle,
} from "lucide-react";
import { api, ToastContext, UserContext, useApi, type Toast } from "@/lib/client";
import { ALL_PERMISSIONS, ROLES, type SessionUser } from "@/lib/permissions";
import { cx } from "@/components/ui";

const NAV: { href: string; label: string; icon: ReactNode; perm: string | string[] }[] = [
  { href: "/dashboard", label: "Tableau de bord", icon: <LayoutDashboard className="h-4 w-4" />, perm: "dashboard.view" },
  { href: "/assistant", label: "Assistant", icon: <Sparkles className="h-4 w-4" />, perm: ALL_PERMISSIONS },
  { href: "/ventes", label: "Ventes", icon: <ShoppingCart className="h-4 w-4" />, perm: "sales.view" },
  { href: "/clients", label: "Clients", icon: <Users className="h-4 w-4" />, perm: "customers.view" },
  { href: "/produits", label: "Produits", icon: <PackageSearch className="h-4 w-4" />, perm: "products.view" },
  { href: "/stocks", label: "Stocks", icon: <Boxes className="h-4 w-4" />, perm: "stock.view" },
  { href: "/achats", label: "Achats", icon: <ShoppingBag className="h-4 w-4" />, perm: "purchases.view" },
  { href: "/fournisseurs", label: "Fournisseurs", icon: <Truck className="h-4 w-4" />, perm: "suppliers.view" },
  { href: "/production", label: "Production", icon: <Factory className="h-4 w-4" />, perm: "production.view" },
  { href: "/rentabilite", label: "Coûts & rentabilité", icon: <Calculator className="h-4 w-4" />, perm: "costing.view" },
  { href: "/tracabilite", label: "Traçabilité", icon: <QrCode className="h-4 w-4" />, perm: "traceability.view" },
  { href: "/points-de-vente", label: "Points de vente", icon: <Store className="h-4 w-4" />, perm: "pos.view" },
  { href: "/marketeurs", label: "Marketeurs", icon: <Users className="h-4 w-4" />, perm: ["marketers.view", "marketing.view"] },
  { href: "/finances", label: "Finances & caisse", icon: <Wallet className="h-4 w-4" />, perm: "finance.view" },
  { href: "/comptabilite", label: "Comptabilité", icon: <Landmark className="h-4 w-4" />, perm: "accounting.view" },
  { href: "/fiscalite", label: "Fiscalité", icon: <ClipboardList className="h-4 w-4" />, perm: "tax.view" },
  { href: "/accompagnements", label: "Accompagnements", icon: <GraduationCap className="h-4 w-4" />, perm: "training.view" },
  { href: "/rapports", label: "Rapports", icon: <BarChart3 className="h-4 w-4" />, perm: "reports.view" },
  { href: "/administration", label: "Administration", icon: <Settings className="h-4 w-4" />, perm: ["users.manage", "roles.manage", "settings.manage", "audit.view"] },
  { href: "/plateforme", label: "Plateforme", icon: <Building2 className="h-4 w-4" />, perm: "platform.manage" },
];

type Notif = { items: { id: string; title: string; body: string | null; severity: string; link: string | null; read: boolean }[]; unread: number };
type Hit = { type: string; label: string; sub?: string; href: string };

export function AppShell({ user, children }: { user: SessionUser; children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [toasts, setToasts] = useState<{ id: number; msg: string; type: string }[]>([]);
  const toast: Toast = useCallback((msg, type = "success") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, msg, type }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4500);
  }, []);
  const items = NAV.filter((n) => (Array.isArray(n.perm) ? n.perm : [n.perm]).some((p) => user.permissions.includes(p)));

  const logout = async () => { await api("/auth/logout", { method: "POST", body: {} }); router.replace("/login"); router.refresh(); };

  return (
    <UserContext.Provider value={user}>
      <ToastContext.Provider value={toast}>
        <div className="flex min-h-screen">
          {open && <div className="fixed inset-0 z-30 bg-slate-900/40 lg:hidden" onClick={() => setOpen(false)} />}
          <aside className={cx("fixed inset-y-0 left-0 z-40 flex w-64 flex-col bg-navy-900 text-slate-200 transition-transform lg:sticky lg:top-0 lg:h-screen lg:translate-x-0", open ? "translate-x-0" : "-translate-x-full")}>
            <div className="flex items-center justify-between px-5 py-4">
              <Link href="/dashboard" className="flex items-center gap-2.5">
                <span className="h-9 w-9 overflow-hidden rounded-lg bg-white"><Image src="/logo-n-market.png" alt="Logo N-MARKET" width={36} height={36} className="h-full w-full object-cover" priority /></span>
                <span className="leading-tight"><span className="block text-sm font-bold text-white">N-MARKET</span><span className="block text-[10px] font-medium uppercase tracking-widest text-emerald-300">Manager</span></span>
              </Link>
              <button className="lg:hidden" onClick={() => setOpen(false)} aria-label="Fermer le menu"><X className="h-5 w-5" /></button>
            </div>
            <nav className="flex-1 space-y-0.5 overflow-y-auto px-3 pb-4" aria-label="Navigation principale">
              {items.map((n) => {
                const active = pathname === n.href || pathname.startsWith(n.href + "/");
                return (
                  <Link key={n.href} href={n.href} onClick={() => setOpen(false)} className={cx("flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition", active ? "bg-white/15 text-white" : "text-slate-300 hover:bg-white/10 hover:text-white")}>
                    {n.icon}{n.label}
                  </Link>
                );
              })}
            </nav>
            <div className="border-t border-white/10 p-4 text-xs text-slate-400">
              <div className="font-medium text-slate-200">{user.tenantName ?? "Plateforme"}</div>
              <div>{ROLES[user.role]}</div>
            </div>
          </aside>
          <div className="flex min-w-0 flex-1 flex-col">
            <header className="sticky top-0 z-20 flex items-center gap-3 border-b border-slate-200 bg-white/95 px-4 py-2.5 backdrop-blur">
              <button className="rounded-lg p-2 hover:bg-slate-100 lg:hidden" onClick={() => setOpen(true)} aria-label="Ouvrir le menu"><Menu className="h-5 w-5" /></button>
              {user.tenantId ? <GlobalSearch /> : <div className="flex-1" />}
              {user.tenantId && <Notifications />}
              <UserMenu user={user} onLogout={logout} />
            </header>
            <main className="mx-auto w-full max-w-7xl flex-1 p-4 sm:p-6">{children}</main>
          </div>
        </div>
        <div className="fixed bottom-4 right-4 z-[60] flex flex-col gap-2" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className={cx("flex max-w-sm items-start gap-2 rounded-lg px-4 py-3 text-sm shadow-lg", t.type === "error" ? "bg-red-600 text-white" : "bg-navy-900 text-white")}>
              {t.type === "error" ? <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /> : <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" />}{t.msg}
            </div>
          ))}
        </div>
      </ToastContext.Provider>
    </UserContext.Provider>
  );
}

function UserMenu({ user, onLogout }: { user: SessionUser; onLogout: () => void }) {
  return (
    <div className="flex items-center gap-2">
      <div className="hidden text-right leading-tight sm:block"><div className="text-sm font-semibold text-navy-900">{user.name}</div><div className="text-xs text-slate-500">{ROLES[user.role]}</div></div>
      <div className="grid h-9 w-9 place-items-center rounded-full bg-navy-900 text-sm font-bold text-white">{user.name.slice(0, 1).toUpperCase()}</div>
      <button onClick={onLogout} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-red-600" title="Se déconnecter" aria-label="Se déconnecter"><LogOut className="h-4 w-4" /></button>
    </div>
  );
}

function GlobalSearch() {
  const [q, setQ] = useState("");
  const [searchResult, setSearchResult] = useState<{ query: string; hits: Hit[] } | null>(null);
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const ref = useRef<HTMLDivElement>(null);
  const query = q.trim();
  const hits = searchResult?.query === query ? searchResult.hits : [];
  useEffect(() => {
    if (query.length < 2) return;
    const t = setTimeout(() => api<Hit[]>(`/search?q=${encodeURIComponent(query)}`)
      .then((results) => setSearchResult({ query, hits: results }))
      .catch(() => setSearchResult({ query, hits: [] })), 250);
    return () => clearTimeout(t);
  }, [query]);
  useEffect(() => {
    const h = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);
  return (
    <div ref={ref} className="relative max-w-md flex-1">
      <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
      <input value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} placeholder="Recherche globale : client, lot, facture, produit…"
        className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm focus:border-navy-700 focus:bg-white focus:outline-none" aria-label="Recherche globale" />
      {open && q.trim().length >= 2 && (
        <div className="absolute left-0 right-0 top-11 z-30 max-h-80 overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 shadow-xl">
          {hits.length === 0 ? <div className="p-3 text-sm text-slate-500">Aucun résultat</div> : hits.map((h, i) => (
            <button key={i} onClick={() => { setOpen(false); setQ(""); router.push(h.href); }} className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-sm hover:bg-navy-50">
              <span><span className="font-medium text-navy-900">{h.label}</span>{h.sub && <span className="ml-2 text-xs text-slate-500">{h.sub}</span>}</span>
              <span className="text-xs text-slate-400">{h.type}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Notifications() {
  const { data, reload } = useApi<Notif>("/notifications");
  const [open, setOpen] = useState(false);
  const router = useRouter();
  useEffect(() => { const t = setInterval(reload, 120000); return () => clearInterval(t); }, [reload]);
  const markAll = async () => { await api("/notifications/read", { body: {} }); reload(); };
  return (
    <div className="relative">
      <button onClick={() => setOpen(!open)} className="relative rounded-lg p-2 text-slate-600 hover:bg-slate-100" aria-label="Notifications">
        <Bell className="h-5 w-5" />
        {!!data?.unread && <span className="absolute right-1 top-1 grid h-4 min-w-4 place-items-center rounded-full bg-red-600 px-1 text-[10px] font-bold text-white">{data.unread}</span>}
      </button>
      {open && (
        <div className="absolute right-0 top-11 z-30 w-80 max-w-[90vw] rounded-xl border border-slate-200 bg-white shadow-xl">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5"><span className="text-sm font-semibold text-navy-900">Notifications</span><button onClick={markAll} className="text-xs text-navy-700 hover:underline">Tout marquer comme lu</button></div>
          <div className="max-h-96 overflow-y-auto">
            {!data?.items.length ? <div className="p-4 text-sm text-slate-500">Aucune notification.</div> : data.items.map((n) => (
              <button key={n.id} onClick={async () => { await api("/notifications/read", { body: { id: n.id } }); setOpen(false); reload(); if (n.link) router.push(n.link); }}
                className={cx("flex w-full gap-2 border-b border-slate-50 px-4 py-2.5 text-left hover:bg-slate-50", !n.read && "bg-navy-50/50")}>
                <span className={cx("mt-1.5 h-2 w-2 shrink-0 rounded-full", n.severity === "danger" ? "bg-red-500" : n.severity === "warning" ? "bg-amber-500" : "bg-navy-700")} />
                <span><span className="block text-sm font-medium text-slate-900">{n.title}</span><span className="block text-xs text-slate-500">{n.body}</span></span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export { BookOpen, ClipboardList };
