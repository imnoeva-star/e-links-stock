"use client";

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";

type Session = { userId: string; shopId: string; fullName: string; role: "admin" | "vendor" };
type Category = { id: string; name: string; active: boolean };
type Brand = { id: string; name: string; active: boolean };
type DeviceModel = { id: string; brandId: string; brandName: string; name: string; active: boolean };
type StockItem = {
  id: string; categoryId: string; modelId: string; quantity: number; unitPrice: string | null;
  lowStockThreshold: number; active: boolean; categoryName: string; brandName: string; modelName: string;
};
type Sale = { id: string; createdAt: string; totalAmount: string; sellerName: string; lines: SaleLine[] };
type SaleLine = { category: string; brand: string; model: string; quantity: number; unitPrice: string | null; lineTotal: string | null };
type Member = { id: string; fullName: string; email: string; role: "admin" | "vendor"; active: boolean };
type ShopOption = { shopId: string; name: string };
type Settings = {
  name: string; currency: string; timezone: string; pricesEnabled: boolean;
  telegramChatId: string | null; reportTime: string;
  telegramDelivery?: { status: string; lastError: string | null } | null;
  telegramConfiguration?: { botConfigured: boolean; destinationConfigured: boolean } | null;
};
type TelegramBotLink = { botUsername: string; link: string };
type TelegramDeliveryResult = {
  status: string;
  lastError: string | null;
  botConfigured: boolean;
  destinationConfigured: boolean;
};
type ActionNotice = { text: string; error?: boolean };
type Report = {
  reportDate: string; currency: string; salesCount: number; salesTotal: string;
  salesDetail: Array<{ category: string; brand: string; model: string; quantity: number; amount: string }>;
  stock: Array<{ id: string; category: string; brand: string; model: string; quantity: number; threshold: number; startOfDay: number; addedToday: number }>;
  urgentItems: Array<{ category: string; brand: string; model: string; quantity: number; threshold: number }>;
};
type CatalogData = { categories: Category[]; brands: Brand[]; models: DeviceModel[]; stock: StockItem[] };
type Page = "overview" | "sales" | "stock" | "catalog" | "reports" | "settings";

const CURRENCIES = [
  { value: "USD", label: "USD — Dollar américain" },
  { value: "CDF", label: "CDF — Franc congolais" },
  { value: "EUR", label: "EUR — Euro" },
];

async function api<T>(url: string, method = "GET", body?: unknown): Promise<T> {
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

function money(value: string | number | null | undefined, currency: string) {
  if (value === null || value === undefined || value === "") return "—";
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return new Intl.NumberFormat("fr-FR", { style: "currency", currency, maximumFractionDigits: 2 }).format(number);
}

function initials(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("");
}

function dateKeyInZone(date: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${value("year")}-${value("month")}-${value("day")}`;
}

export default function StockApp() {
  const introRef = useRef<ELinksIntroElement>(null);
  const [introDone, setIntroDone] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [setupRequired, setSetupRequired] = useState(false);
  const [loginShops, setLoginShops] = useState<ShopOption[]>([]);
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);
  const [page, setPage] = useState<Page>("overview");
  const [catalog, setCatalog] = useState<CatalogData>({ categories: [], brands: [], models: [], stock: [] });
  const [sales, setSales] = useState<Sale[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [telegramBotLink, setTelegramBotLink] = useState<TelegramBotLink | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [filter, setFilter] = useState("");
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  const [working, setWorking] = useState(false);

  const showError = useCallback((error: unknown) => {
    setNotice({ text: error instanceof Error ? error.message : "Une erreur est survenue.", error: true });
  }, []);

  const loadWorkspace = useCallback(async () => {
    if (!session) return;
    try {
      const [catalogData, salesData, settingsData] = await Promise.all([
        api<{ categories: Category[]; brands: Brand[]; models: DeviceModel[]; stock: StockItem[] }>("/api/catalog"),
        api<{ sales: Sale[] }>("/api/sales"),
        api<{
          settings: Settings;
          telegramDelivery: Settings["telegramDelivery"];
          telegramConfiguration: Settings["telegramConfiguration"];
        }>("/api/settings"),
      ]);
      setCatalog(catalogData);
      setSales(salesData.sales);
      setSettings({
        ...settingsData.settings,
        telegramDelivery: settingsData.telegramDelivery,
        telegramConfiguration: settingsData.telegramConfiguration,
      });
      if (session.role === "admin") {
        const [reportData, memberData] = await Promise.all([
          api<{ report: Report | null }>("/api/reports/daily"),
          api<{ members: Member[] }>("/api/members"),
        ]);
        setReport(reportData.report);
        setMembers(memberData.members);
      } else {
        setReport(null);
      }
    } catch (error) {
      showError(error);
    }
  }, [session, showError]);

  useEffect(() => {
    let active = true;
    const completeIntro = () => setIntroDone(true);
    const intro = introRef.current;
    intro?.addEventListener("complete", completeIntro);

    api<{ session: Session | null; setupRequired: boolean }>("/api/session")
      .then((result) => {
        if (!active) return;
        setSession(result.session);
        setSetupRequired(result.setupRequired);
      })
      .catch((error: unknown) => {
        if (active) {
          setBootError(error instanceof Error ? error.message : "Le serveur ne répond pas.");
        }
      })
      .finally(() => {
        if (!active) return;
        setBooting(false);
        window.setTimeout(() => {
          if (introRef.current?.playWelcome) {
            void introRef.current.playWelcome();
            window.setTimeout(completeIntro, 3000);
          } else {
            completeIntro();
          }
        }, 0);
      });

    return () => {
      active = false;
      intro?.removeEventListener("complete", completeIntro);
    };
  }, [showError]);

  useEffect(() => {
    if (session) void loadWorkspace();
  }, [session, loadWorkspace]);

  const activeStock = useMemo(() => catalog.stock.filter((item) => item.active), [catalog.stock]);
  const filteredStock = useMemo(() => {
    const query = filter.trim().toLocaleLowerCase("fr");
    if (!query) return activeStock;
    return activeStock.filter((item) =>
      `${item.brandName} ${item.modelName} ${item.categoryName}`.toLocaleLowerCase("fr").includes(query));
  }, [activeStock, filter]);
  const lowStock = activeStock.filter((item) => item.quantity <= item.lowStockThreshold);
  const shopTimezone = settings?.timezone ?? "UTC";
  const todayKey = dateKeyInZone(new Date(), shopTimezone);
  const todaySales = sales.filter((sale) => dateKeyInZone(new Date(sale.createdAt), shopTimezone) === todayKey);
  const todayTotal = todaySales.reduce((sum, sale) => sum + Number(sale.totalAmount || 0), 0);

  async function submit(event: FormEvent<HTMLFormElement>, url: string, method: string, body: unknown, after?: () => void) {
    event.preventDefault();
    setWorking(true);
    setNotice(null);
    try {
      await api(url, method, body);
      after?.();
      await loadWorkspace();
      setNotice({ text: "Enregistré avec succès.", error: false });
    } catch (error) {
      showError(error);
    } finally {
      setWorking(false);
    }
  }

  async function runAction<T>(
    action: () => Promise<T>,
    successMessage: string | ((result: T) => ActionNotice),
    reload = true,
  ) {
    setWorking(true);
    setNotice(null);
    try {
      const result = await action();
      if (reload) await loadWorkspace();
      const notice = typeof successMessage === "function"
        ? successMessage(result)
        : { text: successMessage };
      setNotice({ text: notice.text, error: notice.error ?? false });
    } catch (error) {
      showError(error);
    } finally {
      setWorking(false);
    }
  }

  async function loginOrSetup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const endpoint = setupRequired ? "/api/setup" : "/api/login";
    const body = setupRequired
      ? {
          shopName: form.get("shopName"),
          fullName: form.get("fullName"),
          email: form.get("email"),
          password: form.get("password"),
          currency: form.get("currency"),
          timezone: form.get("timezone"),
        }
      : { email: form.get("email"), password: form.get("password"), shopId: form.get("shopId") || undefined };
    setWorking(true);
    setNotice(null);
    try {
      const loginResult = await api<{ chooseShop?: boolean; shops?: ShopOption[] }>(endpoint, "POST", body);
      if (loginResult.chooseShop && loginResult.shops) {
        setLoginShops(loginResult.shops);
        setNotice({ text: "Choisissez la boutique à ouvrir.", error: false });
        return;
      }
      setLoginShops([]);
      const result = await api<{ session: Session | null; setupRequired: boolean }>("/api/session");
      setSession(result.session);
      setSetupRequired(result.setupRequired);
      setNotice({ text: "Bienvenue dans E-Links Gestion de stock.", error: false });
    } catch (error) {
      showError(error);
    } finally {
      setWorking(false);
    }
  }

  async function logout() {
    setWorking(true);
    setNotice(null);
    try {
      await api("/api/logout", "POST", {});
      setSession(null);
      setLoginShops([]);
      setCatalog({ categories: [], brands: [], models: [], stock: [] });
      setSales([]);
      setSettings(null);
      setReport(null);
      setMembers([]);
      setPage("overview");
      setNotice({ text: "Session fermée.", error: false });
    } catch (error) {
      showError(error);
    } finally {
      setWorking(false);
    }
  }

  async function sellItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const stockItemId = String(form.get("stockItemId") || "");
    const quantity = Number(form.get("quantity"));
    await runAction(() => api("/api/sales", "POST", {
      idempotencyKey: crypto.randomUUID(),
      stockItemId,
      quantity,
    }), "Vente enregistrée. Le stock a été mis à jour.");
    formElement.reset();
  }

  async function renameItem(kind: string, id: string, currentName: string) {
    const name = window.prompt("Nouveau nom :", currentName)?.trim();
    if (!name || name === currentName) return;
    await runAction(() => api("/api/catalog", "PATCH", { kind, id, name }), "Modification enregistrée.");
  }

  async function toggleCatalog(kind: string, item: { id: string; active: boolean }) {
    if (item.active) {
      const confirmed = window.confirm("Désactiver cet élément ? Il restera dans l'historique.");
      if (!confirmed) return;
      await runAction(() => api("/api/catalog", "DELETE", { kind, id: item.id }), "Élément désactivé.");
    } else {
      await runAction(() => api("/api/catalog", "PATCH", { kind, id: item.id, active: true }), "Élément réactivé.");
    }
  }

  async function deleteCatalogItem(kind: string, item: { id: string; name: string }) {
    if (!window.confirm(`Supprimer définitivement « ${item.name} » ? Cette suppression est possible uniquement si aucun historique ne le référence.`)) return;
    await runAction(
      () => api("/api/catalog", "DELETE", { kind, id: item.id, hard: true }),
      kind === "stock" ? "Article supprimé." : "Élément supprimé.",
    );
  }

  async function updateStockItem(item: StockItem) {
    const unitPrice = window.prompt("Prix unitaire (laisser vide pour aucun prix) :", item.unitPrice ?? "");
    if (unitPrice === null) return;
    const threshold = window.prompt("Seuil d'alerte :", String(item.lowStockThreshold));
    if (threshold === null) return;
    await runAction(() => api("/api/catalog", "PATCH", {
      kind: "stock",
      id: item.id,
      unitPrice: unitPrice.trim() === "" ? null : Number(unitPrice),
      lowStockThreshold: Number(threshold),
    }), "Fiche de stock mise à jour.");
  }

  if (!introDone || booting) {
    return (
      <main className="boot-screen">
        <e-links-intro ref={introRef} aria-label="Bienvenue dans E-Links" suppressHydrationWarning />
        <span className="boot-label">Chargement de votre espace de stock…</span>
      </main>
    );
  }

  if (bootError) {
    return (
      <main className="auth-page">
        <section className="auth-brand">
          <div className="brand-mark">E</div>
          <p className="eyebrow">E-LINKS · GESTION DE STOCK</p>
          <h1>Votre espace<br /><span>se prépare.</span></h1>
          <p className="auth-copy">La base de données ou les variables d’environnement ne sont pas encore configurées.</p>
        </section>
        <section className="auth-card">
          <p className="eyebrow">CONFIGURATION REQUISE</p>
          <h2>Connexion au serveur impossible</h2>
          <p className="muted">{bootError}</p>
          <p className="auth-footnote">Configurez DATABASE_URL et SESSION_SECRET, puis rechargez cette page.</p>
          <button className="button button-secondary button-wide" onClick={() => window.location.reload()}>Réessayer <span>↻</span></button>
        </section>
      </main>
    );
  }

  if (!session) {
    return (
      <main className="auth-page">
        <section className="auth-brand">
          <div className="brand-mark">E</div>
          <p className="eyebrow">E-LINKS · GESTION DE STOCK</p>
          <h1>Le stock clair.<br /><span>Le commerce fluide.</span></h1>
          <p className="auth-copy">Accessoires, pièces et ventes réunis dans un espace simple, pensé pour votre boutique.</p>
          <div className="auth-proof"><span className="proof-dot" /> Vos données restent isolées par boutique</div>
        </section>
        <section className="auth-card">
          <p className="eyebrow">{setupRequired ? "PREMIÈRE CONFIGURATION" : "ESPACE DE TRAVAIL"}</p>
          <h2>{setupRequired ? "Créons votre boutique" : "Content de vous revoir"}</h2>
          <p className="muted">{setupRequired ? "Créez le compte Admin pour commencer." : "Connectez-vous pour gérer votre stock."}</p>
          <form onSubmit={loginOrSetup} className="form-stack">
            {setupRequired && <>
              <label>Nom de la boutique<input name="shopName" required maxLength={120} placeholder="Ma boutique" /></label>
              <label>Votre nom<input name="fullName" required maxLength={120} placeholder="Nom complet" /></label>
            </>}
            <label>Adresse e-mail<input name="email" type="email" required autoComplete="email" placeholder="vous@exemple.com" /></label>
            <label>Mot de passe<input name="password" type="password" required minLength={setupRequired ? 10 : 1} autoComplete={setupRequired ? "new-password" : "current-password"} placeholder={setupRequired ? "10 caractères minimum" : "Votre mot de passe"} /></label>
            {!setupRequired && loginShops.length > 1 && <label>Boutique<select name="shopId" required defaultValue=""><option value="" disabled>Choisir une boutique</option>{loginShops.map((shop) => <option key={shop.shopId} value={shop.shopId}>{shop.name}</option>)}</select></label>}
            {setupRequired && <>
              <div className="form-row">
                <label>Devise<select name="currency" defaultValue="CDF" required>{CURRENCIES.map((currency) => <option key={currency.value} value={currency.value}>{currency.label}</option>)}</select></label>
                <label>Fuseau horaire<input name="timezone" defaultValue="Africa/Abidjan" required /></label>
              </div>
            </>}
            <button className="button button-primary button-wide" disabled={working}>{working ? "Veuillez patienter…" : setupRequired ? "Créer ma boutique" : "Se connecter"} <span>→</span></button>
          </form>
          {notice && <p className={notice.error ? "notice notice-error" : "notice"}>{notice.text}</p>}
          <p className="auth-footnote">Connexion sécurisée · Accès réservé aux membres de la boutique</p>
        </section>
      </main>
    );
  }

  const nav: Array<{ id: Page; label: string; icon: string; admin?: boolean }> = [
    { id: "overview", label: "Vue d'ensemble", icon: "◫" },
    { id: "sales", label: "Ventes", icon: "↗" },
    { id: "stock", label: "Stock", icon: "▦" },
    { id: "catalog", label: "Catalogue", icon: "◇", admin: true },
    { id: "reports", label: "Rapports", icon: "▤", admin: true },
    { id: "settings", label: "Paramètres", icon: "⚙", admin: true },
  ];
  const currentLabel = nav.find((item) => item.id === page)?.label ?? "Vue d'ensemble";

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-brand">
          <div className="brand-mark brand-mark-small">E</div>
          <div><strong>E-Links</strong><span>GESTION DE STOCK</span></div>
        </div>
        <div className="shop-chip"><span className="shop-avatar">{initials(settings?.name ?? "E")}</span><span className="shop-name">{settings?.name ?? "Ma boutique"}<small>Boutique active</small></span><span className="chip-caret">⌄</span></div>
        <p className="nav-caption">ESPACE DE TRAVAIL</p>
        <nav className="main-nav" aria-label="Navigation principale">
          {nav.filter((item) => !item.admin || session.role === "admin").map((item) => (
            <button key={item.id} className={`nav-link ${page === item.id ? "is-active" : ""}`} onClick={() => setPage(item.id)}>
              <span className="nav-icon">{item.icon}</span>{item.label}
              {item.id === "stock" && lowStock.length > 0 && <span className="nav-count">{lowStock.length}</span>}
            </button>
          ))}
        </nav>
        <div className="sidebar-spacer" />
        <div className="sidebar-tip"><span className="tip-icon">✦</span><strong>Un conseil</strong><p>Gardez vos seuils d’alerte à jour pour anticiper les ruptures.</p><button onClick={() => setPage("stock")}>Voir les stocks <span>→</span></button></div>
        <button className="profile-button" onClick={logout}>
          <span className="profile-avatar">{initials(session.fullName)}</span>
          <span className="profile-details">{session.fullName}<small>{session.role === "admin" ? "Administrateur" : "Vendeur"}</small></span>
          <span className="profile-exit">↗ Déconnexion</span>
        </button>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="breadcrumb"><span>Workspace</span><b>/</b><strong>{currentLabel}</strong></div>
          <div className="topbar-actions"><span className="live-indicator"><i /> Données à jour</span><span className="topbar-divider" /><span className="today-label">{new Intl.DateTimeFormat("fr-FR", { dateStyle: "long" }).format(new Date())}</span><button className="icon-button" title="Actualiser" onClick={() => void loadWorkspace()}>↻</button><button className="topbar-logout" onClick={logout} disabled={working}><span aria-hidden="true">↗</span> Déconnexion</button></div>
        </header>

        <div className="content-wrap">
          {notice && <div role="status" className={`toast ${notice.error ? "toast-error" : ""}`}><span>{notice.error ? "!" : "✓"}</span>{notice.text}<button onClick={() => setNotice(null)} aria-label="Fermer">×</button></div>}

          {page === "overview" && <Overview
            name={session.fullName}
            todaySales={todaySales.length}
            todayTotal={todayTotal}
            activeCount={activeStock.length}
            lowStock={lowStock}
            sales={sales.slice(0, 5)}
            currency={settings?.currency ?? "XOF"}
            pricesEnabled={settings?.pricesEnabled ?? true}
            timezone={settings?.timezone ?? "UTC"}
            onNavigate={setPage}
          />}
          {page === "sales" && <section className="page-section">
            <PageHeading eyebrow="POINT DE VENTE" title="Nouvelle vente" subtitle="Choisissez un article disponible et confirmez la quantité." />
            <div className="sale-layout">
              <div className="panel sale-panel">
                <div className="panel-heading"><div><h3>Enregistrer une vente</h3><p>Le stock est vérifié et décrémenté immédiatement.</p></div><span className="panel-symbol">↗</span></div>
                <form className="form-stack" onSubmit={sellItem}>
                  <label>Rechercher un article<input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Modèle ou accessoire…" /></label>
                  <label>Article
                    <select name="stockItemId" required defaultValue="">
                      <option value="" disabled>Choisir un article en stock</option>
                      {filteredStock.filter((item) => item.quantity > 0).map((item) => (
                        <option key={item.id} value={item.id}>{item.brandName} {item.modelName} · {item.categoryName} — {item.quantity} disponible(s)</option>
                      ))}
                    </select>
                  </label>
                  <label>Quantité<input name="quantity" type="number" min="1" step="1" required defaultValue="1" /></label>
                  <button className="button button-primary" disabled={working || activeStock.every((item) => item.quantity === 0)}>{working ? "Enregistrement…" : "Confirmer la vente"} <span>→</span></button>
                </form>
                <p className="secure-note"><span>✓</span> Vente protégée contre les doublons et les stocks négatifs.</p>
              </div>
              <div className="panel sale-summary">
                <p className="eyebrow">DISPONIBILITÉ</p><h3>{activeStock.reduce((sum, item) => sum + item.quantity, 0)} <span>unités</span></h3>
                <p className="muted">sur {activeStock.length} fiches de stock actives</p>
                <div className="summary-rule" />
                <div className="summary-stat"><span>Stock bas</span><strong className={lowStock.length ? "text-warning" : ""}>{lowStock.length} article(s)</strong></div>
                <div className="summary-stat"><span>Ruptures</span><strong>{activeStock.filter((item) => item.quantity === 0).length} article(s)</strong></div>
              </div>
            </div>
            <SalesTable sales={sales} currency={settings?.currency ?? "XOF"} pricesEnabled={settings?.pricesEnabled ?? true} />
          </section>}

          {page === "stock" && <section className="page-section">
            <PageHeading eyebrow="INVENTAIRE" title="État du stock" subtitle="Disponibilité en temps réel, seuils et réapprovisionnements." action={session.role === "admin" ? <button className="button button-primary" onClick={() => setPage("catalog")}>＋ Ajouter un article</button> : undefined} />
            <div className="stock-toolbar"><label className="search-field"><span>⌕</span><input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Rechercher un modèle ou un accessoire…" /></label><span className="toolbar-count">{filteredStock.length} article(s)</span></div>
            <StockTable
              stock={filteredStock}
              currency={settings?.currency ?? "XOF"}
              pricesEnabled={settings?.pricesEnabled ?? true}
              isAdmin={session.role === "admin"}
              onRestock={(item) => void submitRestock(item)}
              onEdit={(item) => void updateStockItem(item)}
              onDelete={(item) => void deleteCatalogItem("stock", { id: item.id, name: `${item.brandName} ${item.modelName} · ${item.categoryName}` })}
            />
          </section>}

          {page === "catalog" && <section className="page-section">
            <PageHeading eyebrow="CONFIGURATION" title="Catalogue dynamique" subtitle="Créez les accessoires, marques et modèles propres à votre boutique." />
            {session.role === "admin" ? <CatalogManager
              catalog={catalog}
              working={working}
              submit={submit}
              toggle={toggleCatalog}
              deleteItem={deleteCatalogItem}
              rename={renameItem}
              editStock={updateStockItem}
              currency={settings?.currency ?? "XOF"}
            /> : <div className="empty-panel">La gestion du catalogue est réservée à l’Admin.</div>}
          </section>}

          {page === "reports" && <section className="page-section">
            <PageHeading eyebrow="ANALYSE" title="Rapports & alertes" subtitle="Récapitulatif des ventes et état du stock de votre boutique." action={<button className="button button-primary" disabled={working} onClick={() => void runAction(
              () => api<{ telegramDelivery: TelegramDeliveryResult }>("/api/reports/daily", "POST", {}),
              ({ telegramDelivery }) => {
                if (telegramDelivery.status === "sent") return { text: "Rapport du jour envoyé via Telegram." };
                if (!telegramDelivery.botConfigured) return { text: "Rapport généré, mais TELEGRAM_BOT_TOKEN manque dans les variables Render.", error: true };
                if (!telegramDelivery.destinationConfigured) return { text: "Rapport généré, mais aucun chat Telegram n'est lié à cette boutique.", error: true };
                return {
                  text: `Rapport généré, mais l'envoi Telegram est ${telegramDelivery.status}.${telegramDelivery.lastError ? ` ${telegramDelivery.lastError}` : ""}`,
                  error: true,
                };
              },
            )}>↗ Envoyer le rapport du jour</button>} />
            <div className="report-kpis">
              <Metric label="Ventes du rapport" value={report?.salesCount ?? 0} detail={report?.reportDate ?? "Aucun rapport généré"} icon="↗" />
              <Metric label="Montant des ventes" value={money(report?.salesTotal, report?.currency ?? settings?.currency ?? "XOF")} detail="Pour la journée du rapport" icon="◈" />
              <Metric label="Alertes de stock" value={report?.urgentItems.length ?? lowStock.length} detail="Sous le seuil ou épuisés" icon="!" />
            </div>
            {report ? <div className="report-grid">
              <div className="panel"><div className="panel-heading"><div><h3>Détail des ventes</h3><p>Par modèle et accessoire · {report.reportDate}</p></div></div><SalesDetail lines={report.salesDetail} currency={report.currency} /></div>
              <div className="panel"><div className="panel-heading"><div><h3>Situation des stocks</h3><p>Départ, entrées et disponible actuel</p></div></div>
                <div className="report-stock-list">{report.stock.map((item, index) => <div className="report-stock-row" key={`${item.id}-${index}`}><div><strong>{item.brand} {item.model}</strong><small>{item.category}</small></div><div className="report-stock-numbers"><span>Départ <b>{item.startOfDay}</b></span><span>Ajout <b>+{item.addedToday}</b></span><span>Actuel <b className={item.quantity <= item.threshold ? "text-warning" : ""}>{item.quantity}</b></span></div></div>)}</div>
              </div>
            </div> : <div className="empty-panel"><span className="empty-icon">▤</span><h3>Votre rapport apparaîtra ici</h3><p>Générez le rapport du jour pour voir le détail des ventes, les mouvements et les alertes.</p></div>}
          </section>}

          {page === "settings" && <section className="page-section">
            <PageHeading eyebrow="ADMINISTRATION" title="Paramètres de la boutique" subtitle="Configurez les prix, le rapport quotidien et votre connexion Telegram." />
            {session.role === "admin" && settings && <div className="settings-grid">
              <div className="panel"><div className="panel-heading"><div><h3>Préférences de la boutique</h3><p>Les paramètres s'appliquent uniquement à cette boutique.</p></div></div>
                <form id="shop-settings-form" className="form-stack" onSubmit={(event) => submit(event, "/api/settings", "PATCH", readSettings(event))}>
                  <label>Devise<select name="currency" defaultValue={settings.currency} required>{CURRENCIES.map((currency) => <option key={currency.value} value={currency.value}>{currency.label}</option>)}</select></label>
                  <label>Fuseau horaire<input name="timezone" defaultValue={settings.timezone} required /></label>
                  <label>Heure d'envoi du rapport<input name="reportTime" type="time" defaultValue={settings.reportTime} required /></label>
                  <label className="toggle-row"><span><strong>Afficher et enregistrer les prix</strong><small>Désactivez si la boutique ne suit pas les montants.</small></span><input name="pricesEnabled" type="checkbox" defaultChecked={settings.pricesEnabled} /></label>
                  <label>Chat ID Telegram<input name="telegramChatId" defaultValue={settings.telegramChatId ?? ""} placeholder="Ex. -1001234567890" /></label>
                </form>
                <p className="secure-note"><span>i</span> Le jeton du bot est conservé côté serveur dans TELEGRAM_BOT_TOKEN.</p>
                {!settings.telegramConfiguration?.botConfigured && <p className="telegram-status telegram-status-error">TELEGRAM_BOT_TOKEN n'est pas configuré dans les variables d'environnement Render.</p>}
                {settings.telegramConfiguration?.botConfigured && !settings.telegramChatId && <p className="telegram-status telegram-status-muted">Activez le bot ci-dessous, envoyez /start et copiez le Chat ID qu'il vous répondra.</p>}
                {settings.telegramDelivery && <p className={`telegram-status ${settings.telegramDelivery.status === "failed" ? "telegram-status-error" : ""}`}>
                  {settings.telegramDelivery.status === "failed"
                    ? `Dernier envoi échoué : ${settings.telegramDelivery.lastError ?? "consultez les journaux serveur."}`
                    : "Une notification est en attente d’envoi ; l’ordonnanceur la retentera."}
                </p>}
                <div className="telegram-actions">
                  <button
                    className="button button-secondary"
                    disabled={working || !settings.telegramConfiguration?.botConfigured}
                    onClick={() => void runAction(
                      async () => {
                        const connection = await api<TelegramBotLink>("/api/telegram/connect", "POST", {});
                        setTelegramBotLink(connection);
                        return connection;
                      },
                      "Bot activé. Ouvrez le lien Telegram et envoyez /start.",
                      false,
                    )}
                  >
                    Activer le bot et obtenir le lien
                  </button>
                  <button
                    className="button button-secondary"
                    disabled={working || !settings.telegramConfiguration?.botConfigured || !settings.telegramChatId}
                    onClick={() => void runAction(
                      () => api<{ botUsername: string | null }>("/api/telegram/test", "POST", {}),
                      ({ botUsername }) => ({ text: `Message de test envoyé${botUsername ? ` par @${botUsername}` : ""}.` }),
                      false,
                    )}
                  >
                    Tester Telegram
                  </button>
                </div>
                {telegramBotLink && <p className="telegram-status telegram-link-note">
                  Ouvrez <a href={telegramBotLink.link} target="_blank" rel="noopener noreferrer">@{telegramBotLink.botUsername}</a> dans Telegram, puis envoyez /start. Dans un groupe, ajoutez le bot puis envoyez /start@{telegramBotLink.botUsername}. Il vous donnera le Chat ID à enregistrer ci-dessus.
                </p>}
                <button className="button button-primary button-wide settings-save-button" type="submit" form="shop-settings-form" disabled={working}>Enregistrer les paramètres</button>
              </div>
              <div className="panel"><div className="panel-heading"><div><h3>Utilisateurs & rôles</h3><p>Accès Admin ou Vendeur à cette boutique.</p></div></div>
                <form className="form-stack compact-form" onSubmit={(event) => {
                  const formElement = event.currentTarget;
                  const form = new FormData(formElement);
                  void submit(event, "/api/members", "POST", {
                    fullName: form.get("fullName"), email: form.get("email"), password: form.get("password"), role: form.get("role"),
                  }, () => formElement.reset());
                }}>
                  <label>Nom complet<input name="fullName" required maxLength={120} /></label>
                  <label>E-mail<input name="email" type="email" required /></label>
                  <label>Mot de passe temporaire<input name="password" type="password" minLength={10} required /></label>
                  <label>Rôle<select name="role" defaultValue="vendor"><option value="vendor">Vendeur</option><option value="admin">Admin</option></select></label>
                  <button className="button button-secondary" disabled={working}>＋ Ajouter un compte</button>
                </form>
                <div className="member-list">{members.map((member) => <div className="member-row" key={member.id}>
                  <span className="profile-avatar">{initials(member.fullName)}</span><span className="member-info"><strong>{member.fullName}</strong><small>{member.email}</small></span><span className="role-pill">{member.role === "admin" ? "Admin" : "Vendeur"}</span>
                  {member.id !== session.userId && <>
                    <button className="text-button" onClick={() => void runAction(() => api("/api/members", "PATCH", { userId: member.id, role: member.role === "admin" ? "vendor" : "admin" }), member.role === "admin" ? "Rôle Vendeur attribué." : "Rôle Admin attribué.")}>{member.role === "admin" ? "Rétrograder" : "Promouvoir"}</button>
                    <button className="text-button" onClick={() => void runAction(() => api("/api/members", "PATCH", { userId: member.id, active: !member.active }), member.active ? "Compte désactivé." : "Compte réactivé.")}>{member.active ? "Désactiver" : "Réactiver"}</button>
                  </>}
                </div>)}</div>
              </div>
            </div>}
          </section>}
          <footer className="page-footer"><span>© {new Date().getFullYear()} E-Links Gestion de stock</span><span>Indépendant · Multi-boutiques · {settings?.name ?? "E-Links"}</span></footer>
        </div>
      </main>
    </div>
  );

  async function submitRestock(item: StockItem) {
    const value = window.prompt(`Quantité à ajouter pour ${item.brandName} ${item.modelName} · ${item.categoryName} :`);
    if (!value) return;
    const quantity = Number(value);
    if (!Number.isInteger(quantity) || quantity <= 0) {
      setNotice({ text: "Saisissez une quantité entière supérieure à zéro.", error: true });
      return;
    }
    await runAction(() => api("/api/restocks", "POST", { stockItemId: item.id, quantity }), "Réapprovisionnement enregistré.");
  }
}

function readSettings(event: FormEvent<HTMLFormElement>) {
  const form = new FormData(event.currentTarget);
  return {
    currency: form.get("currency"),
    timezone: form.get("timezone"),
    reportTime: form.get("reportTime"),
    pricesEnabled: form.get("pricesEnabled") === "on",
    telegramChatId: form.get("telegramChatId"),
  };
}

function PageHeading({ eyebrow, title, subtitle, action }: { eyebrow: string; title: string; subtitle: string; action?: React.ReactNode }) {
  return <div className="page-heading"><div><p className="eyebrow">{eyebrow}</p><h1>{title}</h1><p className="page-subtitle">{subtitle}</p></div>{action && <div className="heading-action">{action}</div>}</div>;
}

function Metric({ label, value, detail, icon }: { label: string; value: React.ReactNode; detail: string; icon: string }) {
  return <div className="metric-card"><div className="metric-top"><span>{label}</span><span className="metric-icon">{icon}</span></div><strong className="metric-value">{value}</strong><span className="metric-detail">{detail}</span></div>;
}

function Overview({ name, todaySales, todayTotal, activeCount, lowStock, sales, currency, pricesEnabled, timezone, onNavigate }: {
  name: string; todaySales: number; todayTotal: number; activeCount: number; lowStock: StockItem[]; sales: Sale[];
  currency: string; pricesEnabled: boolean; timezone: string; onNavigate: (page: Page) => void;
}) {
  return <section className="page-section">
    <div className="welcome-row"><div><p className="eyebrow">VOTRE BOUTIQUE, EN UN COUP D’ŒIL</p><h1>Bonjour, {name.split(" ")[0]} <span className="wave">✦</span></h1><p className="page-subtitle">Voici ce qui se passe dans votre espace aujourd’hui.</p></div><span className="date-badge">{new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long" }).format(new Date())}</span></div>
    <div className="metric-grid">
      <Metric label="Ventes aujourd'hui" value={todaySales} detail="Transactions enregistrées" icon="↗" />
      <Metric label="Montant du jour" value={pricesEnabled ? money(todayTotal, currency) : "Masqué"} detail={pricesEnabled ? "Sur les ventes du jour" : "Suivi des prix désactivé"} icon="◈" />
      <Metric label="Fiches actives" value={activeCount} detail="Références disponibles" icon="▦" />
      <Metric label="Alertes de stock" value={lowStock.length} detail={lowStock.length ? "À vérifier rapidement" : "Tout est sous contrôle"} icon="!" />
    </div>
    <div className="overview-grid">
      <div className="panel"><div className="panel-heading"><div><h3>Activité récente</h3><p>Les dernières ventes enregistrées</p></div><button className="text-button" onClick={() => onNavigate("sales")}>Toutes les ventes <span>→</span></button></div>
        {sales.length ? <SalesTable sales={sales} currency={currency} pricesEnabled={pricesEnabled} compact /> : <div className="inline-empty"><span>↗</span><div><strong>Aucune vente pour le moment</strong><small>Les ventes apparaîtront ici après leur enregistrement.</small></div></div>}
      </div>
      <div className="panel"><div className="panel-heading"><div><h3>À surveiller</h3><p>Articles sous leur seuil configuré</p></div><span className="alert-count">{lowStock.length}</span></div>
        {lowStock.length ? <div className="alert-list">{lowStock.slice(0, 5).map((item) => <div className="alert-row" key={item.id}><span className={`alert-symbol ${item.quantity === 0 ? "is-empty" : ""}`}>{item.quantity === 0 ? "!" : "↓"}</span><div className="alert-item"><strong>{item.brandName} {item.modelName}</strong><small>{item.categoryName}</small></div><span className={item.quantity === 0 ? "stock-zero" : "stock-low"}>{item.quantity === 0 ? "Épuisé" : `${item.quantity} restant(s)`}</span></div>)}</div> : <div className="inline-empty"><span>✓</span><div><strong>Aucune alerte</strong><small>Les seuils sont respectés.</small></div></div>}
        <button className="subtle-link" onClick={() => onNavigate("stock")}>Consulter le stock <span>→</span></button>
      </div>
    </div>
    <SalesChart sales={sales} currency={currency} pricesEnabled={pricesEnabled} timezone={timezone} />
    <div className="quick-actions"><div><span className="eyebrow">ACCÈS RAPIDE</span><h3>Que souhaitez-vous faire ?</h3></div><button onClick={() => onNavigate("sales")}><span className="quick-icon">↗</span><span><strong>Enregistrer une vente</strong><small>Déduire du stock disponible</small></span><b>→</b></button><button onClick={() => onNavigate("stock")}><span className="quick-icon quick-icon-violet">▦</span><span><strong>Voir le stock</strong><small>Vérifier les quantités disponibles</small></span><b>→</b></button></div>
  </section>;
}

function SalesChart({ sales, currency, pricesEnabled, timezone }: { sales: Sale[]; currency: string; pricesEnabled: boolean; timezone: string }) {
  const todayKey = dateKeyInZone(new Date(), timezone);
  const [year, month, day] = todayKey.split("-").map(Number);
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(Date.UTC(year, month - 1, day - (6 - index), 12));
    const dateKey = dateKeyInZone(date, timezone);
    const daySales = sales.filter((sale) => dateKeyInZone(new Date(sale.createdAt), timezone) === dateKey);
    const total = daySales.reduce((sum, sale) => sum + Number(sale.totalAmount || 0), 0);
    return { date, dateKey, count: daySales.length, total };
  });
  const maximum = Math.max(1, ...days.map((day) => day.total));
  const hasSales = days.some((day) => day.count > 0);

  return <div className="panel chart-panel">
    <div className="panel-heading"><div><h3>Tendance des ventes</h3><p>Activité sur les 7 derniers jours</p></div><span className="chart-legend"><i /> {pricesEnabled ? "Montant" : "Transactions"}</span></div>
    {hasSales ? <div className="chart-bars" role="img" aria-label="Graphique des ventes sur les sept derniers jours">
      {days.map((day) => {
        const height = pricesEnabled ? (day.total / maximum) * 100 : (day.count / Math.max(1, ...days.map((value) => value.count))) * 100;
        const value = pricesEnabled ? money(day.total, currency) : `${day.count} vente(s)`;
        return <div className="chart-day" key={day.dateKey} title={`${value} · ${new Intl.DateTimeFormat("fr-FR", { dateStyle: "long", timeZone: timezone }).format(day.date)}`}>
          <div className="chart-column"><span className="chart-value">{day.count ? (pricesEnabled ? money(day.total, currency) : day.count) : ""}</span><div className={`chart-bar ${day.dateKey === todayKey ? "chart-bar-today" : ""}`} style={{ height: `${Math.max(day.count ? 8 : 3, height)}%` }} /></div>
          <span className="chart-label">{new Intl.DateTimeFormat("fr-FR", { weekday: "short", timeZone: timezone }).format(day.date)}</span>
        </div>;
      })}
    </div> : <div className="chart-empty">Les ventes des sept derniers jours apparaîtront ici.</div>}
  </div>;
}

function SalesTable({ sales, currency, pricesEnabled, compact = false }: { sales: Sale[]; currency: string; pricesEnabled: boolean; compact?: boolean }) {
  return <div className="table-scroll"><table className="data-table"><thead><tr><th>Référence</th><th>Vendeur</th><th>Date</th><th>Articles</th><th className="align-right">Montant</th></tr></thead><tbody>
    {sales.map((sale) => <tr key={sale.id}><td><span className="sale-ref">#{sale.id.slice(0, 8).toUpperCase()}</span></td><td>{sale.sellerName}</td><td>{new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(sale.createdAt))}</td><td>{Array.isArray(sale.lines) ? sale.lines.map((line) => `${line.brand} ${line.model} · ${line.category} ×${line.quantity}`).join(", ") : "—"}</td><td className="align-right amount-cell">{pricesEnabled ? money(sale.totalAmount, currency) : "—"}</td></tr>)}
  </tbody></table>{!sales.length && !compact && <div className="table-empty">Aucune vente dans la période sélectionnée.</div>}</div>;
}

function StockTable({ stock, currency, pricesEnabled, isAdmin, onRestock, onEdit, onDelete }: {
  stock: StockItem[]; currency: string; pricesEnabled: boolean; isAdmin: boolean;
  onRestock: (item: StockItem) => void; onEdit: (item: StockItem) => void; onDelete: (item: StockItem) => void;
}) {
  return <div className="panel stock-panel"><div className="table-scroll"><table className="data-table"><thead><tr><th>Modèle</th><th>Accessoire</th><th>Prix unitaire</th><th>Seuil</th><th>Disponible</th><th>État</th>{isAdmin && <th className="align-right">Actions</th>}</tr></thead><tbody>
    {stock.map((item) => <tr key={item.id}><td><div className="model-cell"><span className="model-glyph">{item.brandName.slice(0, 1)}</span><span><strong>{item.brandName} {item.modelName}</strong><small>Réf. {item.id.slice(0, 7).toUpperCase()}</small></span></div></td><td>{item.categoryName}</td><td>{pricesEnabled ? money(item.unitPrice, currency) : "Désactivé"}</td><td>{item.lowStockThreshold}</td><td><strong className={item.quantity <= item.lowStockThreshold ? "text-warning" : ""}>{item.quantity} u.</strong></td><td><span className={`status-pill ${item.quantity === 0 ? "status-empty" : item.quantity <= item.lowStockThreshold ? "status-low" : "status-ok"}`}><i />{item.quantity === 0 ? "Épuisé" : item.quantity <= item.lowStockThreshold ? "Stock bas" : "Disponible"}</span></td>{isAdmin && <td className="align-right action-cell"><button className="small-action" onClick={() => onEdit(item)}>Modifier</button><button className="small-action" onClick={() => onRestock(item)}>＋ Entrée</button><button className="small-action small-action-danger" onClick={() => onDelete(item)}>Supprimer</button></td>}</tr>)}
  </tbody></table>{stock.length === 0 && <div className="table-empty">Aucun article ne correspond à cette recherche.</div>}</div></div>;
}

function CatalogManager({ catalog, working, submit, toggle, deleteItem, rename, editStock, currency }: {
  catalog: CatalogData; working: boolean;
  submit: (event: FormEvent<HTMLFormElement>, url: string, method: string, body: unknown, after?: () => void) => Promise<void>;
  toggle: (kind: string, item: { id: string; active: boolean }) => Promise<void>;
  deleteItem: (kind: string, item: { id: string; name: string }) => Promise<void>;
  rename: (kind: string, id: string, name: string) => Promise<void>;
  editStock: (item: StockItem) => Promise<void>;
  currency: string;
}) {
  const activeBrands = catalog.brands.filter((item) => item.active);
  const activeCategories = catalog.categories.filter((item) => item.active);
  const activeModels = catalog.models.filter((item) => item.active);
  return <div className="catalog-grid">
    <CatalogCard title="Types d’accessoires" subtitle="Catégories entièrement personnalisables" count={catalog.categories.length} icon="◇">
      <form className="inline-create" onSubmit={(event) => { const form = event.currentTarget; const name = new FormData(form).get("name"); void submit(event, "/api/catalog", "POST", { kind: "category", name }, () => form.reset()); }}><input name="name" required maxLength={80} placeholder="Ex. Écran, batterie…" /><button disabled={working}>＋ Ajouter</button></form>
      <CatalogItems items={catalog.categories} kind="category" rename={rename} toggle={toggle} deleteItem={deleteItem} />
    </CatalogCard>
    <CatalogCard title="Marques" subtitle="Marques de vos appareils" count={catalog.brands.length} icon="◉">
      <form className="inline-create" onSubmit={(event) => { const form = event.currentTarget; const name = new FormData(form).get("name"); void submit(event, "/api/catalog", "POST", { kind: "brand", name }, () => form.reset()); }}><input name="name" required maxLength={80} placeholder="Nom de marque" /><button disabled={working}>＋ Ajouter</button></form>
      <CatalogItems items={catalog.brands} kind="brand" rename={rename} toggle={toggle} deleteItem={deleteItem} />
    </CatalogCard>
    <CatalogCard title="Modèles" subtitle="Rattachés à une marque" count={catalog.models.length} icon="▣">
      <form className="form-stack compact-form" onSubmit={(event) => { const form = event.currentTarget; const data = new FormData(form); void submit(event, "/api/catalog", "POST", { kind: "model", brandId: data.get("brandId"), name: data.get("name") }, () => form.reset()); }}>
        <select name="brandId" required defaultValue=""><option value="" disabled>Choisir une marque</option>{activeBrands.map((brand) => <option key={brand.id} value={brand.id}>{brand.name}</option>)}</select>
        <div className="inline-create"><input name="name" required maxLength={100} placeholder="Ex. Modèle ou référence" /><button disabled={working}>＋ Ajouter</button></div>
      </form>
      <CatalogItems items={catalog.models.map((item) => ({ ...item, displayName: `${item.brandName} ${item.name}` }))} kind="model" rename={rename} toggle={toggle} deleteItem={deleteItem} />
    </CatalogCard>
    <CatalogCard title="Fiches de stock" subtitle="Liaison accessoire + modèle" count={catalog.stock.length} icon="▦">
      <form className="form-stack compact-form" onSubmit={(event) => {
        const form = event.currentTarget;
        const data = new FormData(form);
        const priceValue = String(data.get("unitPrice") ?? "").trim();
        void submit(event, "/api/catalog", "POST", {
          kind: "stock", categoryId: data.get("categoryId"), modelId: data.get("modelId"),
          quantity: Number(data.get("quantity")), unitPrice: priceValue === "" ? null : Number(priceValue),
          lowStockThreshold: Number(data.get("threshold")),
        }, () => form.reset());
      }}>
        <select name="categoryId" required defaultValue=""><option value="" disabled>Type d’accessoire</option>{activeCategories.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
        <select name="modelId" required defaultValue=""><option value="" disabled>Marque et modèle</option>{activeModels.map((item) => <option key={item.id} value={item.id}>{item.brandName} {item.name}</option>)}</select>
        <div className="form-row"><label>Quantité initiale<input name="quantity" type="number" min="0" step="1" defaultValue="0" required /></label><label>Seuil bas<input name="threshold" type="number" min="0" step="1" defaultValue="0" required /></label></div>
        <label>Prix unitaire ({currency})<input name="unitPrice" type="number" min="0" step="0.01" placeholder="Facultatif" /></label>
        <button className="button button-secondary" disabled={working}>Créer la fiche de stock</button>
      </form>
      <div className="catalog-stock-list">{catalog.stock.map((item) => <div className={`catalog-stock-row ${item.active ? "" : "is-inactive"}`} key={item.id}><span><strong>{item.brandName} {item.modelName}</strong><small>{item.categoryName} · {item.quantity} unité(s) · alerte à {item.lowStockThreshold}</small></span><button className="mini-icon-button" title="Modifier prix et seuil" onClick={() => void editStock(item)}>✎</button><button className="mini-icon-button" title={item.active ? "Désactiver" : "Réactiver"} onClick={() => void toggle("stock", item)}>{item.active ? "−" : "+"}</button><button className="mini-icon-button delete-icon" title="Supprimer si aucun historique" onClick={() => void deleteItem("stock", { id: item.id, name: `${item.brandName} ${item.modelName} · ${item.categoryName}` })}>×</button></div>)}</div>
    </CatalogCard>
  </div>;
}

function CatalogCard({ title, subtitle, count, icon, children }: { title: string; subtitle: string; count: number; icon: string; children: React.ReactNode }) {
  return <div className="panel catalog-card"><div className="panel-heading"><div className="catalog-title"><span className="catalog-icon">{icon}</span><div><h3>{title}</h3><p>{subtitle}</p></div></div><span className="catalog-count">{count}</span></div>{children}</div>;
}

function CatalogItems({ items, kind, rename, toggle, deleteItem }: {
  items: Array<{ id: string; name: string; displayName?: string; active: boolean }>; kind: string;
  rename: (kind: string, id: string, name: string) => Promise<void>;
  toggle: (kind: string, item: { id: string; active: boolean }) => Promise<void>;
  deleteItem: (kind: string, item: { id: string; name: string }) => Promise<void>;
}) {
  return <div className="catalog-item-list">{items.map((item) => <div className={`catalog-item ${item.active ? "" : "is-inactive"}`} key={item.id}><span className="catalog-status-dot" /><span className="catalog-item-name">{item.displayName ?? item.name}</span><button className="mini-icon-button" title="Renommer" onClick={() => void rename(kind, item.id, item.name)}>✎</button><button className="mini-icon-button" title={item.active ? "Désactiver" : "Réactiver"} onClick={() => void toggle(kind, item)}>{item.active ? "−" : "+"}</button><button className="mini-icon-button delete-icon" title="Supprimer si aucun historique" onClick={() => void deleteItem(kind, { id: item.id, name: item.name })}>×</button></div>)}{items.length === 0 && <div className="small-empty">Aucun élément pour le moment.</div>}</div>;
}

function SalesDetail({ lines, currency }: { lines: Report["salesDetail"]; currency: string }) {
  if (!lines.length) return <div className="small-empty">Aucune vente sur cette période.</div>;
  return <div className="detail-list">{lines.map((line, index) => <div className="detail-row" key={`${line.brand}-${line.model}-${line.category}-${index}`}><span className="detail-dot" /><div><strong>{line.brand} {line.model}</strong><small>{line.category} · {line.quantity} vendu(s)</small></div><b>{money(line.amount, currency)}</b></div>)}</div>;
}
