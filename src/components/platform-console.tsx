"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";

type PlatformSession = { userId: string; fullName: string; email: string };
type PlatformShop = {
  id: string;
  name: string;
  currency: string;
  timezone: string;
  active: boolean;
  createdAt: string;
  ownerName: string;
  ownerEmail: string;
  subscription: null | {
    id: string;
    planName: string;
    status: "trialing" | "active" | "past_due" | "suspended" | "cancelled";
    effectiveStatus: string;
    expiresAt: string | null;
    graceEndsAt: string | null;
    accessAllowed: boolean;
    notes: string | null;
  };
};
type PendingSignup = {
  email: string;
  fullName: string;
  shopName: string;
  expiresAt: string;
  sendAvailableAt: string;
  attempts: number;
  createdAt: string;
};

async function platformApi<T>(url: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  const data = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(data.error || `Erreur HTTP ${response.status}`);
  return data;
}

export function PlatformAdminPortal() {
  const [session, setSession] = useState<PlatformSession | null>(null);
  const [booting, setBooting] = useState(true);
  const [working, setWorking] = useState(false);
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);

  useEffect(() => {
    let active = true;
    platformApi<{ platformSession: PlatformSession | null }>("/api/platform/session")
      .then(({ platformSession }) => {
        if (active) setSession(platformSession);
      })
      .catch((error: unknown) => {
        if (active) setNotice({ text: error instanceof Error ? error.message : "Le serveur ne répond pas.", error: true });
      })
      .finally(() => {
        if (active) setBooting(false);
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), notice.error ? 1200 : 3200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setWorking(true);
    setNotice(null);
    try {
      await platformApi("/api/platform/login", "POST", {
        email: form.get("email"),
        password: form.get("password"),
      });
      const { platformSession } = await platformApi<{ platformSession: PlatformSession | null }>("/api/platform/session");
      if (!platformSession) throw new Error("La session plateforme n’a pas pu être ouverte.");
      setSession(platformSession);
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : "Connexion impossible.", error: true });
    } finally {
      setWorking(false);
    }
  }

  async function logout() {
    setWorking(true);
    try {
      await platformApi("/api/logout", "POST", {});
      setSession(null);
      setNotice({ text: "Vous êtes déconnecté de la console.", error: false });
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : "Déconnexion impossible.", error: true });
    } finally {
      setWorking(false);
    }
  }

  if (booting) {
    return <main className="platform-page"><div className="platform-login-loading">Chargement de la console…</div></main>;
  }
  if (session) return <PlatformConsole session={session} onLogout={() => void logout()} />;

  return (
    <main className="platform-login-page">
      <a className="platform-return-link" href="/">← Retour à E-Links Gestion de stock</a>
      <section className="platform-login-card">
        <div className="brand-mark">E</div>
        <p className="eyebrow">ESPACE PRIVÉ · E-LINKS</p>
        <h1>Console d’administration</h1>
        <p className="platform-login-copy">Accès réservé à l’équipe qui gère les boutiques et les abonnements E-Links.</p>
        <form onSubmit={login} className="form-stack">
          <label>Adresse e-mail<input name="email" type="email" required autoComplete="username" placeholder="admin@exemple.com" /></label>
          <div className="password-control">
            <label htmlFor="platform-password">Mot de passe de votre compte E-Links</label>
            <div className="password-input-wrap">
              <input id="platform-password" name="password" type={passwordVisible ? "text" : "password"} required autoComplete="current-password" placeholder="Votre mot de passe habituel" />
              <button
                type="button"
                className="password-toggle"
                aria-label={passwordVisible ? "Masquer le mot de passe" : "Afficher le mot de passe"}
                aria-pressed={passwordVisible}
                onClick={() => setPasswordVisible((visible) => !visible)}
              >{passwordVisible ? "Masquer" : "Afficher"}</button>
            </div>
          </div>
          <button className="button button-primary button-wide" disabled={working}>{working ? "Connexion…" : "Accéder à la console"}</button>
        </form>
        {notice && <p role="status" className={notice.error ? "notice notice-error" : "notice"}>{notice.text}</p>}
        <p className="platform-login-footnote">L’adresse doit aussi être autorisée dans la variable serveur <code>PLATFORM_ADMIN_EMAILS</code>. Aucun mot de passe super-admin séparé n’est configuré : utilisez le mot de passe du compte E-Links associé à cette adresse.</p>
      </section>
    </main>
  );
}

function platformStatusLabel(status: string) {
  if (status === "trialing") return "Essai";
  if (status === "active") return "Actif";
  if (status === "past_due") return "À renouveler";
  if (status === "grace") return "Délai de grâce";
  if (status === "suspended") return "Suspendu";
  if (status === "cancelled") return "Résilié";
  return "Expiré";
}

export default function PlatformConsole({
  session,
  onLogout,
}: {
  session: PlatformSession;
  onLogout: () => void;
}) {
  const [shops, setShops] = useState<PlatformShop[]>([]);
  const [pendingSignups, setPendingSignups] = useState<PendingSignup[]>([]);
  const [loading, setLoading] = useState(true);
  const [workingShop, setWorkingShop] = useState<string | null>(null);
  const [workingEmail, setWorkingEmail] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);

  const reload = useCallback(async () => {
    try {
      const [shopResult, signupResult] = await Promise.all([
        platformApi<{ shops: PlatformShop[] }>("/api/platform/shops"),
        platformApi<{ signups: PendingSignup[] }>("/api/platform/signups"),
      ]);
      setShops(shopResult.shops);
      setPendingSignups(signupResult.signups);
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : "Impossible de charger les boutiques.", error: true });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), notice.error ? 1200 : 3200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  async function updateSubscription(shop: PlatformShop, event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const date = String(form.get("expiresAt") ?? "");
    setWorkingShop(shop.id);
    setNotice(null);
    try {
      await platformApi("/api/platform/shops", "PATCH", {
        shopId: shop.id,
        planName: form.get("planName"),
        status: form.get("status"),
        expiresAt: date ? new Date(`${date}T23:59:59.999Z`).toISOString() : null,
        notes: form.get("notes"),
      });
      setNotice({ text: `Abonnement de ${shop.name} mis à jour.`, error: false });
      await reload();
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : "Échec de la mise à jour.", error: true });
    } finally {
      setWorkingShop(null);
    }
  }

  async function resendCode(email: string) {
    setWorkingEmail(email);
    setNotice(null);
    try {
      await platformApi("/api/platform/signups", "POST", { email });
      setNotice({ text: `Nouveau code envoyé à ${email}.`, error: false });
      await reload();
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : "Échec de l’envoi du code.", error: true });
    } finally {
      setWorkingEmail(null);
    }
  }

  const trialCount = shops.filter((shop) => shop.subscription?.effectiveStatus === "trialing").length;
  const activeCount = shops.filter((shop) => shop.subscription?.accessAllowed && shop.subscription.effectiveStatus !== "trialing").length;
  const blockedCount = shops.filter((shop) => !shop.subscription?.accessAllowed).length;

  return (
    <main className="platform-page">
      <header className="platform-header">
        <div className="platform-brand">
          <span className="brand-mark">E</span>
          <div><p className="eyebrow">E-LINKS · PLATEFORME</p><h1>Console SaaS</h1></div>
        </div>
        <div className="platform-account"><span>{session.fullName}<small>{session.email}</small></span><button className="button button-secondary" onClick={onLogout}>Déconnexion</button></div>
      </header>

      <div className="platform-content">
        <div className="platform-intro">
          <div><p className="eyebrow">GESTION DES TENANTS</p><h2>Boutiques & abonnements</h2><p>Gérez l’accès et les échéances. Les données de stock des boutiques ne sont pas exposées ici.</p></div>
          <button className="button button-secondary" onClick={() => { setLoading(true); void reload(); }}>Actualiser</button>
        </div>

        <section className="platform-metrics" aria-label="Résumé des abonnements">
          <div><span>Boutiques</span><strong>{shops.length}</strong></div>
          <div><span>En essai</span><strong>{trialCount}</strong></div>
          <div><span>Accès actif</span><strong>{activeCount}</strong></div>
          <div><span>Accès bloqué</span><strong>{blockedCount}</strong></div>
          <div><span>Codes en attente</span><strong>{pendingSignups.length}</strong></div>
        </section>

        {notice && <div role="status" className={`toast ${notice.error ? "toast-error" : ""}`}><span>{notice.error ? "!" : "✓"}</span>{notice.text}<button onClick={() => setNotice(null)} aria-label="Fermer">×</button></div>}
        {loading && <div className="panel platform-empty">Chargement des boutiques…</div>}
        {!loading && shops.length === 0 && <div className="panel platform-empty">Aucune boutique n’a encore été créée.</div>}

        {!loading && pendingSignups.length > 0 && <section className="panel platform-signups">
          <div className="panel-heading"><div><h3>Confirmations en attente</h3><p>Un code est actif dix minutes. Le code lui-même n’est jamais visible dans la console.</p></div></div>
          {pendingSignups.map((signup) => (
            <div className="platform-signup-row" key={signup.email}>
              <span><strong>{signup.shopName}</strong><small>{signup.fullName} · {signup.email}</small></span>
              <span className="platform-signup-meta">{signup.attempts}/5 essais · expire {new Intl.DateTimeFormat("fr-FR", { timeStyle: "short" }).format(new Date(signup.expiresAt))}</span>
              <button className="button button-secondary" disabled={workingEmail === signup.email} onClick={() => void resendCode(signup.email)}>
                {workingEmail === signup.email ? "Envoi…" : "Renvoyer le code"}
              </button>
            </div>
          ))}
        </section>}

        <section className="platform-shop-list">
          {shops.map((shop) => {
            const subscription = shop.subscription;
            const status = subscription?.status ?? "trialing";
            return (
              <article className="panel platform-shop-card" key={`${shop.id}-${shop.subscription?.id ?? "none"}`}>
                <div className="platform-shop-top">
                  <div><span className="eyebrow">BOUTIQUE</span><h3>{shop.name}</h3><p>{shop.ownerName} · {shop.ownerEmail}</p></div>
                  <span className={`platform-status ${subscription?.accessAllowed ? "is-accessible" : "is-blocked"}`}>{platformStatusLabel(subscription?.effectiveStatus ?? "expired")}</span>
                </div>
                <div className="platform-shop-meta">
                  <span>Créée le {new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium" }).format(new Date(shop.createdAt))}</span>
                  <span>{shop.currency} · {shop.timezone}</span>
                  {subscription?.expiresAt && <span>Échéance {new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium" }).format(new Date(subscription.expiresAt))}</span>}
                </div>
                <form className="platform-subscription-form" onSubmit={(event) => void updateSubscription(shop, event)}>
                  <label>Offre / libellé<input name="planName" defaultValue={subscription?.planName ?? "Essai gratuit"} maxLength={80} required /></label>
                  <label>État<select name="status" defaultValue={status}>
                    <option value="trialing">Essai</option><option value="active">Actif</option><option value="past_due">À renouveler</option><option value="suspended">Suspendu</option><option value="cancelled">Résilié</option>
                  </select></label>
                  <label>Date d’échéance<input name="expiresAt" type="date" defaultValue={subscription?.expiresAt?.slice(0, 10) ?? ""} /></label>
                  <label className="platform-note-field">Note interne<input name="notes" defaultValue={subscription?.notes ?? ""} maxLength={500} placeholder="Renouvellement manuel, référence…" /></label>
                  <button className="button button-primary" disabled={workingShop === shop.id}>{workingShop === shop.id ? "Enregistrement…" : "Enregistrer"}</button>
                </form>
                <p className="platform-grace-note">Après l’échéance, l’accès reste disponible pendant 7 jours, sauf suspension manuelle.</p>
              </article>
            );
          })}
        </section>
      </div>
    </main>
  );
}
