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
type PlatformShopActivity = {
  id: string;
  name: string;
  active: boolean;
  createdAt: string;
  logins: number;
  sales: number;
  restocks: number;
  catalogChanges: number;
  adminActions: number;
  totalActions: number;
  lastActivityAt: string | null;
  planName: string;
  effectiveStatus: string;
  accessAllowed: boolean;
};
type PlatformMonitoring = {
  generatedAt: string;
  periodDays: number;
  metrics: {
    totalShops: number;
    accessibleShops: number;
    activeShops: number;
    inactiveShops: number;
    openIncidents: number;
    criticalIncidents: number;
    logins: number;
    sales: number;
    restocks: number;
    catalogChanges: number;
    adminActions: number;
    failedShopNotifications: number;
    pendingShopNotifications: number;
    trialing: number;
    active: number;
    pastDue: number;
    blocked: number;
  };
  activity: Array<{ date: string; logins: number; sales: number; restocks: number }>;
  topShops: PlatformShopActivity[];
  inactiveShops: PlatformShopActivity[];
  incidents: Array<{
    id: string;
    severity: "warning" | "critical";
    code: string;
    route: string;
    status: "open" | "acknowledged";
    occurrences: number;
    firstSeenAt: string;
    lastSeenAt: string;
    lastNotifiedAt: string | null;
  }>;
  health: {
    database: "ok";
    lastCronAt: string | null;
    lastSuccessfulAt: string | null;
    lastFailureAt: string | null;
    lastFailureCode: string | null;
    schedulerHealthy: boolean;
  };
  telegram: {
    botConfigured: boolean;
    destinationConfigured: boolean;
    destinationSource: "PLATFORM_TELEGRAM_CHAT_ID" | "TELEGRAM_CHAT_ID" | null;
    reportTime: string;
    timezone: string;
    lastReport: null | {
      reportDate: string;
      deliveryStatus: "pending" | "failed" | "sent";
      deliveryError: string | null;
      attempts: number;
      sentAt: string | null;
      createdAt: string;
    };
  };
};

class PlatformApiError extends Error {
  constructor(message: string, readonly responseData: unknown) {
    super(message);
    this.name = "PlatformApiError";
  }
}

async function platformApi<T>(url: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  const data = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new PlatformApiError(data.error || `Erreur HTTP ${response.status}`, data);
  return data;
}

function getTelegramResponse(data: unknown) {
  if (typeof data === "object" && data !== null && "telegram" in data) return data.telegram;
  return null;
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

function formatPlatformDate(value: string | null, withTime = true) {
  if (!value) return "Jamais";
  return new Intl.DateTimeFormat("fr-FR", withTime
    ? { dateStyle: "medium", timeStyle: "short" }
    : { dateStyle: "medium" }).format(new Date(value));
}

function PlatformActivityChart({
  activity,
}: {
  activity: PlatformMonitoring["activity"];
}) {
  const width = 700;
  const height = 180;
  const chartTop = 12;
  const chartBottom = 148;
  const chartHeight = chartBottom - chartTop;
  const maxActivity = Math.max(1, ...activity.map((day) => day.logins + day.sales + day.restocks));
  const step = activity.length ? width / activity.length : width;
  const barWidth = Math.max(2, Math.min(12, step * 0.68));
  const labelIndexes = new Set([0, Math.floor((activity.length - 1) / 2), activity.length - 1]);

  if (!activity.length) {
    return <div className="platform-chart-empty">Aucune activité enregistrée pour cette période.</div>;
  }

  return (
    <div className="platform-chart-scroll">
      <svg className="platform-activity-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Graphique des connexions, ventes et réapprovisionnements quotidiens">
        {[0, 0.5, 1].map((fraction) => {
          const y = chartBottom - fraction * chartHeight;
          return <line key={fraction} x1="0" x2={width} y1={y} y2={y} className="platform-chart-gridline" />;
        })}
        {activity.map((day, index) => {
          const x = index * step + (step - barWidth) / 2;
          const parts = [
            { value: day.logins, className: "platform-chart-login" },
            { value: day.sales, className: "platform-chart-sale" },
            { value: day.restocks, className: "platform-chart-restock" },
          ];
          let cursor = chartBottom;
          const bars = parts.map((part) => {
            const barHeight = part.value ? Math.max(1, part.value / maxActivity * chartHeight) : 0;
            cursor -= barHeight;
            return barHeight ? <rect
              key={part.className}
              x={x}
              y={cursor}
              width={barWidth}
              height={barHeight}
              rx={Math.min(3, barWidth / 3)}
              className={part.className}
            ><title>{`${day.date} · ${part.value}`}</title></rect> : null;
          });
          return <g key={day.date}>
            {bars}
            {labelIndexes.has(index) && <text x={x + barWidth / 2} y="171" textAnchor="middle" className="platform-chart-label">{day.date.slice(5)}</text>}
          </g>;
        })}
      </svg>
    </div>
  );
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
  const [monitoring, setMonitoring] = useState<PlatformMonitoring | null>(null);
  const [periodDays, setPeriodDays] = useState<7 | 30 | 90>(30);
  const [loading, setLoading] = useState(true);
  const [workingShop, setWorkingShop] = useState<string | null>(null);
  const [workingEmail, setWorkingEmail] = useState<string | null>(null);
  const [workingIncident, setWorkingIncident] = useState<string | null>(null);
  const [sendingReport, setSendingReport] = useState(false);
  const [telegramTestResponse, setTelegramTestResponse] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);

  const loadMonitoring = useCallback(async () => {
    try {
      const result = await platformApi<PlatformMonitoring>(`/api/platform/monitoring?period=${periodDays}`);
      setMonitoring(result);
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : "Impossible de charger la surveillance.", error: true });
    }
  }, [periodDays]);

  const reload = useCallback(async () => {
    try {
      const [shopResult, signupResult, monitoringResult] = await Promise.all([
        platformApi<{ shops: PlatformShop[] }>("/api/platform/shops"),
        platformApi<{ signups: PendingSignup[] }>("/api/platform/signups"),
        platformApi<PlatformMonitoring>(`/api/platform/monitoring?period=${periodDays}`),
      ]);
      setShops(shopResult.shops);
      setPendingSignups(signupResult.signups);
      setMonitoring(monitoringResult);
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : "Impossible de charger le dashboard.", error: true });
    } finally {
      setLoading(false);
    }
  }, [periodDays]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), notice.error ? 1200 : 3200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    const timer = window.setInterval(() => void loadMonitoring(), 60_000);
    return () => window.clearInterval(timer);
  }, [loadMonitoring]);

  async function sendPlatformReport() {
    setSendingReport(true);
    setNotice(null);
    setTelegramTestResponse(null);
    try {
      const result = await platformApi<{
        reportDate: string;
        telegram: { ok: boolean; description?: string };
      }>("/api/platform/monitoring", "POST", { action: "send_test_report" });
      setTelegramTestResponse(JSON.stringify(result.telegram, null, 2));
      setNotice(result.telegram.ok
        ? { text: `Rapport global test envoyé (${result.reportDate}).`, error: false }
        : { text: result.telegram.description ?? "Telegram n’a pas confirmé l’envoi.", error: true });
    } catch (error) {
      const telegramResponse = error instanceof PlatformApiError
        ? getTelegramResponse(error.responseData)
        : null;
      setTelegramTestResponse(JSON.stringify(
        telegramResponse ?? { ok: false, description: error instanceof Error ? error.message : "Erreur inconnue." },
        null,
        2,
      ));
      setNotice({ text: error instanceof Error ? error.message : "Impossible d’envoyer le bilan plateforme.", error: true });
    } finally {
      setSendingReport(false);
    }
  }

  async function updateIncident(incidentId: string, status: "acknowledged" | "resolved") {
    setWorkingIncident(incidentId);
    setNotice(null);
    try {
      const result = await platformApi<{
        incident: { status: string };
        telegramNotified: boolean;
        telegramError: string | null;
      }>("/api/platform/monitoring", "PATCH", { incidentId, status });
      const label = status === "resolved" ? "Incident marqué comme résolu" : "Incident acquitté";
      const telegramMessage = result.telegramNotified
        ? " Une confirmation a été envoyée sur Telegram."
        : result.telegramError
          ? ` L’action est enregistrée, mais Telegram n’a pas confirmé : ${result.telegramError}`
          : "";
      setNotice({ text: `${label}.${telegramMessage}`, error: Boolean(result.telegramError) });
      await reload();
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : "Impossible de mettre à jour l’incident.", error: true });
    } finally {
      setWorkingIncident(null);
    }
  }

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
      const response = await platformApi<{ deliveryMode: "direct" | "resend_test" }>("/api/platform/signups", "POST", { email });
      setNotice({
        text: response.deliveryMode === "resend_test"
          ? `Code de ${email} redirigé vers la boîte de test Resend configurée.`
          : `Nouveau code envoyé à ${email}.`,
        error: false,
      });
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
          <div><p className="eyebrow">OBSERVABILITÉ · E-LINKS</p><h2>Surveillance de la plateforme</h2><p>Activité, santé du service, incidents et suivi des boutiques depuis un seul endroit.</p></div>
          <div className="platform-intro-actions">
            <button className="button button-secondary" onClick={() => { setLoading(true); void reload(); }}>Actualiser</button>
            <button
              className="button button-primary"
              disabled={sendingReport}
              onClick={() => void sendPlatformReport()}
            >{sendingReport ? "Envoi…" : "Envoyer un rapport global test maintenant"}</button>
          </div>
        </div>

        {monitoring && <>
          <section className="platform-telegram-banner">
            <div className="platform-telegram-icon">↗</div>
            <div className="platform-telegram-copy">
              <strong>Rapports & alertes super-admin</strong>
              <span>
                Bot {monitoring.telegram.botConfigured ? "configuré" : "manquant"} ·
                {" "}destination {monitoring.telegram.destinationConfigured ? "configurée" : "manquante"} ·
                {" "}source {monitoring.telegram.destinationSource ?? "à configurer"} ·
                {" "}automatique à {monitoring.telegram.reportTime} ({monitoring.telegram.timezone}), au prochain passage du cron
              </span>
              {monitoring.telegram.lastReport && <small>
                Dernier bilan du {formatPlatformDate(monitoring.telegram.lastReport.sentAt ?? monitoring.telegram.lastReport.createdAt)}
                {" "}— {monitoring.telegram.lastReport.deliveryStatus === "sent" ? "envoyé" : monitoring.telegram.lastReport.deliveryStatus === "pending" ? "en attente / nouvelle tentative" : "échec"}
                {monitoring.telegram.lastReport.deliveryError ? ` · ${monitoring.telegram.lastReport.deliveryError}` : ""}
              </small>}
              {!monitoring.telegram.botConfigured && <small>Cause : TELEGRAM_BOT_TOKEN est absent ou vide dans Render.</small>}
              {!monitoring.telegram.destinationConfigured && <small>
                Cause : destination absente. La lecture utilise PLATFORM_TELEGRAM_CHAT_ID, puis TELEGRAM_CHAT_ID. Aucun champ de destination plateforme n’est stocké en base.
              </small>}
            </div>
            <span className={`platform-health-badge ${monitoring.telegram.botConfigured && monitoring.telegram.destinationConfigured ? "is-healthy" : "is-warning"}`}>
              {monitoring.telegram.botConfigured && monitoring.telegram.destinationConfigured ? "PRÊT" : "À CONFIGURER"}
            </span>
          </section>
          {telegramTestResponse && <pre className="telegram-test-response" aria-label="Réponse exacte de l’API Telegram">{telegramTestResponse}</pre>}

          <section className="platform-metrics platform-observability-metrics" aria-label="Activité et santé plateforme">
            <div><span>Boutiques actives · 7 j</span><strong>{monitoring.metrics.activeShops}</strong><small>sur {monitoring.metrics.totalShops} au total</small></div>
            <div><span>Ventes · période</span><strong>{monitoring.metrics.sales.toLocaleString("fr-FR")}</strong><small>{periodDays} derniers jours</small></div>
            <div><span>Connexions · période</span><strong>{monitoring.metrics.logins.toLocaleString("fr-FR")}</strong><small>{periodDays} derniers jours</small></div>
            <div><span>Incidents ouverts</span><strong className={monitoring.metrics.criticalIncidents ? "platform-number-critical" : ""}>{monitoring.metrics.openIncidents}</strong><small>{monitoring.metrics.criticalIncidents} critique(s)</small></div>
            <div><span>Notifications boutique en échec</span><strong className={monitoring.metrics.failedShopNotifications ? "platform-number-critical" : ""}>{monitoring.metrics.failedShopNotifications}</strong><small>{monitoring.metrics.pendingShopNotifications} en attente</small></div>
          </section>

          <section className="platform-health-strip" aria-label="État des services">
            <div><span className="platform-health-dot is-healthy" /><span><b>Base de données</b><small>Connexion opérationnelle</small></span><strong>OK</strong></div>
            <div><span className={`platform-health-dot ${monitoring.health.schedulerHealthy ? "is-healthy" : "is-warning"}`} /><span><b>Ordonnanceur</b><small>Dernier passage : {formatPlatformDate(monitoring.health.lastCronAt)}</small></span><strong>{monitoring.health.schedulerHealthy ? "ACTIF" : "À VÉRIFIER"}</strong></div>
            <div><span className={`platform-health-dot ${monitoring.telegram.lastReport?.deliveryStatus === "failed" ? "is-warning" : "is-healthy"}`} /><span><b>Bilan Telegram</b><small>Dernier bilan : {monitoring.telegram.lastReport?.reportDate ?? "aucun"}</small></span><strong>{monitoring.telegram.lastReport?.deliveryStatus === "sent" ? "ENVOYÉ" : monitoring.telegram.lastReport?.deliveryStatus === "pending" ? "EN ATTENTE" : monitoring.telegram.lastReport?.deliveryStatus === "failed" ? "ÉCHEC" : "PLANIFIÉ"}</strong></div>
          </section>

          <section className="panel platform-analytics-panel">
            <div className="platform-panel-heading">
              <div><p className="eyebrow">USAGE PRODUIT</p><h3>Activité des boutiques</h3><p>Connexions, ventes et réapprovisionnements enregistrés par jour.</p></div>
              <div className="platform-period-switch" role="group" aria-label="Période d’activité">
                {([7, 30, 90] as const).map((days) => <button key={days} className={periodDays === days ? "is-selected" : ""} onClick={() => setPeriodDays(days)}>{days} j</button>)}
              </div>
            </div>
            <PlatformActivityChart activity={monitoring.activity} />
            <div className="platform-chart-legend"><span><i className="is-login" />Connexions</span><span><i className="is-sale" />Ventes</span><span><i className="is-restock" />Réapprovisionnements</span></div>
          </section>

          <div className="platform-monitoring-grid">
            <section className="panel platform-ranking-panel">
              <div className="platform-panel-heading"><div><p className="eyebrow">ENGAGEMENT</p><h3>Boutiques les plus actives</h3><p>Actions mesurées sur {periodDays} jours.</p></div></div>
              {monitoring.topShops.filter((shop) => shop.totalActions > 0).length === 0
                ? <p className="platform-monitoring-empty">Les statistiques apparaîtront au fur et à mesure des connexions et opérations.</p>
                : <div className="platform-ranking-list">
                  {monitoring.topShops.filter((shop) => shop.totalActions > 0).slice(0, 7).map((shop, index) => {
                    const maxActions = Math.max(1, monitoring.topShops[0]?.totalActions ?? 1);
                    return <div className="platform-ranking-row" key={shop.id}>
                      <span className="platform-rank">{index + 1}</span>
                      <div className="platform-ranking-main">
                        <div><strong>{shop.name}</strong><span>{shop.sales} ventes · {shop.logins} connexions</span></div>
                        <div className="platform-ranking-track"><i style={{ width: `${Math.max(4, shop.totalActions / maxActions * 100)}%` }} /></div>
                      </div>
                      <b>{shop.totalActions}</b>
                    </div>;
                  })}
                </div>}
            </section>

            <section className="panel platform-health-detail">
              <div className="platform-panel-heading"><div><p className="eyebrow">FIABILITÉ</p><h3>Santé du système</h3><p>Dernières exécutions et notifications qui demandent un suivi.</p></div></div>
              <div className="platform-health-detail-row"><span>Dernier cron réussi</span><strong>{formatPlatformDate(monitoring.health.lastSuccessfulAt)}</strong></div>
              <div className="platform-health-detail-row"><span>Dernière erreur cron</span><strong>{monitoring.health.lastFailureAt ? `${formatPlatformDate(monitoring.health.lastFailureAt)} · ${monitoring.health.lastFailureCode ?? "erreur"}` : "Aucune erreur enregistrée"}</strong></div>
              <div className="platform-health-detail-row"><span>Notifications boutiques échouées</span><strong className={monitoring.metrics.failedShopNotifications ? "platform-text-warning" : ""}>{monitoring.metrics.failedShopNotifications}</strong></div>
              <div className="platform-health-detail-row"><span>Abonnements à renouveler</span><strong>{monitoring.metrics.pastDue}</strong></div>
            </section>
          </div>

          <section className="panel platform-incidents-panel">
            <div className="platform-panel-heading"><div><p className="eyebrow">CENTRE D’ACTIONS</p><h3>Incidents techniques</h3><p>Les erreurs serveur sont regroupées par route et code, sans données personnelles ni secrets.</p></div><span className="platform-incident-count">{monitoring.incidents.length} ouvert(s)</span></div>
            {monitoring.incidents.length === 0
              ? <p className="platform-monitoring-empty">Aucun incident ouvert. Les erreurs 5xx seront consignées ici et les incidents critiques signalés sur Telegram.</p>
              : <div className="platform-incident-list">
                {monitoring.incidents.map((incident) => <article className="platform-incident-row" key={incident.id}>
                  <span className={`platform-incident-severity ${incident.severity}`}>{incident.severity === "critical" ? "CRITIQUE" : "À SURVEILLER"}</span>
                  <div className="platform-incident-info"><strong>{incident.code}</strong><code>{incident.route}</code><small>{incident.occurrences} occurrence(s) · dernière {formatPlatformDate(incident.lastSeenAt)}</small></div>
                  <span className={`platform-incident-status ${incident.status}`}>{incident.status === "open" ? "Nouveau" : "Acquitté"}</span>
                  <div className="platform-incident-actions">
                    {incident.status === "open" && <button className="button button-secondary" disabled={workingIncident === incident.id} onClick={() => void updateIncident(incident.id, "acknowledged")}>Acquitter</button>}
                    <button className="button button-secondary" disabled={workingIncident === incident.id} onClick={() => void updateIncident(incident.id, "resolved")}>Résolu</button>
                  </div>
                </article>)}
              </div>}
          </section>

          {monitoring.inactiveShops.length > 0 && <section className="panel platform-inactive-panel">
            <div className="platform-panel-heading"><div><p className="eyebrow">SUIVI CLIENT</p><h3>Boutiques sans activité récente</h3><p>Absence de connexion ou d’opération mesurée depuis au moins 7 jours.</p></div></div>
            <div className="platform-inactive-list">{monitoring.inactiveShops.slice(0, 5).map((shop) => <div key={shop.id}><span><strong>{shop.name}</strong><small>{shop.planName} · {shop.accessAllowed ? "accès actif" : "accès bloqué"}</small></span><span>{formatPlatformDate(shop.lastActivityAt)}</span></div>)}</div>
          </section>}
        </>}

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
            const activity = monitoring?.topShops.find((item) => item.id === shop.id);
            return (
              <article className="panel platform-shop-card" key={`${shop.id}-${shop.subscription?.id ?? "none"}`}>
                <div className="platform-shop-top">
                  <div><span className="eyebrow">BOUTIQUE</span><h3>{shop.name}</h3><p>{shop.ownerName} · {shop.ownerEmail}</p></div>
                  <span className={`platform-status ${subscription?.accessAllowed ? "is-accessible" : "is-blocked"}`}>{platformStatusLabel(subscription?.effectiveStatus ?? "expired")}</span>
                </div>
                <div className="platform-shop-meta">
                  <span>Créée le {new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium" }).format(new Date(shop.createdAt))}</span>
                  <span>{shop.currency} · {shop.timezone}</span>
                  <span>Activité {activity?.totalActions ?? 0} action(s) · {activity?.sales ?? 0} vente(s)</span>
                  <span>Dernière activité {formatPlatformDate(activity?.lastActivityAt ?? null)}</span>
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
