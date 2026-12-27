import { useStore } from "../lib/store";
import { useT } from "../lib/i18n";

export interface NavDef { id: string; label: string; ico: string; count?: number; }

export function Sidebar({
  nav, active, onNav, open = false, onClose,
}: {
  nav: NavDef[];
  active: string;
  onNav: (id: string) => void;
  open?: boolean;
  onClose?: () => void;
}) {
  const { meta } = useStore();
  const t = useT();
  return (
    <>
      {open && <div className="sidebar-backdrop" onClick={onClose} />}
      <nav className={"sidebar" + (open ? " open" : "")} aria-label={t("Sections", "الأقسام")}>
      <div className="brand">
        <span className="logo">C</span>
        <div>
          {t("Claude Control", "لوحة تحكّم كلود")}
          <small>{meta?.claudeVersion || "…"}</small>
        </div>
      </div>
      {nav.map((n) => (
        <button
          type="button"
          key={n.id}
          className={"nav-item" + (active === n.id ? " active" : "")}
          aria-current={active === n.id ? "page" : undefined}
          onClick={() => { onNav(n.id); onClose?.(); }}
        >
          <span className="ico">{n.ico}</span>
          <span>{n.label}</span>
          {n.count !== undefined && <span className="count">{n.count}</span>}
        </button>
      ))}
      <div className="nav-sep" />
      <div style={{ padding: "4px 10px", color: "var(--muted)", fontSize: 11, lineHeight: 1.6 }}>
        {t("Writes", "يكتب في")} <code className="mono">~/.claude</code> {t("directly · every change is backed up first.", "مباشرةً · تُؤخذ نسخة احتياطية قبل كل تغيير.")}
      </div>
      <div className="nav-sep" />
      <div style={{ padding: "6px 10px 10px", fontSize: 11, color: "var(--muted)", lineHeight: 1.7 }}>
        {t("Powered by", "من تطوير")}{" "}
        <a
          href="https://github.com/abdalmola-apps/claude-panel"
          target="_blank"
          rel="noopener noreferrer"
          title="github.com/abdalmola-apps/claude-panel"
          style={{ color: "var(--accent)", textDecoration: "none", fontWeight: 600 }}
        >
          Abdalmola ↗
        </a>
      </div>
      </nav>
    </>
  );
}
