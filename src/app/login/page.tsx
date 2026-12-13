"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import { api } from "@/lib/client";
import { Button, ErrorBox, Field, inputCls } from "@/components/ui";
import type { SessionUser } from "@/lib/permissions";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr("");
    try {
      const r = await api<{ user: SessionUser }>("/auth/login", { body: { email, password } });
      router.replace(r.user.role === "super_admin" ? "/plateforme" : "/dashboard");
      router.refresh();
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <div className="hidden flex-col justify-between bg-navy-900 p-12 text-white lg:flex">
        <div className="flex items-center gap-3"><span className="h-11 w-11 overflow-hidden rounded-xl bg-white"><Image src="/logo-n-market.png" alt="Logo N-MARKET" width={44} height={44} className="h-full w-full object-cover" priority /></span><span className="text-lg font-bold tracking-wide">N-MARKET MANAGER</span></div>
        <div>
          <h2 className="text-3xl font-bold leading-tight">Pilotez votre entreprise agroalimentaire en temps réel.</h2>
          <p className="mt-4 max-w-md text-slate-300">Ventes, stocks, production, coûts de revient, traçabilité des lots, finances et comptabilité : une seule plateforme, des chiffres fiables.</p>
          <ul className="mt-8 space-y-2 text-sm text-emerald-300"><li>● Traçabilité complète du fournisseur au client</li><li>● Coût de revient et marges vérifiables</li><li>● Données isolées et sécurisées par entreprise</li></ul>
        </div>
        <p className="text-xs text-slate-400">© N-MARKET MANAGER — République démocratique du Congo</p>
      </div>
      <div className="flex items-center justify-center p-6">
        <form onSubmit={submit} className="w-full max-w-sm space-y-4">
          <div className="lg:hidden mb-6 flex items-center gap-2"><span className="h-10 w-10 overflow-hidden rounded-xl bg-white"><Image src="/logo-n-market.png" alt="Logo N-MARKET" width={40} height={40} className="h-full w-full object-cover" priority /></span><span className="font-bold text-navy-900">N-MARKET MANAGER</span></div>
          <div><h1 className="text-2xl font-bold text-navy-900">Connexion</h1><p className="text-sm text-slate-500">Accédez à votre espace entreprise.</p></div>
          <Field label="Adresse e-mail"><input className={inputCls} type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
          <Field label="Mot de passe"><input className={inputCls} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
          {err && <ErrorBox message={err} />}
          <Button type="submit" loading={busy} className="w-full">Se connecter</Button>
        </form>
      </div>
    </div>
  );
}
