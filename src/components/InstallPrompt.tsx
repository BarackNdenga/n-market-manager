"use client";

import { Download, MoreVertical, Share2, X } from "lucide-react";
import { useEffect, useState } from "react";

type InstallChoice = { outcome: "accepted" | "dismissed"; platform: string };
type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<InstallChoice>;
};
type InstallDevice = "android" | "ios";

const DISMISSED_KEY = "nmarket:pwa-install-dismissed:v1";

function isStandalone() {
  const nav = navigator as Navigator & { standalone?: boolean };
  return window.matchMedia("(display-mode: standalone)").matches || nav.standalone === true;
}

function detectDevice(): InstallDevice | null {
  const ua = navigator.userAgent;
  const platform = navigator.platform;
  const isIOS = /iPhone|iPad|iPod/i.test(ua) || (platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (isIOS) return "ios";
  if (/Android/i.test(ua)) return "android";
  return null;
}

export function InstallPrompt() {
  const [device, setDevice] = useState<InstallDevice | null>(null);
  const [installEvent, setInstallEvent] = useState<InstallPromptEvent | null>(null);
  const [visible, setVisible] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [installing, setInstalling] = useState(false);

  useEffect(() => {
    if (isStandalone()) return;
    let dismissed = false;
    try {
      dismissed = window.localStorage.getItem(DISMISSED_KEY) === "1";
    } catch {
      // Le bandeau reste utilisable si le navigateur bloque le stockage local.
    }
    if (dismissed) return;

    const detected = detectDevice();
    if (!detected) return;
    const timer = window.setTimeout(() => {
      setDevice(detected);
      setVisible(true);
    }, 1200);

    const onBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      setInstallEvent(event as InstallPromptEvent);
      setDevice(detected);
      setVisible(true);
    };
    const onInstalled = () => {
      setVisible(false);
      setInstallEvent(null);
      try { window.localStorage.setItem(DISMISSED_KEY, "1"); } catch { /* facultatif */ }
    };
    window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
    window.addEventListener("appinstalled", onInstalled);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  if (!visible || !device) return null;

  const dismiss = () => {
    setVisible(false);
    try { window.localStorage.setItem(DISMISSED_KEY, "1"); } catch { /* facultatif */ }
  };

  const install = async () => {
    if (device === "ios" || !installEvent) {
      setShowHelp((value) => !value);
      return;
    }
    setInstalling(true);
    try {
      const event = installEvent;
      setInstallEvent(null);
      await event.prompt();
      const choice = await event.userChoice;
      if (choice.outcome === "accepted") {
        setVisible(false);
        try { window.localStorage.setItem(DISMISSED_KEY, "1"); } catch { /* facultatif */ }
      } else {
        setShowHelp(true);
      }
    } catch {
      setShowHelp(true);
    } finally {
      setInstalling(false);
    }
  };

  return (
    <aside
      aria-label="Installer N-MARKET MANAGER"
      aria-live="polite"
      className="fixed inset-x-3 bottom-3 z-[100] mx-auto max-w-md rounded-2xl border border-slate-200 bg-white p-4 shadow-xl sm:inset-x-auto sm:bottom-5 sm:right-5 sm:mx-0"
      style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}
    >
      <div className="flex items-start gap-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-navy-900 text-white" aria-hidden="true">
          <Download className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-navy-900">Installer N-MARKET MANAGER</p>
          <p className="mt-0.5 text-sm text-slate-600">Ajoute l’application à l’écran d’accueil pour y accéder rapidement.</p>
        </div>
        <button type="button" onClick={dismiss} aria-label="Fermer le bandeau d’installation" className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100">
          <X className="h-5 w-5" />
        </button>
      </div>

      <div className="mt-3 flex items-center gap-2">
        <button type="button" onClick={install} disabled={installing} className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-navy-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-navy-800 disabled:opacity-60">
          <Download className="h-4 w-4" />
          {installing ? "Ouverture…" : device === "ios" || !installEvent ? "Comment installer" : "Installer"}
        </button>
        {showHelp && <button type="button" onClick={() => setShowHelp(false)} className="rounded-xl border border-slate-200 px-3 py-2.5 text-sm font-medium text-slate-700">Masquer</button>}
      </div>

      {showHelp && (
        <div className="mt-3 rounded-xl bg-slate-50 p-3 text-sm leading-5 text-slate-700">
          {device === "ios" ? (
            <p>Dans Safari, touche <Share2 className="mx-0.5 inline h-4 w-4 align-text-bottom" aria-hidden="true" /> <strong>Partager</strong>, puis choisis <strong>Sur l’écran d’accueil</strong> et confirme avec <strong>Ajouter</strong>.</p>
          ) : (
            <p>Dans le menu du navigateur <MoreVertical className="mx-0.5 inline h-4 w-4 align-text-bottom" aria-hidden="true" />, choisis <strong>Installer l’application</strong> ou <strong>Ajouter à l’écran d’accueil</strong>.</p>
          )}
        </div>
      )}
    </aside>
  );
}
