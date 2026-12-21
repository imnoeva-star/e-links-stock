"use client";

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SHOP_DAILY_REPORT_TIME } from "@/lib/time";
import { deviceModelNameKey, formatDeviceName, normalizeDeviceModelName } from "@/lib/device-model";

type Session = { userId: string; shopId: string; fullName: string; email: string; role: "admin" | "vendor" };
type Category = { id: string; name: string; active: boolean };
type Brand = { id: string; name: string; active: boolean };
type DeviceModel = { id: string; brandId: string; brandName: string; name: string; active: boolean };
type StockItem = {
  id: string; categoryId: string; modelId: string; quantity: number; unitPrice: string | null; currency: string;
  lowStockThreshold: number; active: boolean; categoryName: string; brandName: string; modelName: string;
};
type Sale = { id: string; createdAt: string; totalAmount: string; currency: string; sellerName: string; lines: SaleLine[] };
type SaleLine = { category: string; brand: string; model: string; quantity: number; unitPrice: string | null; lineTotal: string | null; currency: string };
type SalesAlert = {
  id: string; saleId: string; sellerName: string; categoryName: string; brandName: string; modelName: string;
  quantity: number; amount: string | null; currency: string; stockRemaining: number | null; readAt: string | null; createdAt: string;
};
type WebPushConfig = { configured: boolean; publicKey: string | null; vapidSubjectConfigured: boolean };
type Member = { id: string; fullName: string; email: string; role: "admin" | "vendor"; active: boolean };
type ShopOption = { shopId: string; name: string };
type Settings = {
  name: string; currency: string; timezone: string; pricesEnabled: boolean;
  telegramChatId: string | null;
  telegramSalesAlertsEnabled: boolean; appPushAlertsEnabled: boolean;
  telegramDelivery?: { status: string; lastError: string | null; kind?: string; sentAt?: string | null; createdAt?: string | null } | null;
  telegramConfiguration?: { botConfigured: boolean; destinationConfigured: boolean } | null;
};
type TelegramBotLink = { botUsername: string; link: string };
type ActionNotice = { text: string; error?: boolean };
type SaleFeedback = { status: "saving" | "success" | "error"; text: string };
type Report = {
  reportDate: string; generatedAt: string; currency: string; salesCount: number; salesTotal: string;
  currencyTotals?: Array<{ currency: string; salesCount: number; salesTotal: string }>;
  salesDetail: Array<{ category: string; brand: string; model: string; quantity: number; amount: string; currency?: string }>;
  stockActivities: Array<{ type: "opening" | "restock" | "adjustment"; category: string | null; brand: string | null; model: string | null; quantityDelta: number; eventCount: number }>;
  stock: Array<{ id: string; category: string; brand: string; model: string; quantity: number; threshold: number; startOfDay: number; addedToday: number }>;
  urgentItems: Array<{ category: string; brand: string; model: string; quantity: number; threshold: number }>;
};
type ReportDelivery = { status: string; lastError: string | null; createdAt: string | null; sentAt: string | null };
type CatalogData = { categories: Category[]; brands: Brand[]; models: DeviceModel[]; stock: StockItem[] };
type AnalyticsPeriod = "day" | "week" | "month" | "year";
type AnalyticsData = {
  period: AnalyticsPeriod;
  anchorDate: string;
  rangeStart: string;
  rangeEnd: string;
  timezone: string;
  currencyTotals: Array<{ currency: string; salesCount: number; salesTotal: string; unitsSold: number }>;
  series: Array<{ bucket: string; currency: string; salesCount: number; salesTotal: string }>;
  topItems: Array<{ category: string; brand: string; model: string; currency: string; salesCount: number; unitsSold: number; salesTotal: string }>;
};
type Page = "overview" | "sales" | "history" | "stock" | "catalog" | "reports" | "sales-alerts" | "analytics" | "settings";

function isPage(value: unknown): value is Page {
  return value === "overview" || value === "sales" || value === "history" || value === "stock" ||
    value === "catalog" || value === "reports" || value === "sales-alerts" || value === "analytics" || value === "settings";
}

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

function formatCurrencyTotals(sales: Sale[], pricesEnabled: boolean, emptyCurrency = "CDF") {
  if (!pricesEnabled) return "Masqué";
  const totals = new Map<string, number>();
  for (const sale of sales) {
    totals.set(sale.currency, (totals.get(sale.currency) ?? 0) + Number(sale.totalAmount || 0));
  }
  if (!totals.size) return money(0, emptyCurrency);
  return <span className="currency-total-list">{Array.from(totals.entries())
    .map(([currency, total]) => <span key={currency}>{money(total, currency)}</span>)}</span>;
}

function formatReportTotals(report: Report | null, defaultCurrency: string) {
  if (!report) return money(0, defaultCurrency);
  if (report.currencyTotals?.length) {
    return report.currencyTotals
      .map((total) => money(total.salesTotal, total.currency))
      .join(" · ");
  }
  return money(report.salesTotal, report.currency || defaultCurrency);
}

function initials(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("");
}

function saleItemMatchKey(item: Pick<StockItem, "brandName" | "modelName" | "categoryName">) {
  return [item.brandName, item.modelName, item.categoryName]
    .map((value) => value.trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .toLocaleLowerCase("fr").replace(/\s+/g, " "))
    .join("::");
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

export default function StockApp({ initialPage = "overview" }: { initialPage?: Page }) {
  const introRef = useRef<ELinksIntroElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const historyKeyRef = useRef<string | null>(null);
  const [introDone, setIntroDone] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [authMode, setAuthMode] = useState<"login" | "signup" | "verify">("login");
  const [verificationEmail, setVerificationEmail] = useState("");
  const [loginShops, setLoginShops] = useState<ShopOption[]>([]);
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);
  const [page, setPage] = useState<Page>(initialPage);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [catalog, setCatalog] = useState<CatalogData>({ categories: [], brands: [], models: [], stock: [] });
  const [sales, setSales] = useState<Sale[]>([]);
  const [editingStockItem, setEditingStockItem] = useState<StockItem | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [telegramBotLink, setTelegramBotLink] = useState<TelegramBotLink | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [reportDelivery, setReportDelivery] = useState<ReportDelivery | null>(null);
  const [reportTestResponse, setReportTestResponse] = useState<string | null>(null);
  const [reportTestFailed, setReportTestFailed] = useState(false);
  const [salesAlertUnreadCount, setSalesAlertUnreadCount] = useState(0);
  const [salesAlertCountShopId, setSalesAlertCountShopId] = useState<string | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [filter, setFilter] = useState("");
  const [saleSearch, setSaleSearch] = useState("");
  const [saleStep, setSaleStep] = useState<"brand" | "model" | "accessory">("brand");
  const [saleBrandId, setSaleBrandId] = useState("");
  const [saleModelId, setSaleModelId] = useState("");
  const [saleItemId, setSaleItemId] = useState("");
  const [saleQuantity, setSaleQuantity] = useState("1");
  const [saleFeedback, setSaleFeedback] = useState<SaleFeedback | null>(null);
  const [clockNow, setClockNow] = useState(() => new Date());
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  const [working, setWorking] = useState(false);
  const [resendingSignupCode, setResendingSignupCode] = useState(false);
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [resetPassword, setResetPassword] = useState("");
  const reportRefreshErrorRef = useRef(false);
  const salesRefreshErrorRef = useRef(false);

  const showError = useCallback((error: unknown) => {
    setNotice({ text: error instanceof Error ? error.message : "Une erreur est survenue.", error: true });
  }, []);

  const navigateTo = useCallback((nextPage: Page) => {
    if (nextPage !== page && historyKeyRef.current) {
      const currentIndex = Number(window.history.state?.eLinksHistoryIndex) || 0;
      window.history.pushState({
        ...(window.history.state ?? {}),
        eLinksPage: nextPage,
        eLinksHistoryKey: historyKeyRef.current,
        eLinksHistoryIndex: currentIndex + 1,
      }, "", nextPage === "sales-alerts" ? "/reports/sales-alerts" : "/");
    }
    setPage(nextPage);
    setMobileMenuOpen(false);
  }, [page]);

  function goBack() {
    const historyState = window.history.state;
    if (
      historyKeyRef.current &&
      historyState?.eLinksHistoryKey === historyKeyRef.current &&
      Number(historyState.eLinksHistoryIndex) > 0
    ) {
      window.history.back();
    } else {
      navigateTo("overview");
    }
  }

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
          api<{ report: Report | null; telegramDelivery: ReportDelivery | null }>("/api/reports/daily"),
          api<{ members: Member[] }>("/api/members"),
        ]);
        setReport(reportData.report);
        setReportDelivery(reportData.telegramDelivery);
        setMembers(memberData.members);
      } else {
        setReport(null);
        setReportDelivery(null);
      }
    } catch (error) {
      showError(error);
    }
  }, [session, showError]);

  useEffect(() => {
    let active = true;
    let welcomeName = "";
    let fallbackTimer: number | null = null;
    const completeIntro = () => {
      if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
      setIntroDone(true);
    };
    const intro = introRef.current;
    intro?.addEventListener("complete", completeIntro);

    api<{ session: Session | null; setupRequired: boolean }>("/api/session")
      .then((result) => {
        if (!active) return;
        welcomeName = result.session?.fullName.trim().split(/\s+/)[0] ?? "";
        setSession(result.session);
        if (result.setupRequired) setAuthMode("signup");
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
          if (!active) return;
          if (introRef.current?.playWelcome) {
            fallbackTimer = window.setTimeout(completeIntro, 8000);
            void introRef.current.playWelcome(welcomeName);
          } else {
            completeIntro();
          }
        }, 0);
      });

    return () => {
      active = false;
      if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
      intro?.removeEventListener("complete", completeIntro);
    };
  }, [showError]);

  useEffect(() => {
    if (session) void loadWorkspace();
  }, [session, loadWorkspace]);

  useEffect(() => {
    setSaleSearch("");
    setSaleStep("brand");
    setSaleBrandId("");
    setSaleModelId("");
    setSaleItemId("");
    setSaleQuantity("1");
    setSaleFeedback(null);
  }, [session?.shopId]);

  useEffect(() => {
    if (page !== "reports" || !session || session.role !== "admin") return;
    let active = true;
    let requestPending = false;
    const refresh = async () => {
      if (document.visibilityState !== "visible" || requestPending) return;
      requestPending = true;
      try {
        const result = await api<{ report: Report; telegramDelivery: ReportDelivery | null }>("/api/reports/daily");
        if (active) {
          setReport(result.report);
          setReportDelivery(result.telegramDelivery);
          reportRefreshErrorRef.current = false;
        }
      } catch (error) {
        if (active && !reportRefreshErrorRef.current) {
          reportRefreshErrorRef.current = true;
          showError(error);
        }
      } finally {
        requestPending = false;
      }
    };
    const interval = window.setInterval(() => void refresh(), 15000);
    document.addEventListener("visibilitychange", refresh);
    void refresh();
    return () => {
      active = false;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [page, session, showError]);

  useEffect(() => {
    if (!session || session.role !== "admin") return;
    let active = true;
    const refresh = async () => {
      try {
        const result = await api<{ unreadCount: number }>("/api/sales/alerts?summary=1");
        if (active) {
          setSalesAlertUnreadCount(result.unreadCount);
          setSalesAlertCountShopId(session.shopId);
        }
      } catch (error) {
        if (active) showError(error);
      }
    };
    const handleServiceWorkerMessage = (event: MessageEvent) => {
      const data: unknown = event.data;
      if (
        typeof data === "object" &&
        data !== null &&
        "type" in data &&
        data.type === "sales-alerts-updated"
      ) {
        void refresh();
      }
    };
    navigator.serviceWorker?.addEventListener("message", handleServiceWorkerMessage);
    void refresh();
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 30000);
    return () => {
      active = false;
      window.clearInterval(interval);
      navigator.serviceWorker?.removeEventListener("message", handleServiceWorkerMessage);
    };
  }, [page, session, showError]);

  useEffect(() => {
    if (typeof navigator.setAppBadge !== "function" || typeof navigator.clearAppBadge !== "function") return;
    if (booting) return;
    if (session?.role === "admin" && salesAlertCountShopId !== session.shopId) return;
    const update = session?.role === "admin" && salesAlertUnreadCount > 0
      ? navigator.setAppBadge(salesAlertUnreadCount)
      : navigator.clearAppBadge();
    void update.catch((error: unknown) => {
      console.warn("[app-badge] could not update app badge", error);
    });
  }, [booting, salesAlertCountShopId, salesAlertUnreadCount, session]);

  useEffect(() => {
    if (page !== "history" || !session) return;
    let active = true;
    let requestPending = false;
    const refresh = async () => {
      if (document.visibilityState !== "visible" || requestPending) return;
      requestPending = true;
      setClockNow(new Date());
      try {
        const result = await api<{ sales: Sale[] }>("/api/sales");
        if (active) {
          setSales(result.sales);
          salesRefreshErrorRef.current = false;
        }
      } catch (error) {
        if (active && !salesRefreshErrorRef.current) {
          salesRefreshErrorRef.current = true;
          showError(error);
        }
      } finally {
        requestPending = false;
      }
    };
    const interval = window.setInterval(() => void refresh(), 30000);
    document.addEventListener("visibilitychange", refresh);
    void refresh();
    return () => {
      active = false;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [page, session, showError]);

  useEffect(() => {
    if (!session) {
      historyKeyRef.current = null;
      return;
    }
    const historyKey = crypto.randomUUID();
    historyKeyRef.current = historyKey;
    window.history.replaceState({
      ...(window.history.state ?? {}),
      eLinksPage: page,
      eLinksHistoryKey: historyKey,
      eLinksHistoryIndex: 0,
    }, "", window.location.href);
    const restorePage = (event: PopStateEvent) => {
      const state = event.state as { eLinksPage?: unknown; eLinksHistoryKey?: unknown } | null;
      if (state?.eLinksHistoryKey !== historyKey || !isPage(state.eLinksPage)) return;
      setPage(state.eLinksPage);
      setMobileMenuOpen(false);
    };
    window.addEventListener("popstate", restorePage);
    return () => window.removeEventListener("popstate", restorePage);
  }, [session]);

  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(null), notice.error ? 1200 : 3200);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobileMenuOpen(false);
    };
    drawerRef.current?.querySelector<HTMLButtonElement>(".drawer-close")?.focus();
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("keydown", closeOnEscape);
      menuTriggerRef.current?.focus();
    };
  }, [mobileMenuOpen]);

  const activeStock = useMemo(() => catalog.stock.filter((item) => item.active), [catalog.stock]);
  const filteredStock = useMemo(() => {
    const query = filter.trim().toLocaleLowerCase("fr");
    if (!query) return activeStock;
    return activeStock.filter((item) =>
      `${item.brandName} ${item.modelName} ${item.categoryName}`.toLocaleLowerCase("fr").includes(query));
  }, [activeStock, filter]);
  const saleBrands = useMemo(() => [...catalog.brands]
    .filter((brand) => brand.active)
    .sort((a, b) => a.name.localeCompare(b.name, "fr")), [catalog.brands]);
  const selectedSaleBrand = saleBrands.find((brand) => brand.id === saleBrandId);
  const saleModels = useMemo(() => catalog.models
    .filter((model) => model.active && model.brandId === saleBrandId)
    .sort((a, b) => a.name.localeCompare(b.name, "fr")), [catalog.models, saleBrandId]);
  const selectedSaleModel = saleModels.find((model) => model.id === saleModelId);
  const saleModelStock = useMemo(() => activeStock
    .filter((item) => item.modelId === saleModelId)
    .sort((a, b) => a.categoryName.localeCompare(b.categoryName, "fr") ||
      a.currency.localeCompare(b.currency) ||
      Number(a.unitPrice ?? 0) - Number(b.unitPrice ?? 0)), [activeStock, saleModelId]);
  const saleSearchQuery = saleSearch.trim().toLocaleLowerCase("fr");
  const visibleSaleBrands = saleBrands.filter((brand) => brand.name.toLocaleLowerCase("fr").includes(saleSearchQuery));
  const visibleSaleModels = saleModels.filter((model) => model.name.toLocaleLowerCase("fr").includes(saleSearchQuery));
  const visibleSaleAccessories = saleModelStock.filter((item) =>
    `${item.categoryName} ${item.currency}`.toLocaleLowerCase("fr").includes(saleSearchQuery));
  const similarSaleItemIds = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of activeStock) {
      if (item.quantity <= 0 || item.unitPrice === null) continue;
      const key = saleItemMatchKey(item);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return new Set(activeStock
      .filter((item) => item.quantity > 0 && item.unitPrice !== null &&
        (counts.get(saleItemMatchKey(item)) ?? 0) > 1)
      .map((item) => item.id));
  }, [activeStock]);
  const lowStock = activeStock.filter((item) => item.quantity <= item.lowStockThreshold);
  const unitsAvailable = activeStock.reduce((sum, item) => sum + item.quantity, 0);
  const selectedSaleItem = activeStock.find((item) => item.id === saleItemId);
  const saleQuantityValue = Number(saleQuantity);
  const saleQuantityValid = Number.isInteger(saleQuantityValue) &&
    saleQuantityValue > 0 &&
    Boolean(selectedSaleItem) &&
    selectedSaleItem?.unitPrice !== null &&
    saleQuantityValue <= (selectedSaleItem?.quantity ?? 0);
  const reportSalesDetail = Array.isArray(report?.salesDetail) ? report.salesDetail : [];
  const reportStock = Array.isArray(report?.stock) ? report.stock : [];
  const reportUrgentItems = Array.isArray(report?.urgentItems) ? report.urgentItems : [];
  const shopTimezone = settings?.timezone ?? "UTC";
  const todayKey = dateKeyInZone(clockNow, shopTimezone);
  const todaySales = sales.filter((sale) => dateKeyInZone(new Date(sale.createdAt), shopTimezone) === todayKey);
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
  ): Promise<boolean> {
    setWorking(true);
    setNotice(null);
    try {
      const result = await action();
      if (reload) await loadWorkspace();
      const notice = typeof successMessage === "function"
        ? successMessage(result)
        : { text: successMessage };
      setNotice({ text: notice.text, error: notice.error ?? false });
      return true;
    } catch (error) {
      showError(error);
      return false;
    } finally {
      setWorking(false);
    }
  }

  async function testShopReport() {
    setWorking(true);
    setNotice(null);
    setReportTestResponse(null);
    setReportTestFailed(false);
    try {
      const response = await fetch("/api/reports/daily/test", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
        cache: "no-store",
      });
      const data: unknown = await response.json().catch(() => null);
      const telegram = typeof data === "object" && data !== null && "telegram" in data
        ? data.telegram
        : data;
      const telegramOk = typeof telegram === "object" && telegram !== null &&
        "ok" in telegram && telegram.ok === true;
      setReportTestResponse(JSON.stringify(telegram, null, 2));
      setReportTestFailed(!response.ok || !telegramOk);
      setNotice(response.ok && telegramOk
        ? { text: "Rapport boutique test envoyé sur Telegram.", error: false }
        : {
          text: typeof telegram === "object" && telegram !== null && "description" in telegram &&
            typeof telegram.description === "string"
            ? telegram.description
            : `Échec du test du rapport boutique (HTTP ${response.status}).`,
          error: true,
        });
    } catch (error) {
      const description = error instanceof Error ? error.message : "Connexion au serveur impossible.";
      setReportTestFailed(true);
      setReportTestResponse(JSON.stringify({ ok: false, description }, null, 2));
      setNotice({ text: description, error: true });
    } finally {
      setWorking(false);
    }
  }

  async function submitAuthentication(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setWorking(true);
    setNotice(null);
    try {
      if (authMode === "signup") {
        const response = await api<{
          verificationRequired: boolean;
          deliveryMode: "direct" | "resend_test";
        }>("/api/signup", "POST", {
          shopName: form.get("shopName"),
          fullName: form.get("fullName"),
          email: form.get("email"),
          password: form.get("password"),
          currency: form.get("currency"),
          timezone: form.get("timezone"),
        });
        if (response.verificationRequired) {
          setVerificationEmail(String(form.get("email") ?? ""));
          setAuthMode("verify");
          setNotice({
            text: response.deliveryMode === "resend_test"
              ? "Mode test Resend : Resend a accepté l’envoi vers la boîte administrateur configurée. Le code concerne l’adresse saisie; demandez-le à l’administrateur."
              : "Demande acceptée par Resend. Vérifiez la boîte de réception, les spams et les indésirables. Vous pourrez renvoyer le code après une minute.",
            error: false,
          });
        }

        return;
      }
      if (authMode === "verify") {
        await api("/api/signup/verify", "POST", {
          email: verificationEmail,
          code: form.get("code"),
        });
        const result = await api<{ session: Session | null; setupRequired: boolean }>("/api/session");
        setSession(result.session);
        setNotice({ text: "Boutique confirmée. Bienvenue dans E-Links !", error: false });
        return;
      }

      const body = { email: form.get("email"), password: form.get("password") };
      const loginResult = await api<{ chooseShop?: boolean; shops?: ShopOption[] }>("/api/login", "POST", {
        ...body,
        shopId: form.get("shopId") || undefined,
      });
      if (loginResult.chooseShop && loginResult.shops) {
        setLoginShops(loginResult.shops);
        setNotice({ text: "Choisissez la boutique à ouvrir.", error: false });
        return;
      }
      setLoginShops([]);
      const result = await api<{ session: Session | null; setupRequired: boolean }>("/api/session");
      setSession(result.session);
      setNotice({ text: "Bienvenue dans E-Links Gestion de stock.", error: false });
    } catch (error) {
      showError(error);
    } finally {
      setWorking(false);
    }
  }

  async function resendSignupCode() {
    setResendingSignupCode(true);
    setNotice(null);
    try {
      const response = await api<{ deliveryMode: "direct" | "resend_test" }>("/api/signup/resend", "POST", { email: verificationEmail });
      setNotice({
        text: response.deliveryMode === "resend_test"
          ? "Mode test Resend : Resend a accepté le renvoi vers la boîte administrateur configurée. Demandez le code à l’administrateur."
          : "Demande de renvoi acceptée. Vérifiez la boîte de réception, les spams et les indésirables.",
        error: false,
      });
    } catch (error) {
      showError(error);
    } finally {
      setResendingSignupCode(false);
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
      window.history.replaceState({
        ...(window.history.state ?? {}),
        eLinksPage: "overview",
        eLinksHistoryIndex: 0,
      }, "", window.location.href);
      setNotice({ text: "Session fermée.", error: false });
    } catch (error) {
      showError(error);
    } finally {
      setWorking(false);
    }
  }

  async function sellItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedSaleItem || !saleQuantityValid) {
      setNotice({ text: "Choisissez un article et une quantité disponible.", error: true });
      return;
    }
    const soldItem = selectedSaleItem;
    const soldQuantity = saleQuantityValue;
    const total = Math.round(Number(soldItem.unitPrice) * 100) * soldQuantity / 100;
    setWorking(true);
    setNotice(null);
    setSaleFeedback({ status: "saving", text: "Enregistrement de la vente…" });
    try {
      const result = await api<{ saleId: string; stockRemaining?: number; duplicate?: boolean }>("/api/sales", "POST", {
        idempotencyKey: crypto.randomUUID(),
        stockItemId: soldItem.id,
        quantity: soldQuantity,
      });
      const stockRemaining = result.stockRemaining;
      setSaleFeedback({
        status: "success",
        text: `${result.duplicate ? "Vente déjà enregistrée" : "Vente enregistrée"} : ${soldQuantity} × ${formatDeviceName(soldItem.brandName, soldItem.modelName)} · ${soldItem.categoryName} · ${money(total, soldItem.currency)} · ${typeof stockRemaining === "number" ? `stock restant : ${stockRemaining}.` : "stock à actualiser."}`,
      });
      if (typeof stockRemaining === "number") {
        setCatalog((current) => ({
          ...current,
          stock: current.stock.map((item) => item.id === soldItem.id
            ? { ...item, quantity: stockRemaining }
            : item),
        }));
      }
      setSaleItemId("");
      setSaleQuantity("1");
      setSaleSearch("");
      setSaleStep("brand");
      setSaleBrandId("");
      setSaleModelId("");
      void loadWorkspace();
    } catch (error) {
      setSaleFeedback({
        status: "error",
        text: error instanceof Error ? error.message : "La vente n’a pas pu être enregistrée.",
      });
    } finally {
      setWorking(false);
    }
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
    const message = kind === "stock"
      ? `Supprimer la fiche de stock « ${item.name} » ? Les ventes déjà enregistrées et les mouvements de stock seront conservés dans l’historique, sans lien avec cette fiche.`
      : `Supprimer définitivement « ${item.name} » ? Cette suppression est possible uniquement si aucun historique ne le référence.`;
    if (!window.confirm(message)) return;
    await runAction(
      () => api("/api/catalog", "DELETE", { kind, id: item.id, hard: true }),
      kind === "stock" ? "Fiche de stock supprimée. Les ventes et mouvements historiques sont conservés." : "Élément supprimé.",
    );
  }

  async function updateStockItem(item: StockItem, changes: {
    categoryId: string;
    modelId: string;
    quantity: number;
    unitPrice: number;
    currency: string;
    lowStockThreshold: number;
  }) {
    const saved = await runAction(
      () => api("/api/catalog", "PATCH", { kind: "stock", id: item.id, ...changes }),
      "Fiche de stock mise à jour. La correction de quantité est enregistrée dans les mouvements.",
    );
    if (saved) setEditingStockItem(null);
    return saved;
  }

  if (!introDone || booting) {
    return (
      <main className="boot-screen">
        <div className="boot-screen-fallback" aria-hidden="true">E-Links</div>
        <e-links-intro ref={introRef} aria-label="Bienvenue dans E-Links" suppressHydrationWarning />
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
          <button className="button button-secondary button-wide" onClick={() => window.location.reload()}>Réessayer</button>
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
          {authMode !== "login" && <div className="auth-proof"><span className="proof-dot" /> Vos données restent isolées par boutique</div>}
        </section>
        <section className="auth-card">
          {authMode !== "login" && <p className="eyebrow">CRÉATION DE BOUTIQUE</p>}
          <h2>{authMode === "signup" ? "Créez votre boutique" : authMode === "verify" ? "Confirmez votre e-mail" : "Bienvenue"}</h2>
          <p className="muted">{authMode === "signup" ? "Créez votre espace propriétaire. L’accès d’essai dure 7 jours." : authMode === "verify" ? `Saisissez le code à six chiffres envoyé à ${verificationEmail}.` : "Connectez-vous pour gérer votre stock."}</p>
          <div className="auth-mode-switch" role="group" aria-label="Type de connexion">
            {authMode !== "verify" && <>
              <button type="button" className={authMode === "login" ? "is-selected" : ""} onClick={() => setAuthMode("login")}>Connexion</button>
              <button type="button" className={authMode === "signup" ? "is-selected" : ""} onClick={() => setAuthMode("signup")}>Créer ma boutique</button>
            </>}
          </div>
          <form onSubmit={submitAuthentication} className="form-stack">
            {authMode === "signup" && <>
              <label>Nom de la boutique<input name="shopName" required maxLength={120} placeholder="Ma boutique" /></label>
              <label>Votre nom<input name="fullName" required maxLength={120} placeholder="Nom complet" /></label>
            </>}
            {(authMode === "login" || authMode === "signup") && <label>Adresse e-mail<input name="email" type="email" required autoComplete="email" placeholder="vous@exemple.com" /></label>}
            {(authMode === "login" || authMode === "signup") && <div className="password-control">
              <label htmlFor="account-password">Mot de passe</label>
              <div className="password-input-wrap">
                <input id="account-password" name="password" type={passwordVisible ? "text" : "password"} required minLength={authMode === "signup" ? 10 : 1} autoComplete={authMode === "signup" ? "new-password" : "current-password"} placeholder={authMode === "signup" ? "10 caractères minimum" : "Votre mot de passe"} />
                <button
                  type="button"
                  className="password-toggle"
                  aria-label={passwordVisible ? "Masquer le mot de passe" : "Afficher le mot de passe"}
                  aria-pressed={passwordVisible}
                  onClick={() => setPasswordVisible((visible) => !visible)}
                >{passwordVisible ? "Masquer" : "Afficher"}</button>
              </div>
            </div>}
            {authMode === "login" && loginShops.length > 1 && <label>Boutique<select name="shopId" required defaultValue=""><option value="" disabled>Choisir une boutique</option>{loginShops.map((shop) => <option key={shop.shopId} value={shop.shopId}>{shop.name}</option>)}</select></label>}
            {authMode === "signup" && <>
              <div className="form-row">
                <label>Devise<select name="currency" defaultValue="CDF" required>{CURRENCIES.map((currency) => <option key={currency.value} value={currency.value}>{currency.label}</option>)}</select></label>
                <label>Fuseau horaire<input name="timezone" defaultValue="Africa/Kinshasa" required /></label>
              </div>
            </>}
            {authMode === "verify" && <label>Code reçu par e-mail<input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" minLength={6} maxLength={6} required placeholder="000000" /></label>}
            <button className="button button-primary button-wide" disabled={working}>{working ? "Veuillez patienter…" : authMode === "signup" ? "Continuer par e-mail" : authMode === "verify" ? "Confirmer et créer ma boutique" : "Se connecter"}</button>
          </form>
          {authMode === "verify" && <div className="auth-verification-actions">
            <button type="button" className="text-button" disabled={resendingSignupCode || working} onClick={() => void resendSignupCode()}>
              {resendingSignupCode ? "Renvoi…" : "Renvoyer le code"}
            </button>
            <button type="button" className="text-button auth-back-button" onClick={() => setAuthMode("signup")}>Modifier l’inscription</button>
          </div>}
          {notice && <p className={notice.error ? "notice notice-error" : "notice"}>{notice.text}</p>}
          {authMode !== "login" && <p className="auth-footnote">Données isolées par boutique · Confirmation par e-mail · Essai gratuit 7 jours</p>}
        </section>
      </main>
    );
  }

  const nav: Array<{ id: Page; label: string; icon: string; admin?: boolean }> = [
    { id: "overview", label: "Vue d'ensemble", icon: "◫" },
    { id: "sales", label: "Ventes", icon: "◉" },
    { id: "history", label: "Historique", icon: "◷" },
    { id: "stock", label: "Stock", icon: "▦" },
    { id: "catalog", label: "Catalogue", icon: "◇", admin: true },
    { id: "reports", label: "Rapports", icon: "▤", admin: true },
    { id: "sales-alerts", label: "Alertes de vente", icon: "♧", admin: true },
    { id: "analytics", label: "Bilan", icon: "▥", admin: true },
    { id: "settings", label: "Paramètres", icon: "⚙", admin: true },
  ];
  const currentLabel = nav.find((item) => item.id === page)?.label ?? "Vue d'ensemble";

  return (
    <div className="app-shell">
      <button
        type="button"
        className={`drawer-backdrop ${mobileMenuOpen ? "is-visible" : ""}`}
        aria-label="Fermer le menu"
        tabIndex={mobileMenuOpen ? 0 : -1}
        onClick={() => setMobileMenuOpen(false)}
      />
      <aside
        ref={drawerRef}
        id="mobile-navigation"
        className={`sidebar ${mobileMenuOpen ? "is-open" : ""}`}
        onKeyDown={(event) => {
          if (event.key !== "Tab") return;
          const focusable = drawerRef.current?.querySelectorAll<HTMLElement>("button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex='-1'])");
          if (!focusable?.length) return;
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }}
      >
        <div className="sidebar-brand">
          <div className="brand-mark brand-mark-small">E</div>
          <div><strong>E-Links</strong><span>GESTION DE STOCK</span></div>
          <button type="button" className="drawer-close" aria-label="Fermer le menu" onClick={() => setMobileMenuOpen(false)}>×</button>
        </div>
        <div className="shop-chip"><span className="shop-avatar">{initials(settings?.name ?? "E")}</span><span className="shop-name">{settings?.name ?? "Ma boutique"}<small>Boutique active</small></span></div>
        <p className="nav-caption">ESPACE DE TRAVAIL</p>
        <nav className="main-nav" aria-label="Navigation principale">
          {nav.filter((item) => !item.admin || session.role === "admin").map((item) => (
            <button key={item.id} className={`nav-link ${page === item.id ? "is-active" : ""}`} aria-current={page === item.id ? "page" : undefined} onClick={() => navigateTo(item.id)}>
              <span className="nav-icon">{item.icon}</span>{item.label}
              {item.id === "stock" && lowStock.length > 0 && <span className="nav-count">{lowStock.length}</span>}
              {(item.id === "reports" || item.id === "sales-alerts") && salesAlertUnreadCount > 0 && <span className="nav-count nav-count-alerts" aria-label={`${salesAlertUnreadCount} alertes non lues`}>{salesAlertUnreadCount > 99 ? "99+" : salesAlertUnreadCount}</span>}
            </button>
          ))}
        </nav>
        <div className="sidebar-spacer" />
        <div className="sidebar-tip"><span className="tip-icon">✦</span><strong>Un conseil</strong><p>Gardez vos seuils d’alerte à jour pour anticiper les ruptures.</p><button onClick={() => navigateTo("stock")}>Voir les stocks</button></div>
        <button className="profile-button" onClick={logout}>
          <span className="profile-avatar">{initials(session.fullName)}</span>
          <span className="profile-details">{session.fullName}<small>{session.role === "admin" ? "Administrateur" : "Vendeur"}</small></span>
          <span className="profile-exit">Déconnexion</span>
        </button>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <button
            type="button"
            className="mobile-menu-button"
            aria-label="Ouvrir le menu"
            aria-expanded={mobileMenuOpen}
            aria-controls="mobile-navigation"
            ref={menuTriggerRef}
            onClick={() => setMobileMenuOpen(true)}
          ><span aria-hidden="true">☰</span></button>
          {page !== "overview" && <button type="button" className="mobile-back-button" onClick={goBack}>Retour</button>}
          <strong className="mobile-page-title">{currentLabel}</strong>
          <div className="breadcrumb"><span>Workspace</span><b>/</b><strong>{currentLabel}</strong></div>
          <div className="topbar-actions"><span className="live-indicator"><i /> Données à jour</span><span className="topbar-divider" /><span className="today-label">{new Intl.DateTimeFormat("fr-FR", { dateStyle: "long" }).format(new Date())}</span></div>
        </header>

        <div className="content-wrap">
          {notice && <div role="status" className={`toast ${notice.error ? "toast-error" : ""}`}><span>{notice.error ? "!" : "✓"}</span>{notice.text}<button onClick={() => setNotice(null)} aria-label="Fermer">×</button></div>}

          {page === "overview" && <Overview
            todaySales={todaySales.length}
            todayTotal={formatCurrencyTotals(todaySales, settings?.pricesEnabled ?? true, settings?.currency ?? "CDF")}
            activeCount={activeStock.length}
            unitsAvailable={unitsAvailable}
            lowStock={lowStock}
            sales={sales}
            currency={settings?.currency ?? "CDF"}
            pricesEnabled={settings?.pricesEnabled ?? true}
            timezone={settings?.timezone ?? "UTC"}
            onNavigate={navigateTo}
          />}
          {page === "sales" && <section className="page-section">
            <PageHeading eyebrow="POINT DE VENTE" title="Nouvelle vente" subtitle="Repérez le type d’article, la marque et le modèle avant de confirmer la quantité." />
            <div className="sale-layout">
              <div className="panel sale-panel sale-form-panel">
                <div className="panel-heading"><div><h3>Enregistrer une vente</h3><p>Le stock est vérifié et décrémenté immédiatement.</p></div><span className="panel-symbol">▣</span></div>
                <form className="form-stack" onSubmit={sellItem}>
                  {saleFeedback && <p className={`sale-feedback sale-feedback-${saleFeedback.status}`} role="status" aria-live="polite">
                    <strong>{saleFeedback.status === "saving" ? "Enregistrement…" : saleFeedback.status === "success" ? "Vente confirmée" : "Vente non enregistrée"}</strong>
                    <span>{saleFeedback.text}</span>
                  </p>}
                  <div className="sale-stepper" aria-label="Étapes de sélection">
                    {(["brand", "model", "accessory"] as const).map((step, index) => {
                      const completed = index === 0 ? Boolean(selectedSaleBrand) : index === 1 ? Boolean(selectedSaleModel) : Boolean(selectedSaleItem);
                      const current = saleStep === step;
                      return <span className={`sale-step${current ? " is-current" : ""}${completed ? " is-complete" : ""}`} key={step}>
                        <i>{completed && !current ? "✓" : index + 1}</i>{step === "brand" ? "Marque" : step === "model" ? "Modèle" : "Accessoire"}
                      </span>;
                    })}
                  </div>
                  {selectedSaleBrand && <p className="sale-selection-context">
                    {saleStep === "model" ? `Marque sélectionnée · ${selectedSaleBrand.name}` :
                      saleStep === "accessory" ? `${selectedSaleBrand.name} · ${selectedSaleModel?.name ?? ""}` : ""}
                  </p>}
                  {saleStep !== "brand" && <button type="button" className="sale-picker-back" onClick={() => {
                    setSaleSearch("");
                    setSaleItemId("");
                    setSaleQuantity("1");
                    setSaleStep(saleStep === "accessory" ? "model" : "brand");
                    if (saleStep === "model") {
                      setSaleBrandId("");
                      setSaleModelId("");
                    }
                  }}>← Retour aux {saleStep === "accessory" ? "modèles" : "marques"}</button>}
                  <label className="sale-search-label">
                    {saleStep === "brand" ? "Rechercher une marque" : saleStep === "model" ? "Rechercher un modèle" : "Rechercher un type d’accessoire"}
                    <input
                      type="search"
                      value={saleSearch}
                      onChange={(event) => setSaleSearch(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") event.preventDefault();
                      }}
                      placeholder={saleStep === "brand" ? "Ex. Samsung, Google…" : saleStep === "model" ? "Ex. Galaxy S10, Pixel…" : "Ex. Écran, câble, connecteur…"}
                    />
                  </label>
                  <div className="sale-picker-list" aria-live="polite">
                    {saleStep === "brand" && (visibleSaleBrands.length ? <div className="sale-choice-grid">
                      {visibleSaleBrands.map((brand) => {
                        const modelIds = new Set(catalog.models.filter((model) => model.active && model.brandId === brand.id).map((model) => model.id));
                        const availableUnits = activeStock.filter((item) => modelIds.has(item.modelId) && item.quantity > 0 && item.unitPrice !== null)
                          .reduce((sum, item) => sum + item.quantity, 0);
                        return <button type="button" className="sale-choice-card sale-brand-card" key={brand.id} onClick={() => {
                          setSaleBrandId(brand.id);
                          setSaleModelId("");
                          setSaleItemId("");
                          setSaleQuantity("1");
                          setSaleSearch("");
                          setSaleFeedback(null);
                          setSaleStep("model");
                        }}>
                          <span className="sale-choice-icon" aria-hidden="true">{brand.name.trim().charAt(0).toLocaleUpperCase("fr")}</span>
                          <span className="sale-choice-copy"><strong>{brand.name}</strong><small>{catalog.models.filter((model) => model.active && model.brandId === brand.id).length} modèle(s)</small></span>
                          <span className={`sale-choice-count${availableUnits ? "" : " is-empty"}`}>{availableUnits ? `${availableUnits} en stock` : "Indisponible"}</span>
                          <span className="sale-choice-arrow" aria-hidden="true">›</span>
                        </button>;
                      })}
                    </div> : <p className="sale-picker-empty">{saleSearch ? "Aucune marque ne correspond à cette recherche." : "Aucune marque active n’est enregistrée dans le catalogue."}</p>)}
                    {saleStep === "model" && (visibleSaleModels.length ? <div className="sale-choice-grid">
                      {visibleSaleModels.map((model) => {
                        const modelItems = activeStock.filter((item) => item.modelId === model.id);
                        const availableItems = modelItems.filter((item) => item.quantity > 0 && item.unitPrice !== null);
                        const availableUnits = availableItems.reduce((sum, item) => sum + item.quantity, 0);
                        return <button type="button" className="sale-choice-card sale-model-card" key={model.id} onClick={() => {
                          setSaleModelId(model.id);
                          setSaleItemId("");
                          setSaleQuantity("1");
                          setSaleSearch("");
                          setSaleFeedback(null);
                          setSaleStep("accessory");
                        }}>
                          <span className="sale-choice-copy"><strong>{model.name}</strong><small>{modelItems.length} type(s) d’accessoire configuré(s)</small></span>
                          <span className={`sale-choice-count${availableUnits ? "" : " is-empty"}`}>{availableUnits ? `${availableUnits} en stock` : "Indisponible"}</span>
                          <span className="sale-choice-arrow" aria-hidden="true">›</span>
                        </button>;
                      })}
                    </div> : <p className="sale-picker-empty">{saleSearch ? "Aucun modèle ne correspond à cette recherche." : "Aucun modèle actif n’est enregistré pour cette marque."}</p>)}
                    {saleStep === "accessory" && (visibleSaleAccessories.length ? <div className="sale-accessory-list">
                      {visibleSaleAccessories.map((item) => {
                        const unavailable = item.quantity <= 0 || item.unitPrice === null;
                        return <button
                          type="button"
                          className={`sale-accessory-option${saleItemId === item.id ? " is-selected" : ""}`}
                          key={item.id}
                          disabled={unavailable}
                          aria-pressed={saleItemId === item.id}
                          onClick={() => {
                            setSaleItemId(item.id);
                            setSaleQuantity("1");
                            setSaleFeedback(null);
                          }}
                        >
                          <span className="sale-accessory-copy">
                            <strong>{item.categoryName}</strong>
                            <small>{selectedSaleBrand?.name} · {selectedSaleModel?.name}</small>
                            {item.unitPrice === null
                              ? <small className="sale-accessory-warning">Prix non défini — vente impossible</small>
                              : <small>Prix unitaire · {money(item.unitPrice, item.currency)}</small>}
                            {similarSaleItemIds.has(item.id) && <small className="sale-item-ambiguity">Plusieurs fiches similaires — vérifiez le prix et la devise</small>}
                          </span>
                          <span className={`sale-item-option-stock${item.quantity === 0 ? " is-empty" : ""}`}><strong>{item.quantity}</strong><span>en stock</span></span>
                          <span className="sale-accessory-check" aria-hidden="true">{saleItemId === item.id ? "✓" : "＋"}</span>
                        </button>;
                      })}
                    </div> : <p className="sale-picker-empty">{saleSearch ? "Aucun type d’accessoire ne correspond à cette recherche." : "Aucune fiche de stock n’est configurée pour ce modèle."}</p>)}
                  </div>
                  {selectedSaleItem && <div className="sale-selected-item">
                    <div className="sale-selected-heading"><span>Article sélectionné</span><strong>{selectedSaleItem.brandName} · {selectedSaleItem.modelName}</strong></div>
                    <div><span>Type / accessoire</span><strong>{selectedSaleItem.categoryName}</strong></div>
                    <div><span>Disponible maintenant</span><strong>{selectedSaleItem.quantity} unité(s)</strong></div>
                    <div><span>Prix unitaire</span><strong>{money(selectedSaleItem.unitPrice, selectedSaleItem.currency)}</strong></div>
                  </div>}
                  <label>Quantité<input name="quantity" type="number" min="1" max={selectedSaleItem?.quantity} step="1" required value={saleQuantity} onChange={(event) => {
                    setSaleQuantity(event.target.value);
                    setSaleFeedback(null);
                  }} aria-invalid={Boolean(selectedSaleItem) && !saleQuantityValid} /></label>
                  {selectedSaleItem && !saleQuantityValid && <p className="field-error" role="status">La quantité doit être comprise entre 1 et {selectedSaleItem.quantity} unité(s).</p>}
                  {selectedSaleItem && <div className="sale-live-total"><span>Total estimé</span><strong>{money(Number(selectedSaleItem.unitPrice) * (Number.isFinite(saleQuantityValue) ? saleQuantityValue : 0), selectedSaleItem.currency)}</strong></div>}
                  {activeStock.some((item) => item.unitPrice === null) && <p className="field-error" role="status">
                    Certains articles actifs sans prix sont exclus des ventes. {session.role === "admin" ? "Attribuez-leur un prix dans le Catalogue." : "Contactez l’Admin pour les corriger."}
                  </p>}
                  <button className="button button-primary" disabled={working || !saleQuantityValid}>{working ? "Enregistrement…" : "Confirmer la vente"}</button>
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
          </section>}

          {page === "history" && <section className="page-section">
            <PageHeading eyebrow="HISTORIQUE" title="Historique des ventes" subtitle="Consultez les ventes de la journée dans une section dédiée. La liste repart sur une nouvelle journée à minuit, selon le fuseau horaire de la boutique." />
            <div className="panel sale-history-panel" aria-labelledby="daily-sales-heading">
              <div className="panel-heading">
                <div>
                  <h3 id="daily-sales-heading">Ventes du jour</h3>
                  <p>{new Intl.DateTimeFormat("fr-FR", { dateStyle: "full", timeZone: shopTimezone }).format(clockNow)} · données actualisées automatiquement</p>
                </div>
                <span className="sale-history-count">{todaySales.length} vente{todaySales.length === 1 ? "" : "s"}</span>
              </div>
              <div className="sale-history-totals">
                <div><span>Transactions aujourd’hui</span><strong>{todaySales.length}</strong></div>
                <div><span>Total par devise</span><strong>{formatCurrencyTotals(todaySales, settings?.pricesEnabled ?? true, settings?.currency ?? "CDF")}</strong></div>
              </div>
              {todaySales.length
                ? <SalesTable sales={todaySales} pricesEnabled={settings?.pricesEnabled ?? true} timezone={shopTimezone} />
                : <div className="daily-sales-empty"><strong>Aucune vente aujourd’hui</strong><span>Les ventes passées restent conservées dans les données de la boutique.</span></div>}
            </div>
          </section>}

          {page === "stock" && <section className="page-section">
            <PageHeading eyebrow="INVENTAIRE" title="État du stock" subtitle="Disponibilité en temps réel, seuils et réapprovisionnements." action={session.role === "admin" ? <button className="button button-primary" onClick={() => navigateTo("catalog")}>＋ Ajouter un article</button> : undefined} />
            <div className="stock-toolbar"><label className="search-field"><span>⌕</span><input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Rechercher un modèle ou un accessoire…" /></label><span className="toolbar-count">{filteredStock.length} article(s)</span></div>
            <StockTable
              stock={filteredStock}
              pricesEnabled={settings?.pricesEnabled ?? true}
              isAdmin={session.role === "admin"}
              onRestock={(item) => void submitRestock(item)}
              onEdit={setEditingStockItem}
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
              editStock={setEditingStockItem}
              currency={settings?.currency ?? "CDF"}
            /> : <div className="empty-panel">La gestion du catalogue est réservée à l’Admin.</div>}
          </section>}

          {page === "reports" && <section className="page-section">
            <PageHeading
              eyebrow="ANALYSE"
              title="Rapports & alertes"
              subtitle="Les données de cette page s’actualisent automatiquement. Telegram signale chaque vente immédiatement et envoie chaque jour à 20 h le rapport complet de cette boutique."
              action={<button className="button button-secondary sales-alerts-link" onClick={() => navigateTo("sales-alerts")}>
                Alertes de vente
                {salesAlertUnreadCount > 0 && <span className="sales-alert-badge" aria-label={`${salesAlertUnreadCount} alertes non lues`}>{salesAlertUnreadCount > 99 ? "99+" : salesAlertUnreadCount}</span>}
              </button>}
            />
            <div className="report-kpis">
              <Metric label="Ventes aujourd’hui" value={report?.salesCount ?? 0} detail={report?.reportDate ?? "Journée en cours"} icon="◉" />
              <Metric label="Montant des ventes" value={formatReportTotals(report, settings?.currency ?? "CDF")} detail="Par devise · journée en cours" icon="◈" />
              <Metric label="Alertes de stock" value={report ? reportUrgentItems.length : lowStock.length} detail="Sous le seuil ou épuisés" icon="!" />
            </div>
            {report && <p className="telegram-status telegram-status-muted">
              Données actualisées à {new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: shopTimezone }).format(new Date(report.generatedAt))} · Actualisation automatique toutes les 15 secondes.
            </p>}
            {reportDelivery && <p className={`telegram-status ${reportDelivery.status === "failed" ? "telegram-status-error" : reportDelivery.status === "sent" ? "telegram-status-sent" : "telegram-status-muted"}`}>
              {reportDelivery.status === "sent"
                ? `Dernier récapitulatif quotidien envoyé${reportDelivery.sentAt ? ` le ${new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short" }).format(new Date(reportDelivery.sentAt))}` : ""}.`
                : reportDelivery.status === "failed"
                  ? `Échec du récapitulatif quotidien : ${reportDelivery.lastError ?? "consultez les journaux serveur."}`
                  : "Récapitulatif quotidien en attente d’envoi Telegram."}
            </p>}
            {report ? <div className="report-grid">
              <div className="panel"><div className="panel-heading"><div><h3>Détail des ventes</h3><p>Par modèle, accessoire et devise · {report.reportDate}</p></div></div><SalesDetail lines={reportSalesDetail} currency={report.currency} /></div>
              <div className="panel"><div className="panel-heading"><div><h3>Situation des stocks</h3><p>Départ, entrées et disponible actuel</p></div></div>
                <div className="report-stock-list">{reportStock.map((item, index) => <div className="report-stock-row" key={`${item.id}-${index}`}><div><strong>{formatDeviceName(item.brand, item.model)}</strong><small>{item.category}</small></div><div className="report-stock-numbers"><span>Départ <b>{item.startOfDay}</b></span><span>Ajout <b>+{item.addedToday}</b></span><span>Actuel <b className={item.quantity <= item.threshold ? "text-warning" : ""}>{item.quantity}</b></span></div></div>)}</div>
              </div>
              <div className="panel"><div className="panel-heading"><div><h3>Autres mouvements</h3><p>Réapprovisionnements, stocks initiaux et ajustements</p></div></div>
                <div className="report-stock-list">{report.stockActivities.length ? report.stockActivities.map((activity, index) => {
                  const label = activity.type === "restock"
                    ? "Réapprovisionnement"
                    : activity.type === "opening" ? "Stock initial" : "Ajustement";
                  const itemName = formatDeviceName(activity.brand ?? "", activity.model ?? "");
                  const delta = activity.quantityDelta > 0 ? `+${activity.quantityDelta}` : String(activity.quantityDelta);
                  return <div className="report-stock-row" key={`${activity.type}-${itemName}-${activity.category}-${index}`}>
                    <div><strong>{label}</strong><small>{itemName || "Article non associé"}{activity.category ? ` · ${activity.category}` : ""} · {activity.eventCount} opération(s)</small></div>
                    <b>{delta} unité(s)</b>
                  </div>;
                }) : <p className="field-hint">Aucun autre mouvement aujourd’hui.</p>}</div>
              </div>
            </div> : <div className="empty-panel"><span className="empty-icon">▤</span><h3>En attente du rapport automatique</h3><p>Aucun rapport n’a encore été enregistré. La génération est prévue chaque jour à {SHOP_DAILY_REPORT_TIME} ({settings?.timezone ?? "fuseau horaire de la boutique"}). Le résultat apparaîtra ici après le prochain passage de l’ordonnanceur.</p></div>}
          </section>}

          {page === "sales-alerts" && (session.role === "admin"
            ? <SalesAlertsView
              timezone={shopTimezone}
              telegramConfigured={Boolean(settings?.telegramChatId)}
              telegramDelivery={settings?.telegramDelivery ?? null}
              telegramSalesAlertsEnabled={settings?.telegramSalesAlertsEnabled ?? true}
              appPushAlertsEnabled={settings?.appPushAlertsEnabled ?? true}
              unreadCount={salesAlertUnreadCount}
              onUnreadCount={setSalesAlertUnreadCount}
              onAlertPreferencesChange={(preferences) => setSettings((current) => current ? { ...current, ...preferences } : current)}
            />
            : <section className="page-section"><div className="empty-panel"><h3>Accès réservé à l’Admin</h3><p>Les alertes de vente sont disponibles depuis les Rapports de la boutique.</p></div></section>)}

          {page === "analytics" && session.role === "admin" && <AnalyticsView
            initialDate={todayKey}
            defaultCurrency={settings?.currency ?? "CDF"}
            pricesEnabled={settings?.pricesEnabled ?? true}
          />}

          {page === "settings" && <section className="page-section">
            <PageHeading eyebrow="ADMINISTRATION" title="Paramètres de la boutique" subtitle="Configurez la devise, le fuseau horaire et votre connexion Telegram." />
            {session.role === "admin" && settings && <div className="settings-grid">
              <div className="panel"><div className="panel-heading"><div><h3>Préférences de la boutique</h3><p>Les paramètres s'appliquent uniquement à cette boutique.</p></div></div>
                <form id="shop-settings-form" className="form-stack" onSubmit={(event) => submit(event, "/api/settings", "PATCH", readSettings(event))}>
                  <label>Devise par défaut des nouveaux articles<select name="currency" defaultValue={settings.currency} required>{CURRENCIES.map((currency) => <option key={currency.value} value={currency.value}>{currency.label}</option>)}</select></label>
                  <p className="field-hint">Changer ce réglage ne modifie pas les devises des articles ou ventes déjà enregistrés.</p>
                  <label>Fuseau horaire<input name="timezone" defaultValue={settings.timezone} required /></label>
                  <p className="field-hint">Le rapport quotidien comprend les ventes, les mouvements de stock, les niveaux restants et les alertes. Il est envoyé automatiquement à 20 h dans le fuseau horaire de la boutique.</p>
                  <p className="field-hint">Un prix unitaire est obligatoire pour créer une fiche de stock, la réapprovisionner et enregistrer ses ventes.</p>
                  <label>Chat ID Telegram<input name="telegramChatId" defaultValue={settings.telegramChatId ?? ""} placeholder="Ex. -1001234567890" /></label>
                </form>
                <p className="secure-note"><span>i</span> Le jeton du bot est conservé côté serveur dans TELEGRAM_BOT_TOKEN.</p>
                {!settings.telegramConfiguration?.botConfigured && <p className="telegram-status telegram-status-error">TELEGRAM_BOT_TOKEN n'est pas configuré dans les variables d'environnement Render.</p>}
                {settings.telegramConfiguration?.botConfigured && !settings.telegramChatId && <p className="telegram-status telegram-status-muted">Activez le bot ci-dessous, envoyez /start et copiez le Chat ID qu'il vous répondra.</p>}
                {settings.telegramDelivery && <p className={`telegram-status ${settings.telegramDelivery.status === "failed" ? "telegram-status-error" : settings.telegramDelivery.status === "sent" ? "telegram-status-sent" : ""}`}>
                  {settings.telegramDelivery.status === "failed"
                    ? `Dernier envoi échoué : ${settings.telegramDelivery.lastError ?? "consultez les journaux serveur."}`
                    : settings.telegramDelivery.status === "sent"
                      ? `Dernier envoi réussi${settings.telegramDelivery.sentAt ? ` le ${new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short" }).format(new Date(settings.telegramDelivery.sentAt))}` : ""}.`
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
                    )}
                  >
                    Tester l’envoi Telegram maintenant
                  </button>
                  <button type="button" className="button button-secondary" disabled={working} onClick={() => void testShopReport()}>
                    {working ? "Envoi…" : "Tester le rapport boutique"}
                  </button>
                </div>
                {reportTestResponse && <pre
                  className={`telegram-test-response${reportTestFailed ? " telegram-test-response-error" : ""}`}
                  aria-label="Réponse exacte de l’API Telegram"
                >{reportTestResponse}</pre>}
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
              <div className="panel reset-panel"><div className="panel-heading"><div><h3>Réinitialiser les données de la boutique</h3><p>Efface l’historique des ventes, mouvements, rapports et notifications.</p></div></div>
                <p className="reset-warning">Cette action est irréversible. Elle conserve les quantités actuelles en stock, le catalogue, les comptes et les paramètres Telegram. Les statistiques techniques globales du Super Admin ne sont pas modifiées.</p>
                <form className="form-stack compact-form" onSubmit={async (event) => {
                  event.preventDefault();
                  const completed = await runAction(
                    () => api("/api/settings/reset", "POST", { password: resetPassword }),
                    "Historique et rapports réinitialisés. Les quantités en stock sont inchangées.",
                  );
                  if (completed) setResetPassword("");
                }}>
                  <label>Mot de passe actuel de votre compte Admin
                    <input
                      type="password"
                      autoComplete="current-password"
                      value={resetPassword}
                      onChange={(event) => setResetPassword(event.target.value)}
                      required
                      maxLength={128}
                    />
                  </label>
                  <button className="button button-danger" disabled={working || !resetPassword}>Confirmer la réinitialisation</button>
                </form>
              </div>
            </div>}
          </section>}
          <footer className="page-footer"><span>© {new Date().getFullYear()} E-Links Gestion de stock</span><span>Indépendant · Multi-boutiques · {settings?.name ?? "E-Links"}</span></footer>
        </div>
      </main>
      {editingStockItem && <StockItemEditor
        item={editingStockItem}
        categories={catalog.categories}
        models={catalog.models}
        working={working}
        onClose={() => setEditingStockItem(null)}
        onSave={(changes) => updateStockItem(editingStockItem, changes)}
      />}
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
    pricesEnabled: true,
    telegramChatId: form.get("telegramChatId"),
  };
}

function urlBase64ToUint8Array(base64: string) {
  const padding = "=".repeat((4 - base64.length % 4) % 4);
  const raw = window.atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (character) => character.charCodeAt(0));
}

function SalesAlertsView({
  timezone,
  telegramConfigured,
  telegramDelivery,
  telegramSalesAlertsEnabled,
  appPushAlertsEnabled,
  unreadCount,
  onUnreadCount,
  onAlertPreferencesChange,
}: {
  timezone: string;
  telegramConfigured: boolean;
  telegramDelivery: Settings["telegramDelivery"];
  telegramSalesAlertsEnabled: boolean;
  appPushAlertsEnabled: boolean;
  unreadCount: number;
  onUnreadCount: (count: number) => void;
  onAlertPreferencesChange: (preferences: Pick<Settings, "telegramSalesAlertsEnabled" | "appPushAlertsEnabled">) => void;
}) {
  const [alerts, setAlerts] = useState<SalesAlert[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [period, setPeriod] = useState<"today" | "7d">("7d");
  const [search, setSearch] = useState("");
  const [pushConfig, setPushConfig] = useState<WebPushConfig | null>(null);
  const [pushSubscription, setPushSubscription] = useState<PushSubscription | null>(null);
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission | "unsupported">("default");
  const [pushError, setPushError] = useState<string | null>(null);
  const [pushTestResult, setPushTestResult] = useState<{ text: string; error: boolean } | null>(null);
  const [pushTestWorking, setPushTestWorking] = useState(false);
  const [appBadgeSupported, setAppBadgeSupported] = useState(false);
  const [pushWorking, setPushWorking] = useState(false);
  const [markingRead, setMarkingRead] = useState(false);
  const [highlightedAlertId, setHighlightedAlertId] = useState<string | null>(null);
  const [markingAlertIds, setMarkingAlertIds] = useState<Set<string>>(() => new Set());
  const autoReadAlertIdRef = useRef<string | null>(null);
  const [telegramAlertsEnabled, setTelegramAlertsEnabled] = useState(telegramSalesAlertsEnabled);
  const [appAlertsEnabled, setAppAlertsEnabled] = useState(appPushAlertsEnabled);
  const [savingAlertPreferences, setSavingAlertPreferences] = useState(false);
  const [alertPreferencesNotice, setAlertPreferencesNotice] = useState<ActionNotice | null>(null);

  useEffect(() => {
    setTelegramAlertsEnabled(telegramSalesAlertsEnabled);
    setAppAlertsEnabled(appPushAlertsEnabled);
  }, [telegramSalesAlertsEnabled, appPushAlertsEnabled]);

  const refreshAlerts = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const result = await api<{ alerts: SalesAlert[]; unreadCount: number }>("/api/sales/alerts");
      setAlerts(result.alerts);
      onUnreadCount(result.unreadCount);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Impossible de charger les alertes.");
    } finally {
      setLoading(false);
    }
  }, [onUnreadCount]);

  useEffect(() => {
    void refreshAlerts();
    const alertId = new URLSearchParams(window.location.search).get("alertId");
    if (alertId) setHighlightedAlertId(alertId);

    let active = true;
    setAppBadgeSupported(
      typeof navigator.setAppBadge === "function" &&
      typeof navigator.clearAppBadge === "function",
    );
    const loadPushState = async () => {
      const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
      if (!supported) {
        setNotificationPermission("unsupported");
        return;
      }
      setNotificationPermission(Notification.permission);
      try {
        const config = await api<WebPushConfig>("/api/push/subscriptions");
        if (!active) return;
        setPushConfig(config);
        const registration = await navigator.serviceWorker.ready;
        const subscription = await registration.pushManager.getSubscription();
        if (!active) return;
        setPushSubscription(subscription);
        if (subscription && config.configured) {
          const serialized = subscription.toJSON();
          if (serialized.endpoint && serialized.keys?.p256dh && serialized.keys.auth) {
            await api("/api/push/subscriptions", "POST", {
              endpoint: serialized.endpoint,
              keys: serialized.keys,
            });
          }
        }
      } catch (error) {
        if (active) setPushError(error instanceof Error ? error.message : "Impossible de vérifier les notifications Web Push.");
      }
    };
    void loadPushState();
    return () => { active = false; };
  }, [refreshAlerts]);

  useEffect(() => {
    if (loading || !highlightedAlertId) return;
    window.requestAnimationFrame(() => {
      document.getElementById(`sale-alert-${highlightedAlertId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }, [alerts, highlightedAlertId, loading]);

  const todayKey = dateKeyInZone(new Date(), timezone);
  const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const searchQuery = search.trim().toLocaleLowerCase("fr");
  const visibleAlerts = alerts.filter((alert) => {
    if (period === "today" && dateKeyInZone(new Date(alert.createdAt), timezone) !== todayKey) return false;
    if (period === "7d" && new Date(alert.createdAt).getTime() < sevenDaysAgo) return false;
    return !searchQuery || `${alert.brandName} ${alert.modelName} ${alert.categoryName}`
      .toLocaleLowerCase("fr").includes(searchQuery);
  });

  async function enablePush() {
    if (!pushConfig?.configured || !pushConfig.publicKey) return;
    setPushWorking(true);
    setPushError(null);
    try {
      const permission = await Notification.requestPermission();
      setNotificationPermission(permission);
      if (permission !== "granted") {
        if (permission === "denied") setPushError("Les notifications sont bloquées. Autorisez-les dans les réglages du navigateur.");
        return;
      }
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(pushConfig.publicKey),
      });
      const serialized = subscription.toJSON();
      if (!serialized.endpoint || !serialized.keys?.p256dh || !serialized.keys.auth) {
        throw new Error("Le navigateur n’a pas fourni les clés nécessaires à l’abonnement.");
      }
      const saved = await api<{ confirmationNotification?: string; warning?: string }>("/api/push/subscriptions", "POST", {
        endpoint: serialized.endpoint,
        keys: serialized.keys,
      });
      setPushSubscription(subscription);
      if (saved.warning) {
        setPushError(`Abonnement activé, mais la notification de confirmation a échoué : ${saved.warning}`);
      } else if (saved.confirmationNotification === "sent") {
        setPushTestResult({ text: "Abonnement activé. Une notification de confirmation vient d’être envoyée.", error: false });
      }
    } catch (error) {
      setPushError(error instanceof Error ? error.message : "Impossible d’activer les notifications Web Push.");
    } finally {
      setPushWorking(false);
    }
  }

  async function disablePush() {
    if (!pushSubscription) return;
    setPushWorking(true);
    setPushError(null);
    try {
      await api("/api/push/subscriptions", "DELETE", { endpoint: pushSubscription.endpoint });
      await pushSubscription.unsubscribe();
      setPushSubscription(null);
    } catch (error) {
      setPushError(error instanceof Error ? error.message : "Impossible de désactiver les notifications Web Push.");
    } finally {
      setPushWorking(false);
    }
  }

  async function sendTestPush() {
    if (!pushSubscription) return;
    setPushTestWorking(true);
    setPushTestResult(null);
    try {
      const result = await api<{ ok: true; message: string }>("/api/push/test", "POST", {
        endpoint: pushSubscription.endpoint,
      });
      setPushTestResult({ text: result.message, error: false });
    } catch (error) {
      setPushTestResult({
        text: error instanceof Error ? error.message : "Impossible d’envoyer la notification test.",
        error: true,
      });
    } finally {
      setPushTestWorking(false);
    }
  }

  async function saveAlertPreferences() {
    setSavingAlertPreferences(true);
    setAlertPreferencesNotice(null);
    const preferences = {
      telegramSalesAlertsEnabled: telegramAlertsEnabled,
      appPushAlertsEnabled: appAlertsEnabled,
    };
    try {
      const saved = await api<typeof preferences>("/api/sales/alerts/preferences", "PATCH", preferences);
      setTelegramAlertsEnabled(saved.telegramSalesAlertsEnabled);
      setAppAlertsEnabled(saved.appPushAlertsEnabled);
      onAlertPreferencesChange(saved);
      setAlertPreferencesNotice({ text: "Préférences des alertes enregistrées." });
    } catch (error) {
      setAlertPreferencesNotice({
        text: error instanceof Error ? error.message : "Impossible d’enregistrer les préférences.",
        error: true,
      });
    } finally {
      setSavingAlertPreferences(false);
    }
  }

  async function markAlertAsRead(alertId: string) {
    const target = alerts.find((alert) => alert.id === alertId);
    if (!target || target.readAt || markingAlertIds.has(alertId)) return;
    setLoadError(null);
    setMarkingAlertIds((current) => new Set(current).add(alertId));
    try {
      const result = await api<{ markedRead: number; unreadCount: number; readAt: string | null }>(
        "/api/sales/alerts",
        "PATCH",
        { alertId },
      );
      setAlerts((current) => current.map((alert) => alert.id === alertId && !alert.readAt
        ? { ...alert, readAt: result.readAt ?? new Date().toISOString() }
        : alert));
      onUnreadCount(result.unreadCount);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Impossible de marquer cette alerte comme lue.");
    } finally {
      setMarkingAlertIds((current) => {
        const next = new Set(current);
        next.delete(alertId);
        return next;
      });
    }
  }

  async function markAllAsRead() {
    setMarkingRead(true);
    setLoadError(null);
    try {
      const result = await api<{ unreadCount: number; readAt: string | null }>("/api/sales/alerts", "PATCH", {});
      const readAt = result.readAt ?? new Date().toISOString();
      setAlerts((current) => current.map((alert) => alert.readAt ? alert : { ...alert, readAt }));
      onUnreadCount(result.unreadCount);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Impossible de marquer les alertes comme lues.");
    } finally {
      setMarkingRead(false);
    }
  }

  useEffect(() => {
    if (loading || !highlightedAlertId) return;
    const target = alerts.find((alert) => alert.id === highlightedAlertId);
    if (!target || target.readAt || autoReadAlertIdRef.current === target.id) return;
    autoReadAlertIdRef.current = target.id;
    void markAlertAsRead(target.id);
  }, [alerts, highlightedAlertId, loading]);

  const pushStatus = notificationPermission === "unsupported"
    ? "Les notifications push ne sont pas prises en charge par ce navigateur."
    : !appAlertsEnabled
      ? "Les notifications de l’application sont désactivées pour toute la boutique."
    : !pushConfig?.configured
      ? "Web Push doit être configuré côté serveur avec les clés VAPID."
      : pushSubscription
        ? "Les alertes de vente sont activées sur cet appareil."
        : notificationPermission === "denied"
          ? "Les notifications sont bloquées dans les réglages de cet appareil."
          : "Activez les notifications pour être averti dès qu’une vente est enregistrée.";

  return <section className="page-section">
    <PageHeading eyebrow="SUIVI DES VENTES" title="Alertes de vente" subtitle="Historique des ventes de la boutique, avec le stock restant après chaque transaction." />
    <section className="panel sales-alert-channels">
      <div className="panel-heading"><div><h3>Canaux des alertes immédiates</h3><p>Ces choix s’appliquent à toute la boutique. Les rapports Telegram quotidiens restent indépendants.</p></div></div>
      <label className="toggle-row">
        <span><strong>Alertes Telegram</strong><small>Envoyer un message Telegram à chaque vente enregistrée.</small></span>
        <input type="checkbox" checked={telegramAlertsEnabled} onChange={(event) => {
          setTelegramAlertsEnabled(event.target.checked);
          setAlertPreferencesNotice(null);
        }} />
      </label>
      <label className="toggle-row">
        <span><strong>Notifications de l’application</strong><small>Envoyer les alertes Web Push à tous les appareils abonnés de la boutique.</small></span>
        <input type="checkbox" checked={appAlertsEnabled} onChange={(event) => {
          setAppAlertsEnabled(event.target.checked);
          setAlertPreferencesNotice(null);
        }} />
      </label>
      <div className="sales-alert-actions">
        <button type="button" className="button button-primary" disabled={savingAlertPreferences} onClick={() => void saveAlertPreferences()}>
          {savingAlertPreferences ? "Enregistrement…" : "Enregistrer les choix"}
        </button>
        {alertPreferencesNotice && <p className={`telegram-status${alertPreferencesNotice.error ? " telegram-status-error" : ""}`} role="status">{alertPreferencesNotice.text}</p>}
      </div>
    </section>
    <div className="sales-alert-status-grid">
      <section className="panel sales-alert-status">
        <div className="panel-heading"><div><h3>Notifications sur cet appareil</h3><p>{pushStatus}</p></div><span className={`push-status-indicator${pushSubscription ? " is-active" : ""}`} aria-hidden="true">●</span></div>
        {pushSubscription && <p className="field-hint">Autorisation système : {notificationPermission === "granted" ? "accordée" : notificationPermission}.</p>}
        {!pushConfig?.configured && notificationPermission !== "unsupported" && <p className="field-hint">Ajoutez VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY et VAPID_SUBJECT dans l’environnement Render pour activer Web Push.</p>}
        {pushSubscription
          ? <div className="sales-alert-actions">
            <button className="button button-secondary" disabled={pushTestWorking || pushWorking} onClick={() => void sendTestPush()}>{pushTestWorking ? "Envoi du test…" : "Envoyer une notification test"}</button>
            <button className="button button-secondary" disabled={pushTestWorking || pushWorking} onClick={() => void disablePush()}>{pushWorking ? "Désactivation…" : "Désactiver sur cet appareil"}</button>
          </div>
          : <button className="button button-primary" disabled={pushWorking || notificationPermission === "unsupported" || !pushConfig?.configured || notificationPermission === "denied"} onClick={() => void enablePush()}>
            {pushWorking ? "Activation…" : "Activer les alertes sur cet appareil"}
          </button>}
        {pushError && <p className="telegram-status telegram-status-error" role="status">{pushError}</p>}
        {pushTestResult && <p className={`telegram-status${pushTestResult.error ? " telegram-status-error" : ""}`} role="status">{pushTestResult.text}</p>}
        <p className="field-hint">Badge de l’icône : {appBadgeSupported ? "pris en charge par ce navigateur" : "non pris en charge par ce navigateur ou cet appareil"}{!appBadgeSupported && " · le chiffre ne peut pas être affiché ici."}</p>
      </section>
      <section className="panel sales-alert-status">
        <div className="panel-heading"><div><h3>Telegram · optionnel</h3><p>{!telegramConfigured ? "Aucun Chat ID Telegram n’est configuré pour cette boutique." : telegramSalesAlertsEnabled ? "Les alertes immédiates Telegram sont activées." : "Les alertes immédiates Telegram sont désactivées; les rapports quotidiens restent actifs."}</p></div><span className={`push-status-indicator${telegramConfigured && telegramSalesAlertsEnabled ? " is-active" : ""}`} aria-hidden="true">●</span></div>
        {telegramDelivery && <p className={`telegram-status ${telegramDelivery.status === "failed" ? "telegram-status-error" : telegramDelivery.status === "sent" ? "telegram-status-sent" : "telegram-status-muted"}`}>
          {telegramDelivery.status === "failed" ? `Dernier envoi échoué : ${telegramDelivery.lastError ?? "consultez les journaux serveur."}` :
            telegramDelivery.status === "sent" ? "Dernière notification Telegram envoyée." : "Notification Telegram en attente d’envoi."}
        </p>}
      </section>
    </div>
    <section className="panel sales-alert-history">
      <div className="panel-heading sales-alert-history-heading">
        <div><h3>Historique récent</h3><p>{unreadCount} alerte(s) non lue(s) · heures selon le fuseau de la boutique</p></div>
        <div className="sales-alert-actions">
          <button type="button" className="button button-secondary" onClick={() => void refreshAlerts()} disabled={loading}>Actualiser</button>
          <button type="button" className="button button-secondary" onClick={() => void markAllAsRead()} disabled={!unreadCount || markingRead || markingAlertIds.size > 0}>{markingRead ? "Mise à jour…" : "Tout marquer comme lu"}</button>
        </div>
      </div>
      <div className="sales-alert-filters">
        <div className="sales-alert-period" role="group" aria-label="Période des alertes">
          <button type="button" className={period === "today" ? "is-selected" : ""} aria-pressed={period === "today"} onClick={() => setPeriod("today")}>Aujourd’hui</button>
          <button type="button" className={period === "7d" ? "is-selected" : ""} aria-pressed={period === "7d"} onClick={() => setPeriod("7d")}>7 derniers jours</button>
        </div>
        <label className="search-field sales-alert-search"><span aria-hidden="true">⌕</span><input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Rechercher un article…" /></label>
      </div>
      {loadError && <p className="telegram-status telegram-status-error" role="alert">{loadError}</p>}
      {loading ? <div className="inline-empty"><strong>Chargement des alertes…</strong></div>
        : visibleAlerts.length ? <div className="sales-alert-list">
          {visibleAlerts.map((alert) => {
            const unread = !alert.readAt;
            const highlighted = alert.id === highlightedAlertId;
            return <article
              id={`sale-alert-${alert.id}`}
              className={`sales-alert-card${unread ? " is-unread" : ""}${highlighted ? " is-highlighted" : ""}`}
              key={alert.id}
            >
              <span className="sales-alert-indicator" aria-hidden="true">{unread ? "●" : "✓"}</span>
              <div className="sales-alert-main">
                <div className="sales-alert-title"><strong>{formatDeviceName(alert.brandName, alert.modelName)}</strong>{unread && <span className="sales-alert-unread-label">Non lue</span>}</div>
                <p>{alert.categoryName} · {alert.quantity} unité(s) vendue(s)</p>
                <small>Vendeur : {alert.sellerName} · {new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short", timeZone: timezone }).format(new Date(alert.createdAt))}</small>
                {unread && <button
                  type="button"
                  className="sales-alert-read-button"
                  disabled={markingRead || markingAlertIds.has(alert.id)}
                  onClick={() => void markAlertAsRead(alert.id)}
                >{markingAlertIds.has(alert.id) ? "Mise à jour…" : "Marquer comme lue"}</button>}
              </div>
              <div className="sales-alert-values">
                <strong>{money(alert.amount, alert.currency)}</strong>
                <small>Stock restant : {alert.stockRemaining ?? "inconnu"}</small>
              </div>
            </article>;
          })}
        </div> : <div className="daily-sales-empty">
          <strong>{alerts.length ? "Aucune alerte pour ces filtres" : "Aucune vente récente"}</strong>
          <span>{alerts.length ? "Modifiez la période ou la recherche pour afficher d’autres ventes." : "Les ventes enregistrées apparaîtront ici."}</span>
        </div>}
    </section>
  </section>;
}

function PageHeading({ eyebrow, title, subtitle, action }: { eyebrow: string; title: string; subtitle: string; action?: React.ReactNode }) {
  return <div className="page-heading"><div><p className="eyebrow">{eyebrow}</p><h1>{title}</h1><p className="page-subtitle">{subtitle}</p></div>{action && <div className="heading-action">{action}</div>}</div>;
}

function Metric({ label, value, detail, icon }: { label: string; value: React.ReactNode; detail: string; icon: string }) {
  return <div className="metric-card"><div className="metric-top"><span>{label}</span><span className="metric-icon">{icon}</span></div><strong className="metric-value">{value}</strong><span className="metric-detail">{detail}</span></div>;
}

function Overview({ todaySales, todayTotal, activeCount, unitsAvailable, lowStock, sales, currency, pricesEnabled, timezone, onNavigate }: {
  todaySales: number; todayTotal: React.ReactNode; activeCount: number; unitsAvailable: number; lowStock: StockItem[]; sales: Sale[];
  currency: string; pricesEnabled: boolean; timezone: string; onNavigate: (page: Page) => void;
}) {
  const recentSales = sales.slice(0, 5);
  return <section className="page-section">
    <div className="welcome-row"><div><p className="eyebrow">VOTRE BOUTIQUE, EN UN COUP D’ŒIL</p><h1>Vue d’ensemble</h1><p className="page-subtitle">Voici ce qui se passe dans votre espace aujourd’hui.</p></div><span className="date-badge">{new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long" }).format(new Date())}</span></div>
    <div className="quick-actions"><div><span className="eyebrow">ACCÈS RAPIDE</span><h3>Que souhaitez-vous faire ?</h3></div><button onClick={() => onNavigate("sales")}><span className="quick-icon">＋</span><span><strong>Enregistrer une vente</strong><small>Déduire du stock disponible</small></span></button><button onClick={() => onNavigate("stock")}><span className="quick-icon quick-icon-violet">▦</span><span><strong>Voir le stock</strong><small>Vérifier les quantités disponibles</small></span></button></div>
    <div className="metric-grid">
      <Metric label="Ventes aujourd'hui" value={todaySales} detail="Transactions enregistrées" icon="◉" />
      <Metric label="Montant du jour" value={todayTotal} detail={pricesEnabled ? "Totaux séparés par devise" : "Suivi des prix désactivé"} icon="◈" />
      <Metric label="Fiches actives" value={activeCount} detail="Références configurées" icon="▦" />
      <Metric label="Unités disponibles" value={unitsAvailable} detail="Quantité totale en stock" icon="＋" />
      <Metric label="Alertes de stock" value={lowStock.length} detail={lowStock.length ? "À vérifier rapidement" : "Tout est sous contrôle"} icon="!" />
    </div>
    <div className="overview-grid">
      <div className="panel"><div className="panel-heading"><div><h3>Activité récente</h3><p>Les dernières ventes enregistrées</p></div><button className="text-button" onClick={() => onNavigate("history")}>Toutes les ventes</button></div>
        {recentSales.length ? <SalesTable sales={recentSales} pricesEnabled={pricesEnabled} compact /> : <div className="inline-empty"><span>◉</span><div><strong>Aucune vente pour le moment</strong><small>Les ventes apparaîtront ici après leur enregistrement.</small></div></div>}
      </div>
      <div className="panel"><div className="panel-heading"><div><h3>À surveiller</h3><p>Articles sous leur seuil configuré</p></div><span className="alert-count">{lowStock.length}</span></div>
        {lowStock.length ? <div className="alert-list">{lowStock.slice(0, 5).map((item) => <div className="alert-row" key={item.id}><span className={`alert-symbol ${item.quantity === 0 ? "is-empty" : ""}`}>!</span><div className="alert-item"><strong>{item.brandName} {item.modelName}</strong><small>{item.categoryName}</small></div><span className={item.quantity === 0 ? "stock-zero" : "stock-low"}>{item.quantity === 0 ? "Épuisé" : `${item.quantity} restant(s)`}</span></div>)}</div> : <div className="inline-empty"><span>✓</span><div><strong>Aucune alerte</strong><small>Les seuils sont respectés.</small></div></div>}
        <button className="subtle-link" onClick={() => onNavigate("stock")}>Consulter le stock</button>
      </div>
    </div>
    <SalesChart sales={sales} currency={currency} pricesEnabled={pricesEnabled} timezone={timezone} />
  </section>;
}

function SalesChart({ sales, currency, pricesEnabled, timezone }: { sales: Sale[]; currency: string; pricesEnabled: boolean; timezone: string }) {
  const todayKey = dateKeyInZone(new Date(), timezone);
  const [year, month, day] = todayKey.split("-").map(Number);
  const [selectedDateKey, setSelectedDateKey] = useState(todayKey);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [selectedCurrency, setSelectedCurrency] = useState(currency);
  const currencies = Array.from(new Set([currency, ...sales.map((sale) => sale.currency)])).sort();
  useEffect(() => setSelectedCurrency(currency), [currency]);
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(Date.UTC(year, month - 1, day - (6 - index), 12));
    const dateKey = dateKeyInZone(date, timezone);
    const daySales = sales.filter((sale) =>
      (!pricesEnabled || sale.currency === selectedCurrency) &&
      dateKeyInZone(new Date(sale.createdAt), timezone) === dateKey);
    const total = daySales.reduce((sum, sale) => sum + Number(sale.totalAmount || 0), 0);
    return { date, dateKey, count: daySales.length, total, sales: daySales };
  });
  const values = days.map((item) => pricesEnabled ? item.total : item.count);
  const maximum = Math.max(1, ...values);
  const hasSales = days.some((day) => day.count > 0);
  const selectedDay = days.find((item) => item.dateKey === selectedDateKey) ?? days[days.length - 1];
  const compactValue = (value: number) => pricesEnabled
    ? new Intl.NumberFormat("fr-FR", { notation: "compact", maximumFractionDigits: 1 }).format(value)
    : String(Math.round(value));

  function chooseDay(dateKey: string) {
    setSelectedDateKey(dateKey);
    setDetailsOpen(true);
  }

  return <div className="panel chart-panel">
    <div className="panel-heading chart-heading">
      <div><h3>Tendance des ventes</h3><p>Évolution sur les 7 derniers jours · {pricesEnabled ? "montants" : "transactions"}</p></div>
      <div className="chart-heading-actions">
      {pricesEnabled ? <label className="chart-currency-picker"><span>Devise</span><select value={selectedCurrency} onChange={(event) => setSelectedCurrency(event.target.value)} aria-label="Devise du graphique">{currencies.map((option) => <option key={option} value={option}>{option}</option>)}</select></label> : <span className="chart-legend"><i /> Ventes</span>}
        <button className="chart-expand-button" aria-expanded={detailsOpen} aria-controls="sales-chart-details" onClick={() => setDetailsOpen((open) => !open)}>
          {detailsOpen ? "Fermer le détail" : "Explorer les ventes"}
        </button>
      </div>
    </div>
    <div className={`chart-plot ${detailsOpen ? "is-expanded" : ""}`}>
      <div className="chart-axis" aria-hidden="true">
        <span>{compactValue(maximum)}</span>
        <span>{compactValue(maximum / 2)}</span>
        <span>0</span>
      </div>
      <div className="chart-bars" role="group" aria-label="Tendance des ventes sur sept jours. Sélectionnez un jour pour afficher son détail.">
        {days.map((item) => {
          const value = pricesEnabled ? item.total : item.count;
          const height = value === 0 ? 2 : Math.max(8, (value / maximum) * 100);
          const selected = item.dateKey === selectedDay.dateKey;
          const valueLabel = pricesEnabled ? money(item.total, currency) : `${item.count} vente(s)`;
          const dateLabel = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long", timeZone: timezone }).format(item.date);
          return <button
            type="button"
            className={`chart-day ${selected ? "is-selected" : ""}`}
            key={item.dateKey}
            aria-pressed={selected}
            aria-label={`${dateLabel} : ${valueLabel}. Afficher le détail.`}
            title={`${dateLabel} · ${valueLabel}`}
            onClick={() => chooseDay(item.dateKey)}
          >
            <span className="chart-value">{item.count ? compactValue(value) : "·"}</span>
            <span className="chart-column"><span className="chart-bar" style={{ height: `${height}%` }} /></span>
            <span className="chart-label">{new Intl.DateTimeFormat("fr-FR", { weekday: "short", timeZone: timezone }).format(item.date)}</span>
          </button>;
        })}
      </div>
      {!hasSales && <div className="chart-empty">Les ventes des sept derniers jours apparaîtront ici.</div>}
    </div>
    {detailsOpen && <div id="sales-chart-details" className="chart-details">
      <div className="chart-detail-summary">
        <div>
          <span>{new Intl.DateTimeFormat("fr-FR", { dateStyle: "full", timeZone: timezone }).format(selectedDay.date)}</span>
          <strong>{selectedDay.count} vente{selectedDay.count === 1 ? "" : "s"}</strong>
        </div>
        <b>{pricesEnabled ? money(selectedDay.total, currency) : `${selectedDay.count} transaction(s)`}</b>
      </div>
      {selectedDay.sales.length ? <div className="chart-sale-list">
        {selectedDay.sales.map((sale) => <div className="chart-sale-row" key={sale.id}>
          <time dateTime={sale.createdAt}>{new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: timezone }).format(new Date(sale.createdAt))}</time>
          <div><strong>{Array.isArray(sale.lines) ? sale.lines.map((line) => `${formatDeviceName(line.brand, line.model)} · ${line.category} ×${line.quantity}`).join("  ·  ") : "Détail indisponible"}</strong><small>{sale.sellerName}</small></div>
          <b>{pricesEnabled ? money(sale.totalAmount, currency) : "—"}</b>
        </div>)}
      </div> : <p className="chart-no-sales">Aucune vente enregistrée pour cette journée.</p>}
    </div>}
  </div>;
}

function SalesTable({ sales, pricesEnabled, compact = false, timezone }: {
  sales: Sale[]; pricesEnabled: boolean; compact?: boolean; timezone?: string;
}) {
  const dateOptions: Intl.DateTimeFormatOptions = {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    ...(timezone ? { timeZone: timezone } : {}),
  };
  return <>
    <div className="table-scroll sales-desktop"><table className="data-table"><thead><tr><th>Référence</th><th>Vendeur</th><th>Date</th><th>Articles</th><th className="align-right">Montant</th></tr></thead><tbody>
    {sales.map((sale) => <tr key={sale.id}><td><span className="sale-ref">#{sale.id.slice(0, 8).toUpperCase()}</span></td><td>{sale.sellerName}</td><td>{new Intl.DateTimeFormat("fr-FR", dateOptions).format(new Date(sale.createdAt))}</td><td>{Array.isArray(sale.lines) ? sale.lines.map((line) => `${formatDeviceName(line.brand, line.model)} · ${line.category} ×${line.quantity}`).join(", ") : "—"}</td><td className="align-right amount-cell">{pricesEnabled ? money(sale.totalAmount, sale.currency) : "—"}</td></tr>)}
    </tbody></table>{!sales.length && !compact && <div className="table-empty">Aucune vente dans la période sélectionnée.</div>}</div>
    <div className={`sales-mobile-list ${compact ? "is-compact" : ""}`}>
      {sales.map((sale) => <article className="sale-card" key={sale.id}>
        <div className="sale-card-heading"><span className="sale-ref">#{sale.id.slice(0, 8).toUpperCase()}</span><strong>{pricesEnabled ? money(sale.totalAmount, sale.currency) : "—"}</strong></div>
        <div className="sale-card-lines">{Array.isArray(sale.lines) && sale.lines.length
          ? sale.lines.map((line, index) => <p key={`${line.brand}-${line.model}-${line.category}-${index}`}><strong>{formatDeviceName(line.brand, line.model)}</strong><span>{line.category} · ×{line.quantity}</span></p>)
          : <p>Articles indisponibles</p>}</div>
        <div className="sale-card-meta"><span>{sale.sellerName}</span><time dateTime={sale.createdAt}>{new Intl.DateTimeFormat("fr-FR", dateOptions).format(new Date(sale.createdAt))}</time></div>
      </article>)}
      {!sales.length && !compact && <div className="table-empty">Aucune vente dans la période sélectionnée.</div>}
    </div>
  </>;
}

function StockTable({ stock, pricesEnabled, isAdmin, onRestock, onEdit, onDelete }: {
  stock: StockItem[]; pricesEnabled: boolean; isAdmin: boolean;
  onRestock: (item: StockItem) => void; onEdit: (item: StockItem) => void; onDelete: (item: StockItem) => void;
}) {
  return <div className="panel stock-panel">
    <div className="table-scroll stock-desktop"><table className="data-table"><thead><tr><th>Modèle</th><th>Accessoire</th><th>Prix unitaire</th><th>Seuil</th><th>Disponible</th><th>État</th>{isAdmin && <th className="align-right">Actions</th>}</tr></thead><tbody>
    {stock.map((item) => <tr key={item.id}><td><div className="model-cell"><span className="model-glyph">{item.brandName.slice(0, 1)}</span><span><strong>{item.brandName} {item.modelName}</strong><small>Réf. {item.id.slice(0, 7).toUpperCase()}</small></span></div></td><td>{item.categoryName}</td><td>{item.unitPrice === null ? "Prix requis" : money(item.unitPrice, item.currency)}</td><td>{item.lowStockThreshold}</td><td><strong className={item.quantity <= item.lowStockThreshold ? "text-warning" : ""}>{item.quantity} u.</strong></td><td><span className={`status-pill ${item.quantity === 0 ? "status-empty" : item.quantity <= item.lowStockThreshold ? "status-low" : "status-ok"}`}><i />{item.quantity === 0 ? "Épuisé" : item.quantity <= item.lowStockThreshold ? "Stock bas" : "Disponible"}</span></td>{isAdmin && <td className="align-right action-cell"><button className="small-action" onClick={() => onEdit(item)}>Modifier</button><button className="small-action" onClick={() => onRestock(item)}>＋ Entrée</button><button className="small-action small-action-danger" onClick={() => onDelete(item)}>Supprimer</button></td>}</tr>)}
    </tbody></table></div>
    <div className="stock-mobile-list">{stock.map((item) => <article className="stock-card" key={item.id}>
      <div className="stock-card-heading"><div className="model-cell"><span className="model-glyph">{item.brandName.slice(0, 1)}</span><span><strong>{item.brandName} {item.modelName}</strong><small>{item.categoryName}</small></span></div>
        <span className={`status-pill ${item.quantity === 0 ? "status-empty" : item.quantity <= item.lowStockThreshold ? "status-low" : "status-ok"}`}><i />{item.quantity === 0 ? "Épuisé" : item.quantity <= item.lowStockThreshold ? "Stock bas" : "En stock"}</span>
      </div>
      <div className="stock-card-details">
        <span>Disponible<strong className={item.quantity <= item.lowStockThreshold ? "text-warning" : ""}>{item.quantity} u.</strong></span>
        <span>Prix unitaire<strong>{item.unitPrice === null ? "Prix requis" : money(item.unitPrice, item.currency)}</strong></span>
        <span>Seuil bas<strong>{item.lowStockThreshold} u.</strong></span>
      </div>
      {isAdmin && <div className="stock-card-actions">
        <button className="small-action" onClick={() => onRestock(item)}>＋ Entrée</button>
        <button className="small-action" onClick={() => onEdit(item)}>Modifier</button>
        <button className="small-action small-action-danger" onClick={() => onDelete(item)}>Supprimer</button>
      </div>}
    </article>)}
    </div>
    {stock.length === 0 && <div className="table-empty">Aucun article ne correspond à cette recherche.</div>}
  </div>;
}

function CatalogManager({ catalog, working, submit, toggle, deleteItem, rename, editStock, currency }: {
  catalog: CatalogData; working: boolean;
  submit: (event: FormEvent<HTMLFormElement>, url: string, method: string, body: unknown, after?: () => void) => Promise<void>;
  toggle: (kind: string, item: { id: string; active: boolean }) => Promise<void>;
  deleteItem: (kind: string, item: { id: string; name: string }) => Promise<void>;
  rename: (kind: string, id: string, name: string) => Promise<void>;
  editStock: (item: StockItem) => void;
  currency: string;
}) {
  const activeCategories = catalog.categories.filter((item) => item.active);
  const activeModels = catalog.models.filter((item) => item.active);
  const [selectedBrandId, setSelectedBrandId] = useState<string | null>(null);
  const [newModelName, setNewModelName] = useState("");
  const selectedBrand = catalog.brands.find((item) => item.id === selectedBrandId);

  useEffect(() => setNewModelName(""), [selectedBrandId]);

  if (selectedBrand) {
    const brandModels = catalog.models.filter((item) => item.brandId === selectedBrand.id);
    const normalizedModelDraft = normalizeDeviceModelName(selectedBrand.name, newModelName);
    const duplicateModelDraft = Boolean(normalizedModelDraft) && brandModels.some((model) =>
      deviceModelNameKey(selectedBrand.name, model.name) === deviceModelNameKey(selectedBrand.name, normalizedModelDraft));
    const brandModelIds = new Set(brandModels.map((item) => item.id));
    const brandStock = catalog.stock.filter((item) => brandModelIds.has(item.modelId));
    return <section className="catalog-brand-page">
      <button type="button" className="catalog-back-button" onClick={() => setSelectedBrandId(null)}>← Toutes les marques</button>
      <div className="catalog-brand-heading">
        <span className="catalog-brand-avatar">{selectedBrand.name.slice(0, 1).toUpperCase()}</span>
        <div><p className="eyebrow">MARQUE D’APPAREILS</p><h2>{selectedBrand.name}</h2><p>{brandModels.length} modèle(s) · {brandStock.length} fiche(s) de stock associée(s)</p></div>
      </div>
      {!selectedBrand.active && <p className="catalog-brand-inactive">Cette marque est désactivée. Ses modèles et fiches restent visibles, mais ne peuvent pas être ajoutés aux ventes.</p>}
      <div className="catalog-brand-content">
        <section className="panel catalog-brand-models">
          <div className="panel-heading"><div><h3>Modèles de {selectedBrand.name}</h3><p>Saisissez uniquement la référence : X, XR, 11 ou 12.</p></div><span className="catalog-count">{brandModels.length}</span></div>
          {brandModels.length ? <div className="catalog-brand-model-list">
            {brandModels.map((model) => {
              const modelStock = catalog.stock.filter((item) => item.modelId === model.id);
              const linkedCategoryIds = new Set(modelStock.map((item) => item.categoryId));
              const availableCategories = activeCategories.filter((category) => !linkedCategoryIds.has(category.id));
              return <article className={`catalog-model-card${model.active ? "" : " is-inactive"}`} key={model.id}>
                <div className="catalog-model-heading">
                  <span className="catalog-model-mark">{model.name.slice(0, 1).toUpperCase()}</span>
                  <div className="catalog-model-title"><strong>{model.name}</strong><small>{modelStock.length} type(s) d’article associé(s)</small></div>
                  <button className="mini-icon-button" title="Renommer le modèle" onClick={() => void rename("model", model.id, model.name)}>✎</button>
                  <button className="mini-icon-button" title={model.active ? "Désactiver le modèle" : "Réactiver le modèle"} onClick={() => void toggle("model", model)}>{model.active ? "−" : "+"}</button>
                  <button className="mini-icon-button delete-icon" title="Supprimer si aucune fiche de stock ne l’utilise" onClick={() => void deleteItem("model", { id: model.id, name: `${selectedBrand.name} ${model.name}` })}>×</button>
                </div>
                <div className="catalog-model-stock">
                  {modelStock.length ? modelStock.map((item) => <div className={`catalog-model-stock-row${item.active ? "" : " is-inactive"}`} key={item.id}>
                    <span className="catalog-model-category">{item.categoryName}</span>
                    <span className="catalog-model-stock-meta">{item.quantity} u. · {item.unitPrice === null ? "Prix requis" : money(item.unitPrice, item.currency)} · seuil {item.lowStockThreshold}</span>
                    <button className="mini-icon-button" title="Modifier la fiche de stock" onClick={() => void editStock(item)}>✎</button>
                    <button className="mini-icon-button" title={item.active ? "Désactiver la fiche" : "Réactiver la fiche"} onClick={() => void toggle("stock", item)}>{item.active ? "−" : "+"}</button>
                    <button className="mini-icon-button delete-icon" title="Supprimer la fiche en conservant les ventes et mouvements" onClick={() => void deleteItem("stock", { id: item.id, name: `${selectedBrand.name} ${model.name} · ${item.categoryName}` })}>×</button>
                  </div>) : <p className="catalog-model-empty">Aucun type d’article associé à ce modèle.</p>}
                </div>
                {model.active && selectedBrand.active && <form className="catalog-link-form" onSubmit={(event) => {
                  const form = event.currentTarget;
                  const data = new FormData(form);
                  void submit(event, "/api/catalog", "POST", {
                    kind: "stock",
                    categoryId: data.get("categoryId"),
                    modelId: model.id,
                    quantity: Number(data.get("quantity")),
                    unitPrice: Number(data.get("unitPrice")),
                    currency: data.get("currency"),
                    lowStockThreshold: Number(data.get("threshold")),
                  }, () => form.reset());
                }}>
                  {availableCategories.length ? <>
                    <label className="catalog-link-category">Type d’article<select name="categoryId" required defaultValue=""><option value="" disabled>Choisir une catégorie existante</option>{availableCategories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</select></label>
                    <label>Stock initial<input name="quantity" type="number" min="0" step="1" defaultValue="0" required /></label>
                    <label>Prix unitaire<input name="unitPrice" type="number" min="0" max="9999999999" step="0.01" required /></label>
                    <label>Devise<select name="currency" defaultValue={currency} required>{CURRENCIES.map((option) => <option key={option.value} value={option.value}>{option.value}</option>)}</select></label>
                    <label>Seuil bas<input name="threshold" type="number" min="0" step="1" defaultValue="0" required /></label>
                    <button className="button button-secondary" disabled={working}>＋ Associer au modèle</button>
                  </> : <p className="catalog-model-empty">{activeCategories.length ? "Tous les types d’articles actifs sont déjà associés." : "Créez d’abord un type d’article dans le catalogue."}</p>}
                </form>}
              </article>;
            })}
          </div> : <div className="catalog-brand-empty"><strong>Aucun modèle pour cette marque</strong><span>Ajoutez un modèle ci-dessous, puis associez-y des types d’articles.</span></div>}
        </section>
        {selectedBrand.active && <section className="panel catalog-add-model">
          <div className="panel-heading"><div><h3>Ajouter un modèle</h3><p>Il sera rattaché à {selectedBrand.name}.</p></div><span className="catalog-icon">▣</span></div>
          <form className="form-stack compact-form" onSubmit={(event) => {
            const form = event.currentTarget;
            const name = new FormData(form).get("name");
            void submit(event, "/api/catalog", "POST", { kind: "model", brandId: selectedBrand.id, name }, () => {
              form.reset();
              setNewModelName("");
            });
          }}>
            <label>Nom du modèle<input name="name" required maxLength={100} value={newModelName} onChange={(event) => setNewModelName(event.target.value)} placeholder="Ex. 12, 12 Pro, 12 Pro Max…" /></label>
            {duplicateModelDraft
              ? <p className="field-error" role="status">Ce modèle existe déjà pour {selectedBrand.name}. Sélectionnez-le dans la liste.</p>
              : newModelName.trim() && !normalizedModelDraft
                ? <p className="field-error" role="status">Saisissez le modèle sans répéter « {selectedBrand.name} ».</p>
                : <p className="field-hint">La marque « {selectedBrand.name} » est déjà ajoutée automatiquement.</p>}
            <button className="button button-primary" disabled={working || !normalizedModelDraft || duplicateModelDraft}>＋ Créer le modèle</button>
          </form>
        </section>}
      </div>
    </section>;
  }

  return <div className="catalog-grid">
    <CatalogCard title="Types d’accessoires" subtitle="Catégories entièrement personnalisables" count={catalog.categories.length} icon="◇">
      <form className="inline-create" onSubmit={(event) => { const form = event.currentTarget; const name = new FormData(form).get("name"); void submit(event, "/api/catalog", "POST", { kind: "category", name }, () => form.reset()); }}><input name="name" required maxLength={80} placeholder="Ex. Écran, batterie…" /><button disabled={working}>＋ Ajouter</button></form>
      <CatalogItems items={catalog.categories} kind="category" rename={rename} toggle={toggle} deleteItem={deleteItem} />
    </CatalogCard>
    <CatalogCard title="Marques" subtitle="Ouvrez une marque pour gérer ses modèles et accessoires" count={catalog.brands.length} icon="◉">
      <form className="inline-create" onSubmit={(event) => { const form = event.currentTarget; const name = new FormData(form).get("name"); void submit(event, "/api/catalog", "POST", { kind: "brand", name }, () => form.reset()); }}><input name="name" required maxLength={80} placeholder="Nom de marque" /><button disabled={working}>＋ Ajouter</button></form>
      <CatalogItems items={catalog.brands} kind="brand" rename={rename} toggle={toggle} deleteItem={deleteItem} onSelect={setSelectedBrandId} />
    </CatalogCard>
    <CatalogCard title="Fiches de stock" subtitle="Liaison accessoire + modèle" count={catalog.stock.length} icon="▦">
      <form className="form-stack compact-form" onSubmit={(event) => {
        const form = event.currentTarget;
        const data = new FormData(form);
        const priceValue = String(data.get("unitPrice") ?? "").trim();
        void submit(event, "/api/catalog", "POST", {
          kind: "stock", categoryId: data.get("categoryId"), modelId: data.get("modelId"),
          quantity: Number(data.get("quantity")), unitPrice: Number(priceValue),
          currency: data.get("currency"),
          lowStockThreshold: Number(data.get("threshold")),
        }, () => form.reset());
      }}>
        <select name="categoryId" required defaultValue=""><option value="" disabled>Type d’accessoire</option>{activeCategories.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
        <select name="modelId" required defaultValue=""><option value="" disabled>Marque et modèle</option>{activeModels.map((item) => <option key={item.id} value={item.id}>{item.brandName} {item.name}</option>)}</select>
        <div className="form-row"><label>Quantité initiale<input name="quantity" type="number" min="0" step="1" defaultValue="0" required /></label><label>Seuil bas<input name="threshold" type="number" min="0" step="1" defaultValue="0" required /></label></div>
        <div className="form-row">
          <label>Prix unitaire<input name="unitPrice" type="number" min="0" max="9999999999" step="0.01" placeholder="Obligatoire" required /></label>
          <label>Devise<select name="currency" defaultValue={currency} required>{CURRENCIES.map((option) => <option key={option.value} value={option.value}>{option.value}</option>)}</select></label>
        </div>
        <button className="button button-secondary" disabled={working}>Créer la fiche de stock</button>
      </form>
      <div className="catalog-stock-list">{catalog.stock.map((item) => <div className={`catalog-stock-row ${item.active ? "" : "is-inactive"}`} key={item.id}><span><strong>{item.brandName} {item.modelName}</strong><small>{item.categoryName} · {item.quantity} unité(s) · {item.unitPrice === null ? "Prix requis" : money(item.unitPrice, item.currency)} · alerte à {item.lowStockThreshold}</small></span><button className="mini-icon-button" title="Modifier prix, devise et seuil" onClick={() => void editStock(item)}>✎</button><button className="mini-icon-button" title={item.active ? "Désactiver" : "Réactiver"} onClick={() => void toggle("stock", item)}>{item.active ? "−" : "+"}</button><button className="mini-icon-button delete-icon" title="Supprimer la fiche; conserver ventes et mouvements" onClick={() => void deleteItem("stock", { id: item.id, name: `${item.brandName} ${item.modelName} · ${item.categoryName}` })}>×</button></div>)}</div>
    </CatalogCard>
  </div>;
}

function StockItemEditor({
  item,
  categories,
  models,
  working,
  onClose,
  onSave,
}: {
  item: StockItem;
  categories: Category[];
  models: DeviceModel[];
  working: boolean;
  onClose: () => void;
  onSave: (changes: {
    categoryId: string;
    modelId: string;
    quantity: number;
    unitPrice: number;
    currency: string;
    lowStockThreshold: number;
  }) => Promise<boolean>;
}) {
  const selectableCategories = categories.filter((category) => category.active || category.id === item.categoryId);
  const selectableModels = models.filter((model) => model.active || model.id === item.modelId);

  return <div className="stock-editor-backdrop" onMouseDown={(event) => {
    if (event.target === event.currentTarget && !working) onClose();
  }}>
    <section className="panel stock-editor" role="dialog" aria-modal="true" aria-labelledby="stock-editor-title">
      <div className="panel-heading">
        <div><h2 id="stock-editor-title">Modifier la fiche de stock</h2><p>{item.brandName} {item.modelName} · {item.categoryName}</p></div>
        <button type="button" className="mini-icon-button" aria-label="Fermer" disabled={working} onClick={onClose}>×</button>
      </div>
      <form className="form-stack" onSubmit={(event) => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        const unitPrice = Number(values.get("unitPrice"));
        const quantity = Number(values.get("quantity"));
        const lowStockThreshold = Number(values.get("lowStockThreshold"));
        if (![unitPrice, quantity, lowStockThreshold].every(Number.isFinite)) return;
        void onSave({
          categoryId: String(values.get("categoryId")),
          modelId: String(values.get("modelId")),
          quantity,
          unitPrice,
          currency: String(values.get("currency")),
          lowStockThreshold,
        });
      }}>
        <label>Type d’article
          <select name="categoryId" defaultValue={item.categoryId} required>
            {selectableCategories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
          </select>
        </label>
        <label>Marque et modèle
          <select name="modelId" defaultValue={item.modelId} required>
            {selectableModels.map((model) => <option key={model.id} value={model.id}>{model.brandName} {model.name}</option>)}
          </select>
        </label>
        <div className="form-row">
          <label>Quantité actuelle
            <input name="quantity" type="number" min="0" max="10000000" step="1" defaultValue={item.quantity} required />
          </label>
          <label>Seuil d’alerte
            <input name="lowStockThreshold" type="number" min="0" max="10000000" step="1" defaultValue={item.lowStockThreshold} required />
          </label>
        </div>
        <div className="form-row">
          <label>Prix unitaire
            <input name="unitPrice" type="number" min="0" max="9999999999" step="0.01" defaultValue={item.unitPrice ?? ""} required />
          </label>
          <label>Devise
            <select name="currency" defaultValue={item.currency} required>
              {CURRENCIES.map((currency) => <option key={currency.value} value={currency.value}>{currency.value}</option>)}
            </select>
          </label>
        </div>
        <p className="field-hint">Toute correction de quantité sera ajoutée à l’historique des mouvements. Les ventes existantes restent inchangées.</p>
        <div className="stock-editor-actions">
          <button type="button" className="button button-secondary" disabled={working} onClick={onClose}>Annuler</button>
          <button className="button button-primary" disabled={working}>{working ? "Enregistrement…" : "Enregistrer la fiche"}</button>
        </div>
      </form>
    </section>
  </div>;
}

function CatalogCard({ title, subtitle, count, icon, children }: { title: string; subtitle: string; count: number; icon: string; children: React.ReactNode }) {
  return <div className="panel catalog-card"><div className="panel-heading"><div className="catalog-title"><span className="catalog-icon">{icon}</span><div><h3>{title}</h3><p>{subtitle}</p></div></div><span className="catalog-count">{count}</span></div>{children}</div>;
}

function CatalogItems({ items, kind, rename, toggle, deleteItem, onSelect }: {
  items: Array<{ id: string; name: string; displayName?: string; active: boolean }>; kind: string;
  rename: (kind: string, id: string, name: string) => Promise<void>;
  toggle: (kind: string, item: { id: string; active: boolean }) => Promise<void>;
  deleteItem: (kind: string, item: { id: string; name: string }) => Promise<void>;
  onSelect?: (id: string) => void;
}) {
  return <div className="catalog-item-list">{items.map((item) => <div className={`catalog-item ${item.active ? "" : "is-inactive"}`} key={item.id}><span className="catalog-status-dot" />
    {onSelect
      ? <button type="button" className="catalog-item-name catalog-item-open" onClick={() => onSelect(item.id)}>{item.name}<span aria-hidden="true">›</span></button>
      : <span className="catalog-item-name">{item.displayName ?? item.name}</span>}
    <button className="mini-icon-button" title="Renommer" onClick={() => void rename(kind, item.id, item.name)}>✎</button><button className="mini-icon-button" title={item.active ? "Désactiver" : "Réactiver"} onClick={() => void toggle(kind, item)}>{item.active ? "−" : "+"}</button><button className="mini-icon-button delete-icon" title="Supprimer si aucun historique" onClick={() => void deleteItem(kind, { id: item.id, name: item.name })}>×</button></div>)}{items.length === 0 && <div className="small-empty">Aucun élément pour le moment.</div>}</div>;
}

function analyticsBuckets(period: AnalyticsPeriod, anchorDate: string) {
  const date = new Date(`${anchorDate}T00:00:00.000Z`);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  if (period === "day") {
    return Array.from({ length: 24 }, (_, hour) => ({
      key: `${anchorDate}T${String(hour).padStart(2, "0")}:00:00`,
      label: `${String(hour).padStart(2, "0")}h`,
    }));
  }
  if (period === "week") {
    const weekday = date.getUTCDay();
    const monday = new Date(Date.UTC(year, month, day - ((weekday + 6) % 7), 12));
    return Array.from({ length: 7 }, (_, index) => {
      const current = new Date(monday);
      current.setUTCDate(current.getUTCDate() + index);
      const key = current.toISOString().slice(0, 10);
      const label = new Intl.DateTimeFormat("fr-FR", { weekday: "short", day: "numeric", timeZone: "UTC" }).format(current);
      return { key, label };
    });
  }
  if (period === "month") {
    const count = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    return Array.from({ length: count }, (_, index) => {
      const current = new Date(Date.UTC(year, month, index + 1, 12));
      const key = current.toISOString().slice(0, 10);
      return { key, label: String(index + 1) };
    });
  }
  return Array.from({ length: 12 }, (_, index) => {
    const current = new Date(Date.UTC(year, index, 1, 12));
    return {
      key: current.toISOString().slice(0, 7),
      label: new Intl.DateTimeFormat("fr-FR", { month: "short", timeZone: "UTC" }).format(current),
    };
  });
}

function AnalyticsView({ initialDate, defaultCurrency, pricesEnabled }: {
  initialDate: string; defaultCurrency: string; pricesEnabled: boolean;
}) {
  const [period, setPeriod] = useState<AnalyticsPeriod>("month");
  const [anchorDate, setAnchorDate] = useState(initialDate);
  const [selectedCurrency, setSelectedCurrency] = useState(defaultCurrency);
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    const query = new URLSearchParams({ period, date: anchorDate });
    api<AnalyticsData>(`/api/analytics?${query.toString()}`)
      .then((result) => {
        if (!active) return;
        setData(result);
        if (result.currencyTotals.length && !result.currencyTotals.some((item) => item.currency === selectedCurrency)) {
          setSelectedCurrency(result.currencyTotals[0].currency);
        }
      })
      .catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : "Le bilan n’a pas pu être chargé.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [period, anchorDate]);

  useEffect(() => setSelectedCurrency(defaultCurrency), [defaultCurrency]);

  const currencyChoices = Array.from(new Set([
    defaultCurrency,
    ...(data?.currencyTotals.map((item) => item.currency) ?? []),
  ])).sort();
  const selectedSummary = data?.currencyTotals.find((item) => item.currency === selectedCurrency);
  const bucketValues = new Map<string, { salesCount: number; salesTotal: number }>();
  for (const item of data?.series ?? []) {
    if (pricesEnabled && item.currency !== selectedCurrency) continue;
    const current = bucketValues.get(item.bucket) ?? { salesCount: 0, salesTotal: 0 };
    current.salesCount += item.salesCount;
    current.salesTotal += Number(item.salesTotal);
    bucketValues.set(item.bucket, current);
  }
  const bars = analyticsBuckets(period, anchorDate).map((bucket) => ({
    ...bucket,
    salesCount: bucketValues.get(bucket.key)?.salesCount ?? 0,
    salesTotal: bucketValues.get(bucket.key)?.salesTotal ?? 0,
  }));
  const maxValue = Math.max(1, ...bars.map((item) => pricesEnabled ? item.salesTotal : item.salesCount));
  const activeBars = bars.filter((item) => item.salesCount > 0);
  const bestBar = activeBars.reduce<typeof bars[number] | null>((best, item) =>
    !best || (pricesEnabled ? item.salesTotal > best.salesTotal : item.salesCount > best.salesCount) ? item : best, null);
  const slowBar = activeBars.reduce<typeof bars[number] | null>((slow, item) =>
    !slow || (pricesEnabled ? item.salesTotal < slow.salesTotal : item.salesCount < slow.salesCount) ? item : slow, null);
  const currencyTopItems = (data?.topItems ?? []).filter((item) => item.currency === selectedCurrency);
  const topItems = pricesEnabled ? currencyTopItems : Array.from(
    (data?.topItems ?? []).reduce((items, item) => {
      const key = `${item.category}\u0000${item.brand}\u0000${item.model}`;
      const current = items.get(key) ?? { ...item, currency: defaultCurrency, salesCount: 0, unitsSold: 0, salesTotal: "0" };
      current.salesCount += item.salesCount;
      current.unitsSold += item.unitsSold;
      items.set(key, current);
      return items;
    }, new Map<string, AnalyticsData["topItems"][number]>()),
  ).map(([, item]) => item).sort((a, b) => b.unitsSold - a.unitsSold);
  const periodLabels: Array<{ value: AnalyticsPeriod; label: string }> = [
    { value: "day", label: "Jour" },
    { value: "week", label: "Semaine" },
    { value: "month", label: "Mois" },
    { value: "year", label: "Année" },
  ];

  function movePeriod(direction: -1 | 1) {
    const current = new Date(`${anchorDate}T12:00:00.000Z`);
    if (period === "day") current.setUTCDate(current.getUTCDate() + direction);
    else if (period === "week") current.setUTCDate(current.getUTCDate() + direction * 7);
    else if (period === "month") {
      current.setUTCDate(1);
      current.setUTCMonth(current.getUTCMonth() + direction);
    } else {
      current.setUTCDate(1);
      current.setUTCMonth(0);
      current.setUTCFullYear(current.getUTCFullYear() + direction);
    }
    setAnchorDate(current.toISOString().slice(0, 10));
  }

  const totalUnits = data?.currencyTotals.reduce((sum, item) => sum + item.unitsSold, 0) ?? 0;
  const totalSales = data?.currencyTotals.reduce((sum, item) => sum + item.salesCount, 0) ?? 0;

  return <section className="page-section">
    <PageHeading eyebrow="ARCHIVES ANALYTIQUES" title="Bilan" subtitle="Explorez les ventes passées, comparez les périodes et repérez les pics ou les creux." />
    <div className="panel analytics-controls">
      <div className="period-tabs" role="group" aria-label="Période du bilan">
        {periodLabels.map((option) => <button key={option.value} className={period === option.value ? "is-active" : ""} aria-pressed={period === option.value} onClick={() => setPeriod(option.value)}>{option.label}</button>)}
      </div>
      <div className="analytics-date-controls">
        <button className="small-action" onClick={() => movePeriod(-1)} aria-label="Période précédente">←</button>
        <label><span>Date de référence</span><input type="date" value={anchorDate} onChange={(event) => { if (event.target.value) setAnchorDate(event.target.value); }} /></label>
        <button className="small-action" onClick={() => movePeriod(1)} aria-label="Période suivante">→</button>
        <button className="text-button" onClick={() => setAnchorDate(initialDate)}>Aujourd’hui</button>
      </div>
      {pricesEnabled && <label className="analytics-currency"><span>Devise du graphique</span><select value={selectedCurrency} onChange={(event) => setSelectedCurrency(event.target.value)}>{currencyChoices.map((currency) => <option key={currency} value={currency}>{currency}</option>)}</select></label>}
    </div>
    {error && <div role="alert" className="notice notice-error">{error}</div>}
    <div className="analytics-kpis">
      <Metric label="Ventes sur la période" value={totalSales} detail="Transactions enregistrées" icon="◉" />
      <Metric label="Unités vendues" value={totalUnits} detail="Toutes devises confondues · quantités" icon="▦" />
      <Metric label={`Montant · ${selectedCurrency}`} value={pricesEnabled ? money(selectedSummary?.salesTotal ?? 0, selectedCurrency) : "Masqué"} detail={pricesEnabled ? "Sans conversion entre devises" : "Suivi des prix désactivé"} icon="◈" />
    </div>
    <div className="panel analytics-chart-panel">
      <div className="panel-heading"><div><h3>{period === "year" ? "Comparaison mensuelle" : period === "month" ? "Ventes quotidiennes" : period === "week" ? "Ventes de la semaine" : "Ventes par heure"}</h3><p>{data ? `${data.rangeStart} – ${data.rangeEnd} · ${data.timezone}` : "Chargement de la période…"}</p></div><span className="chart-legend"><i />{pricesEnabled ? selectedCurrency : "Transactions"}</span></div>
      {loading ? <div className="analytics-loading" aria-label="Chargement du bilan" /> : <div className={`analytics-bars analytics-bars-${period}`} role="img" aria-label={`Graphique des ventes par ${period === "year" ? "mois" : period === "day" ? "heure" : "jour"}`}>
        {bars.map((item) => {
          const value = pricesEnabled ? item.salesTotal : item.salesCount;
          const height = value === 0 ? 2 : Math.max(5, (value / maxValue) * 100);
          const title = pricesEnabled ? money(item.salesTotal, selectedCurrency) : `${item.salesCount} vente(s)`;
          return <div className="analytics-bar-item" key={item.key} title={`${item.label} · ${title}`}>
            <span className="analytics-bar-value">{value ? pricesEnabled ? new Intl.NumberFormat("fr-FR", { notation: "compact", maximumFractionDigits: 1 }).format(value) : item.salesCount : ""}</span>
            <div className="analytics-bar-track"><span style={{ height: `${height}%` }} /></div>
            <small>{item.label}</small>
          </div>;
        })}
      </div>}
      {!loading && !activeBars.length && <div className="analytics-empty">Aucune vente enregistrée sur cette période.</div>}
      {!loading && activeBars.length > 0 && <div className="analytics-highlights">
        {bestBar && <div><span>Pic de ventes</span><strong>{bestBar.label} · {pricesEnabled ? money(bestBar.salesTotal, selectedCurrency) : `${bestBar.salesCount} vente(s)`}</strong></div>}
        {slowBar && <div><span>Période la plus calme</span><strong>{slowBar.label} · {pricesEnabled ? money(slowBar.salesTotal, selectedCurrency) : `${slowBar.salesCount} vente(s)`}</strong></div>}
      </div>}
    </div>
    <div className="panel analytics-products">
      <div className="panel-heading"><div><h3>Meilleurs articles</h3><p>Classés par unités vendues · {selectedCurrency}</p></div></div>
      {topItems.length ? <div className="analytics-product-list">{topItems.slice(0, 10).map((item, index) => <article className="analytics-product-row" key={`${item.category}-${item.brand}-${item.model}-${item.currency}`}>
        <span className="analytics-rank">{index + 1}</span><div><strong>{formatDeviceName(item.brand, item.model)}</strong><small>{item.category} · {item.salesCount} vente(s)</small></div><span className="analytics-product-quantity">{item.unitsSold} u.</span><b>{pricesEnabled ? money(item.salesTotal, item.currency) : "—"}</b>
      </article>)}</div> : <div className="analytics-empty">Aucun article vendu dans cette devise sur la période choisie.</div>}
    </div>
  </section>;
}

function SalesDetail({ lines, currency }: { lines: Report["salesDetail"]; currency: string }) {
  if (!lines.length) return <div className="small-empty">Aucune vente sur cette période.</div>;
  return <div className="detail-list">{lines.map((line, index) => <div className="detail-row" key={`${line.brand}-${line.model}-${line.category}-${index}`}><span className="detail-dot" /><div><strong>{formatDeviceName(line.brand, line.model)}</strong><small>{line.category} · {line.quantity} vendu(s)</small></div><b>{money(line.amount, line.currency ?? currency)}</b></div>)}</div>;
}
