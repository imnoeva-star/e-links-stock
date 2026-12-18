"use client";

import { useEffect, useState } from "react";

type InstallChoice = { outcome: "accepted" | "dismissed"; platform: string };
type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<InstallChoice>;
};

const DISMISSED_KEY = "e-links-install-prompt-dismissed-until";
const DISMISS_DURATION = 7 * 24 * 60 * 60 * 1000;

function isStandalone() {
  const displayMode = window.matchMedia("(display-mode: standalone)").matches ||
    window.matchMedia("(display-mode: fullscreen)").matches;
  const iosStandalone = "standalone" in navigator &&
    Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
  return displayMode || iosStandalone;
}

function isIosSafari() {
  const userAgent = navigator.userAgent;
  const isIosDevice = /iPhone|iPad|iPod/.test(userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isSafari = /Safari/.test(userAgent) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(userAgent);
  return isIosDevice && isSafari;
}

function isDismissed() {
  try {
    const dismissedUntil = Number(window.localStorage.getItem(DISMISSED_KEY));
    if (dismissedUntil > Date.now()) return true;
    if (dismissedUntil) window.localStorage.removeItem(DISMISSED_KEY);
  } catch (error) {
    console.warn("Could not read the install prompt preference", error);
  }
  return false;
}

export default function AppInstallPrompt() {
  const [installPrompt, setInstallPrompt] = useState<InstallPromptEvent | null>(null);
  const [showIosInstructions, setShowIosInstructions] = useState(false);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (isStandalone() || isDismissed()) return;

    let active = true;
    let showTimer: number | undefined;
    const onBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      if (!active) return;
      setInstallPrompt(event as InstallPromptEvent);
      setShowIosInstructions(false);
      showTimer = window.setTimeout(() => {
        if (active) setVisible(true);
      }, 4500);
    };
    const onAppInstalled = () => {
      setVisible(false);
      setInstallPrompt(null);
      setShowIosInstructions(false);
    };

    window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
    window.addEventListener("appinstalled", onAppInstalled);

    if (isIosSafari()) {
      showTimer = window.setTimeout(() => {
        if (active) {
          setShowIosInstructions(true);
          setVisible(true);
        }
      }, 6000);
    }

    return () => {
      active = false;
      if (showTimer !== undefined) window.clearTimeout(showTimer);
      window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
      window.removeEventListener("appinstalled", onAppInstalled);
    };
  }, []);

  function dismiss() {
    try {
      window.localStorage.setItem(DISMISSED_KEY, String(Date.now() + DISMISS_DURATION));
    } catch (error) {
      console.warn("Could not save the install prompt preference", error);
    }
    setVisible(false);
  }

  async function installApp() {
    if (!installPrompt) return;
    setVisible(false);
    try {
      await installPrompt.prompt();
      await installPrompt.userChoice;
      setInstallPrompt(null);
    } catch (error) {
      console.error("Could not open the app installation prompt", error);
      setInstallPrompt(null);
      setVisible(false);
    }
  }

  if (!visible) return null;

  return <aside className="app-install-prompt" role="region" aria-label="Installer E-Links">
    <span className="app-install-icon" aria-hidden="true">E</span>
    <div className="app-install-copy">
      <strong>Installer E-Links</strong>
      <span>{showIosInstructions
        ? "Dans Safari, touchez Partager, puis « Sur l’écran d’accueil »."
        : "Retrouvez votre stock rapidement depuis l’écran d’accueil."}</span>
    </div>
    <button
      type="button"
      className="app-install-action"
      onClick={() => void (showIosInstructions ? dismiss() : installApp())}
    >{showIosInstructions ? "Compris" : "Installer"}</button>
    <button type="button" className="app-install-dismiss" aria-label="Fermer le message d’installation" onClick={dismiss}>×</button>
  </aside>;
}
