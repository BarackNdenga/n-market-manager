import Link from "next/link";
import { redirect } from "next/navigation";
import { needsSetup } from "@/server/modules/admin";

export const dynamic = "force-dynamic";

export default async function SetupPage() {
  if (!(await needsSetup())) redirect("/login");
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
      <section className="w-full max-w-xl space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <h1 className="text-2xl font-bold text-navy-900">Initialisation sécurisée requise</h1>
        <p className="text-sm leading-6 text-slate-600">
          La création du premier administrateur est désactivée dans le navigateur. Pour empêcher toute inscription publique, l’exploitant doit initialiser la plateforme depuis le serveur avec le script de bootstrap et des secrets forts.
        </p>
        <p className="text-sm leading-6 text-slate-600">
          Après cette initialisation, seul l’administrateur de l’entreprise pourra créer les comptes de l’équipe depuis le module Administration.
        </p>
        <p className="text-sm text-slate-500">Consultez <code>docs/DEPLOY.md</code> pour la procédure d’installation sécurisée.</p>
        <Link href="/login" className="inline-flex rounded-lg bg-navy-900 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-800">
          Retour à la connexion
        </Link>
      </section>
    </main>
  );
}
