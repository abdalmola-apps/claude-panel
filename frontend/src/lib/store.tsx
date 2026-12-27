import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { api, ApiError } from "./api";
import { merge3 } from "./merge3";
import type { Meta, Scope, Settings } from "./types";
import type { Lang } from "./i18n";

type ToastKind = "ok" | "err" | "info";
interface Toast { id: number; kind: ToastKind; msg: string; }

interface Ctx {
  meta: Meta | null;
  scopes: Scope[];
  scope: string;                    // "" = global user settings; else a settings file path
  setScope: (path: string) => void | Promise<void>;
  settings: Settings | null;        // live draft (for the current scope)
  original: Settings | null;        // last-saved baseline
  dirty: boolean;
  loading: boolean;
  error: string | null;
  patch: (fn: (s: Settings) => void) => void;   // mutate a draft clone
  reload: () => Promise<void>;
  save: () => Promise<void>;
  revert: () => void;
  toast: (msg: string, kind?: ToastKind) => void;
  toasts: Toast[];
  theme: "dark" | "light";
  toggleTheme: () => void;
  lang: Lang;
  setLang: (l: Lang) => void;
  toggleLang: () => void;
  autoApply: boolean;
  toggleAutoApply: () => void;
  // Low-network / metered handling.
  dataSaver: boolean;                               // effective state (pref + detection)
  dataSaverPref: "auto" | "on" | "off";
  setDataSaverPref: (p: "auto" | "on" | "off") => void;
  online: boolean;
  effectiveType: string;                            // "4g" | "3g" | "2g" | "slow-2g" | ""
  pollMs: (baseMs: number) => number;               // stretched when data saver is on
}

function readNet() {
  const c: any =
    (typeof navigator !== "undefined" &&
      ((navigator as any).connection ||
        (navigator as any).mozConnection ||
        (navigator as any).webkitConnection)) || {};
  const et: string = c.effectiveType || "";
  return {
    online: typeof navigator === "undefined" ? true : navigator.onLine !== false,
    slow: !!c.saveData || et === "slow-2g" || et === "2g",
    et,
  };
}

const StoreCtx = createContext<Ctx>(null as any);
export const useStore = () => useContext(StoreCtx);

const clone = <T,>(o: T): T => JSON.parse(JSON.stringify(o));

export function Store({ children }: { children: React.ReactNode }) {
  const [meta, setMeta] = useState<Meta | null>(null);
  const [scopes, setScopes] = useState<Scope[]>([]);
  const [scope, setScopeState] = useState<string>("");
  const rev = useRef<string | undefined>(undefined); // disk version the draft is based on
  const loadSeq = useRef(0);
  const saving = useRef<Promise<void> | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [original, setOriginal] = useState<Settings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastId = useRef(0);

  const [theme, setTheme] = useState<"dark" | "light">(
    () => (localStorage.getItem("cc.theme") as any) || "dark"
  );
  const [lang, setLangState] = useState<Lang>(
    () => ((localStorage.getItem("cc.lang") as Lang) === "ar" ? "ar" : "en")
  );
  const [autoApply, setAutoApply] = useState<boolean>(
    () => (localStorage.getItem("cc.autoApply") ?? "1") === "1"
  );
  const autoTimer = useRef<number | null>(null);

  const [dataSaverPref, setDataSaverPref] = useState<"auto" | "on" | "off">(
    () => (localStorage.getItem("cc.dataSaver") as any) || "auto"
  );
  const [net, setNet] = useState(readNet);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try { localStorage.setItem("cc.theme", theme); } catch { /**/ }
  }, [theme]);
  useEffect(() => {
    document.documentElement.setAttribute("dir", lang === "ar" ? "rtl" : "ltr");
    document.documentElement.setAttribute("lang", lang);
    try { localStorage.setItem("cc.lang", lang); } catch { /**/ }
  }, [lang]);
  useEffect(() => {
    try { localStorage.setItem("cc.autoApply", autoApply ? "1" : "0"); } catch { /**/ }
  }, [autoApply]);
  useEffect(() => {
    try { localStorage.setItem("cc.dataSaver", dataSaverPref); } catch { /**/ }
  }, [dataSaverPref]);
  // React to the browser's connection + online/offline changes.
  useEffect(() => {
    const update = () => setNet(readNet());
    const c: any = (navigator as any).connection;
    if (c?.addEventListener) c.addEventListener("change", update);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      if (c?.removeEventListener) c.removeEventListener("change", update);
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  const dataSaver =
    dataSaverPref === "on" ||
    (dataSaverPref === "auto" && (net.slow || !net.online));
  const pollMs = useCallback(
    (baseMs: number) => (dataSaver ? Math.max(baseMs * 5, 20000) : baseMs),
    [dataSaver]
  );

  const toast = useCallback((msg: string, kind: ToastKind = "info") => {
    const id = ++toastId.current;
    setToasts((t) => [...t, { id, msg, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3800);
  }, []);

  const reload = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setError(null);
    await saving.current?.catch(() => {}); // never read a file mid-write
    try {
      const [m, sc, s] = await Promise.all([
        api.meta(),
        api.scopes(),
        api.getSettings(scope || undefined),
      ]);
      if (seq !== loadSeq.current) return; // a newer load (other file) won
      rev.current = s.rev;
      setMeta(m);
      setScopes(sc.scopes);
      setSettings(clone(s.data));
      setOriginal(clone(s.data));
    } catch (e: any) {
      if (seq === loadSeq.current) setError(e.message || String(e));
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [scope]);

  useEffect(() => { reload(); }, [reload]);

  const patch = useCallback((fn: (s: Settings) => void) => {
    setSettings((prev) => {
      if (!prev) return prev;
      const next = clone(prev);
      fn(next);
      return next;
    });
  }, []);

  const dirty = useMemo(
    () => JSON.stringify(settings) !== JSON.stringify(original),
    [settings, original]
  );

  const write = useCallback(async (silent: boolean) => {
    if (!settings || !original) return;
    const path = scope || undefined;
    try {
      let data = settings;
      let r;
      try {
        r = await api.saveSettings(data, path, rev.current);
      } catch (e) {
        if (!(e instanceof ApiError) || e.status !== 409) throw e;
        // Claude Code changed the file meanwhile: replay our edits on top of it
        const disk = await api.getSettings(path);
        const merged = merge3(original, settings, disk.data);
        if (!merged) {
          throw new Error(lang === "ar"
            ? "تغيّر الملف على القرص في الإعداد نفسه. أعِد التحميل ثم أعِد تعديلك."
            : "this setting was also changed on disk. Reload, then redo your edit.");
        }
        data = merged as Settings;
        r = await api.saveSettings(data, path, disk.rev);
      }
      rev.current = r.rev;
      setOriginal(clone(data));
      // keep anything typed while the request was in flight
      setSettings((cur) => (cur && data !== settings ? ((merge3(settings, cur, data) as Settings | null) ?? cur) : cur));
      if (!silent) toast("Saved " + (scope ? "project settings" : "settings") + (r.backup ? " · backup written" : ""), "ok");
    } catch (e: any) {
      toast("Save failed: " + (e.message || e), "err");
      throw e;
    }
  }, [settings, original, scope, toast, lang]);

  // One write at a time, or the second would conflict with the first.
  const latestWrite = useRef(write);
  latestWrite.current = write;
  const save = useCallback(async (silent = false) => {
    while (saving.current) await saving.current.catch(() => {});
    const p = latestWrite.current(silent);
    saving.current = p;
    try { await p; } finally { if (saving.current === p) saving.current = null; }
  }, []);

  // The draft belongs to one file: write or keep it before loading another,
  // so it can never be saved into the newly selected one.
  const setScope = useCallback(async (next: string) => {
    if (next === scope) return;
    if (dirty && !autoApply) {
      toast(lang === "ar" ? "احفظ تغييراتك أو تراجع عنها أولًا" : "Save or revert your changes first", "err");
      return;
    }
    if (autoTimer.current) window.clearTimeout(autoTimer.current);
    if (dirty) {
      try { await save(true); } catch { return; }
    }
    loadSeq.current++;
    setSettings(null);
    setOriginal(null);
    setScopeState(next);
  }, [scope, dirty, autoApply, save, toast, lang]);

  // Auto-apply: when enabled, persist the draft to disk 1s after the last edit.
  useEffect(() => {
    if (!autoApply || !dirty) return;
    if (autoTimer.current) window.clearTimeout(autoTimer.current);
    autoTimer.current = window.setTimeout(() => { save(true).catch(() => {}); }, 1000);
    return () => { if (autoTimer.current) window.clearTimeout(autoTimer.current); };
  }, [autoApply, dirty, settings, save]);

  const revert = useCallback(() => {
    if (original) setSettings(clone(original));
    toast("Reverted to last-saved", "info");
  }, [original, toast]);

  const value: Ctx = {
    meta, scopes, scope, setScope, settings, original, dirty, loading, error,
    patch, reload, save, revert, toast, toasts,
    theme, toggleTheme: () => setTheme((t) => (t === "dark" ? "light" : "dark")),
    lang, setLang: setLangState, toggleLang: () => setLangState((l) => (l === "ar" ? "en" : "ar")),
    autoApply, toggleAutoApply: () => setAutoApply((a) => !a),
    dataSaver, dataSaverPref, setDataSaverPref,
    online: net.online, effectiveType: net.et, pollMs,
  };

  return <StoreCtx.Provider value={value}>{children}</StoreCtx.Provider>;
}
