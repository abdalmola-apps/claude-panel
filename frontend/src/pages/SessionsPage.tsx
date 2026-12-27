import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import type { RunningProc, Session } from "../lib/types";
import { Card, Pager } from "../components/ui";
import { useStore } from "../lib/store";
import { useT } from "../lib/i18n";

const PAGE = 20;

function ago(sec: number): string {
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  return `${Math.floor(sec / 86400)}d ago`;
}
function uptime(sec: number): string {
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m`;
  return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;
}
function kb(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function SessionsPage() {
  const tr = useT();
  const { pollMs, dataSaver, toast } = useStore();
  const [sessions, setSessions] = useState<Session[]>([]);
  const [running, setRunning] = useState<RunningProc[]>([]);
  const [source, setSource] = useState<"agents" | "ps">("agents");
  const [total, setTotal] = useState(0);
  const [workingTotal, setWorkingTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [q, setQ] = useState("");
  const [auto, setAuto] = useState(!dataSaver);
  const [loading, setLoading] = useState(true);
  const [connLost, setConnLost] = useState(false);
  const timer = useRef<number | null>(null);

  const load = async (p = page) => {
    try {
      const r = await api.sessions(p * PAGE, PAGE);
      setSessions(r.sessions);
      setRunning(r.running);
      setSource(r.source);
      setTotal(r.total);
      setWorkingTotal(r.workingTotal);
      setConnLost(false);
    } catch { setConnLost(true); /* keep last */ }
    setLoading(false);
  };

  useEffect(() => { setLoading(true); load(page); /* eslint-disable-next-line */ }, [page]);
  useEffect(() => {
    if (timer.current) window.clearInterval(timer.current);
    if (auto) timer.current = window.setInterval(() => load(page), pollMs(7000));
    return () => { if (timer.current) window.clearInterval(timer.current); };
    // eslint-disable-next-line
  }, [auto, page, pollMs]);

  // a live interactive session is already open in a terminal: nothing to resume
  const resumeCommand = (s: Session): string | null =>
    s.bgId ? `claude attach ${s.bgId}` : s.live ? null : `claude --resume ${s.id}`;
  const copy = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      toast(tr("Copied: ", "تم النسخ: ") + cmd, "ok");
    } catch {
      toast(tr("Could not copy. Run: ", "تعذّر النسخ. نفّذ: ") + cmd, "err");
    }
  };

  const pageCount = Math.max(1, Math.ceil(total / PAGE));
  const t = q.trim().toLowerCase();
  // search filters the current page; clear paging intent is server-side otherwise
  const filtered = t
    ? sessions.filter((s) =>
        s.name.toLowerCase().includes(t) ||
        s.title.toLowerCase().includes(t) ||
        s.project.toLowerCase().includes(t) ||
        s.projectDir.toLowerCase().includes(t) ||
        s.id.toLowerCase().includes(t))
    : sessions;

  return (
    <div className="main-inner" style={{ maxWidth: 1080 }}>
      <div className="page-head">
        <h1>{tr("Sessions", "الجلسات")}</h1>
        <p>{tr("Claude Code sessions from", "جلسات Claude Code من")} <code className="mono">~/.claude/projects</code>. {total} {tr("total", "إجمالي")} · {workingTotal} {tr("active now", "نشِط الآن")} · {running.length} {tr("session(s) running", "جلسة/جلسات قيد التشغيل")}.</p>
      </div>

      {connLost && (
        <div className="warn"><span className="i">⚠</span> {tr("Connection lost — showing the last known state.", "انقطع الاتصال — تُعرض آخر حالة معروفة.")}</div>
      )}

      <div style={{ display: "flex", gap: 10, marginBottom: 14, alignItems: "center" }}>
        <input type="text" placeholder={tr("Search this page by name, prompt, project, or id…", "ابحث في هذه الصفحة بالاسم أو الموجّه أو المشروع أو المعرّف…")} value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 400 }} />
        <label style={{ display: "flex", alignItems: "center", gap: 6, color: "var(--text-2)", fontSize: 12, userSelect: "none", cursor: "pointer" }}>
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} style={{ width: "auto" }} /> {tr("auto-refresh", "تحديث تلقائي")}
        </label>
        <button className="btn ghost sm" onClick={() => load(page)}>⟳ {tr("Refresh", "تحديث")}</button>
      </div>

      {running.length > 0 && (
        <Card title={tr("Running now", "قيد التشغيل الآن")} sub={source === "agents"
          ? tr("reported by claude agents", "وفق ما يبلّغ عنه claude agents")
          : tr("from the process list: claude agents is unavailable, so names and status are missing", "من قائمة العمليات: الأمر claude agents غير متاح، لذا لا تتوفر الأسماء والحالة")}>
          {running.map((p) => (
            <div className="plug" key={p.key}>
              <div className="meta">
                <div className="nm">{p.name && <>{p.name} · </>}{p.pid !== null ? <>pid {p.pid} · </> : null}{p.kind === "background" && <>{tr("background", "في الخلفية")} · </>}{tr("up", "تشغيل")} {uptime(p.uptimeSec)}</div>
                <div className="src mono">{p.cwd || tr("(cwd unknown)", "(مسار العمل غير معروف)")}</div>
              </div>
              {p.status === "waiting"
                ? <span className="badge ask">{tr("needs input", "بانتظارك")}</span>
                : <span className="badge allow">● {tr("live", "نشِط")}</span>}
            </div>
          ))}
        </Card>
      )}

      <div className="card">
        <header><h2>{tr("Recent sessions", "الجلسات الأخيرة")}</h2><span className="sub">{tr("newest first", "الأحدث أولاً")}{t ? ` · ${filtered.length} ${tr("match on this page", "مطابقة في هذه الصفحة")}` : ""}</span></header>
        <div className="body" style={{ padding: 0 }}>
          {loading && <div className="loading">{tr("Loading…", "جارٍ التحميل…")}</div>}
          {!loading && filtered.length === 0 && <div className="empty-state">{tr("No sessions", "لا جلسات")}{t ? tr(" match your search on this page", " مطابقة لبحثك في هذه الصفحة") : ""}.</div>}
          {filtered.map((s) => (
            <div key={s.path} className="row" style={{ padding: "11px 16px", gap: 12, flexWrap: "wrap" }}>
              <div style={{ width: 100, flexShrink: 0, whiteSpace: "nowrap" }}>
                {s.working ? <span className="badge allow">● {tr("working", "يعمل")}</span>
                  : s.waiting ? <span className="badge ask">{tr("needs input", "بانتظارك")}</span>
                  : s.live ? <span className="badge ask">{tr("live", "نشِط")}</span>
                  : <span className="badge neutral">{tr("idle", "خامل")}</span>}
              </div>
              <div className="label" style={{ minWidth: 180 }}>
                <div className="t" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{s.name || s.title}</div>
                {s.name && s.name !== s.title && <div className="d" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{s.title}</div>}
                <div className="d mono" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {s.project} · <span style={{ opacity: 0.7 }}>{s.id.slice(0, 8)}</span>
                </div>
              </div>
              <div className="control" style={{ marginInlineStart: "auto", gap: 14, color: "var(--muted)", fontSize: 11.5, flexShrink: 0 }}>
                <span title={tr("events", "الأحداث")}>{s.events >= 0 ? `${s.events} ${tr("ev", "حدث")}` : kb(s.size)}</span>
                <span style={{ width: 66, textAlign: "end" }}>{ago(s.ageSec)}</span>
                <span style={{ minWidth: 104, textAlign: "end" }}>{(() => {
                  const cmd = resumeCommand(s);
                  return cmd && (
                    <button className="btn ghost sm" title={cmd} aria-label={`${s.bgId ? tr("Copy attach command", "نسخ أمر الاتصال بالجلسة") : tr("Copy resume command", "نسخ أمر الاستئناف")}: ${s.name || s.title}`} onClick={() => copy(cmd)}>
                      {s.bgId ? tr("Copy attach", "نسخ الاتصال") : tr("Copy resume", "نسخ الاستئناف")}
                    </button>
                  );
                })()}</span>
              </div>
            </div>
          ))}
        </div>
        <Pager page={page} pageCount={pageCount} onPage={setPage} total={total} unit={tr("sessions", "جلسات")} />
      </div>
    </div>
  );
}
