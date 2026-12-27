import { useMemo, useState } from "react";
import { useStore } from "../lib/store";
import { useT } from "../lib/i18n";
import { api } from "../lib/api";
import { Card, Modal, Row, Toggle } from "../components/ui";

type Fragment = Record<string, any[]>;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Handler type -> fields Claude Code requires for it. */
const HANDLER_FIELDS = new Map<unknown, string[]>([
  ["command", ["command"]],
  ["http", ["url"]],
  ["mcp_tool", ["server", "tool"]],
  ["prompt", ["prompt"]],
  ["agent", ["prompt"]],
]);

/** First structural problem in a hooks value, or null. Unknown event names are
 *  not a problem here: Claude Code skips them, and newer versions add events. */
function validateHooks(v: unknown, tr: (en: string, ar: string) => string): string | null {
  // isolate the JSON path so it keeps its order inside Arabic text
  const at = (path: string) => `\u2068${path}\u2069: `;
  if (!isObj(v)) return tr("Hooks must be a JSON object keyed by event name.", "يجب أن تكون المُشغّلات كائن JSON مفاتيحه أسماء الأحداث.");
  for (const [event, groups] of Object.entries(v)) {
    if (!Array.isArray(groups)) return at(event) + tr("must be an array of matcher groups.", "يجب أن يكون مصفوفة من مجموعات المُطابِقات.");
    for (const [i, g] of groups.entries()) {
      const gp = `${event}[${i}]`;
      if (!isObj(g)) return at(gp) + tr("must be an object.", "يجب أن يكون كائنًا.");
      if (g.matcher !== undefined && typeof g.matcher !== "string") return at(`${gp}.matcher`) + tr("must be a string.", "يجب أن يكون نصًّا.");
      if (!Array.isArray(g.hooks)) return at(`${gp}.hooks`) + tr("must be an array.", "يجب أن يكون مصفوفة.");
      for (const [j, h] of g.hooks.entries()) {
        const hp = `${gp}.hooks[${j}]`;
        if (!isObj(h)) return at(hp) + tr("must be an object.", "يجب أن يكون كائنًا.");
        const required = HANDLER_FIELDS.get(h.type);
        if (!required) return at(`${hp}.type`) + tr("must be one of: ", "يجب أن يكون أحد القيم: ") + `\u2068${[...HANDLER_FIELDS.keys()].join(", ")}\u2069`;
        for (const f of required) {
          const fv = h[f];
          if (typeof fv !== "string" || !fv.trim()) return at(`${hp}.${f}`) + tr("is required and must be a non-empty string.", "حقل مطلوب ويجب أن يكون نصًّا غير فارغ.");
        }
      }
    }
  }
  return null;
}

/** Deep-merge a hooks fragment into the current hooks object, appending to
 *  matcher arrays and skipping groups that are already present verbatim. */
function mergeHooks(current: Record<string, any> | undefined, frag: Fragment): { next: Fragment; added: number } {
  const next: Fragment = isObj(current) ? structuredClone(current) as Fragment : {};
  let added = 0;
  for (const [event, groups] of Object.entries(frag)) {
    const arr = Array.isArray(next[event]) ? next[event] : [];
    for (const g of groups) {
      const key = JSON.stringify(g);
      if (!arr.some((x) => JSON.stringify(x) === key)) { arr.push(g); added++; }
    }
    next[event] = arr;
  }
  return { next, added };
}

export function HooksPage() {
  const { settings, patch, toast, meta } = useStore();
  const tr = useT();
  const hooks = settings?.hooks ?? {};
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [shown, setShown] = useState<string | null>(null);

  // AI generation state
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [aiErr, setAiErr] = useState<string | null>(null);
  const [aiCmd, setAiCmd] = useState<string | null>(null);
  const [aiResult, setAiResult] = useState<{ hooks: Fragment | null; raw: string } | null>(null);

  // The `claude --version` probe fails (→ "unknown"/empty) when the CLI is absent.
  const cliMissing = !meta?.claudeVersion || meta.claudeVersion === "unknown";

  // Turn a backend failure reason into a clear, localised message (+ fix command).
  const reasonText = (reason: string, fallback: string): { msg: string; cmd?: string } => {
    switch (reason) {
      case "not_authenticated":
        return { msg: tr("The claude CLI isn’t signed in on this device. Sign in, then try again.", "لم يُسجَّل الدخول إلى claude على هذا الجهاز. سجّل الدخول ثم أعِد المحاولة."), cmd: "claude auth login" };
      case "not_installed":
        return { msg: tr("The claude CLI isn’t installed on this machine. Use the examples above, or install Claude Code.", "claude غير مُثبَّت على هذا الجهاز. استخدم الأمثلة في الأعلى أو ثبّت Claude Code.") };
      case "usage_limit":
        return { msg: tr("Claude is unavailable right now (usage or rate limit). Try again later.", "كلود غير متاح الآن (تجاوز حدّ الاستخدام أو معدّل الطلبات). أعِد المحاولة لاحقًا.") };
      case "timeout":
        return { msg: tr("The request timed out. Try again, or simplify it.", "انتهت مهلة الطلب. أعِد المحاولة أو بسّطه.") };
      case "parse_failed":
        return { msg: tr("claude ran but didn’t return a usable hook — see the raw output below, or rephrase.", "اشتغل claude لكنه لم يُعِد مُشغّلًا صالحًا — راجِع المخرجات الخام أدناه أو أعِد الصياغة.") };
      default:
        return { msg: fallback || tr("The claude CLI returned an error.", "أعاد claude خطأً.") };
    }
  };

  const summary = useMemo(() => {
    const out: { event: string; matcher: string; cmds: number; types: string }[] = [];
    for (const ev of Object.keys(hooks)) {
      const arr = Array.isArray(hooks[ev]) ? hooks[ev] : [];
      for (const g of arr) {
        // a hand-edited settings.json may hold malformed groups; they must not break the page
        if (!isObj(g)) continue;
        const hs: unknown[] = Array.isArray(g.hooks) ? g.hooks : [];
        out.push({ event: ev, matcher: String(g.matcher ?? "*"), cmds: hs.length, types: hs.map((h) => (isObj(h) ? String(h.type ?? "?") : "?")).join(", ") });
      }
    }
    return out;
  }, [hooks]);

  const t = q.trim().toLowerCase();
  const filtered = t ? summary.filter((h) => h.event.toLowerCase().includes(t) || h.matcher.toLowerCase().includes(t)) : summary;

  const insert = (frag: Fragment, name: string) => {
    const { next, added } = mergeHooks(settings?.hooks, frag);
    if (added === 0) { toast(tr(`“${name}” is already in your hooks`, `«${name}» موجود بالفعل في مُشغّلاتك`), "info"); return; }
    patch((s) => { s.hooks = next; });
    toast(tr(`Added “${name}” to the draft — Save to write`, `أُضيف «${name}» إلى المسودة — احفظ للكتابة`), "info");
  };

  const examples: { id: string; title: string; desc: string; events: string[]; fragment: Fragment }[] = [
    {
      id: "format-on-write",
      title: tr("Auto-format after writes", "تنسيق تلقائي بعد الكتابة"),
      desc: tr("Runs Prettier on every file Claude writes or edits. Prettier must be installed in the project Claude is running in; otherwise the hook does nothing.", "يشغّل Prettier على كل ملف يكتبه كلود أو يعدّله. يجب أن يكون Prettier مُثبَّتًا في المشروع الذي يعمل فيه كلود، وإلا فلن يفعل المُشغّل شيئًا."),
      events: ["PostToolUse"],
      fragment: {
        PostToolUse: [{
          matcher: "Write|Edit",
          hooks: [{ type: "command", command: `f=$(jq -r '.tool_input.file_path // empty'); [ -n "$f" ] && npx --no-install prettier --write --ignore-unknown "$f" >/dev/null 2>&1 || true` }],
        }],
      },
    },
    {
      id: "log-bash",
      title: tr("Log every bash command", "تسجيل كل أمر bash"),
      desc: tr("Appends each shell command to ~/.claude/bash-history.log.", "يضيف كل أمر صدفة إلى ~/.claude/bash-history.log."),
      events: ["PreToolUse"],
      fragment: {
        PreToolUse: [{
          matcher: "Bash",
          hooks: [{ type: "command", command: `jq -r '.tool_input.command' >> ~/.claude/bash-history.log` }],
        }],
      },
    },
    {
      id: "notify-stop",
      title: tr("Desktop notification when done", "إشعار على سطح المكتب عند الانتهاء"),
      desc: tr("Pops a notification when Claude finishes a turn.", "يُظهر إشعارًا عندما ينهي كلود دوره."),
      events: ["Stop"],
      fragment: {
        Stop: [{
          hooks: [{ type: "command", command: `notify-send "Claude Code" "Session finished" 2>/dev/null || true` }],
        }],
      },
    },
    {
      id: "notify-attention",
      title: tr("Notify when Claude needs you", "إشعار عندما يحتاج كلود إليك"),
      desc: tr("Fires only while you are not typing: about 6 s after a permission prompt and about 60 s after Claude finishes. With “Desktop notification when done” you get two notifications per idle turn; use the matcher permission_prompt alone to avoid that.", "يعمل فقط ما دمت لا تكتب: بعد نحو 6 ثوانٍ من طلب إذن، ونحو 60 ثانية من انتهاء كلود. مع «إشعار على سطح المكتب عند الانتهاء» يصلك إشعاران لكل دور خامل؛ استخدم المُطابِق permission_prompt وحده لتجنّب ذلك."),
      events: ["Notification"],
      fragment: {
        Notification: [{
          matcher: "permission_prompt|idle_prompt",
          hooks: [{ type: "command", command: `jq -r '.message // "Claude needs your attention"' | { read -r m; notify-send -- 'Claude Code' "$m"; } 2>/dev/null || true` }],
        }],
      },
    },
    {
      id: "test-on-edit",
      title: tr("Run tests after code edits", "تشغيل الاختبارات بعد تعديل الشيفرة"),
      desc: tr("Runs npm test in the background after each .ts/.tsx/.js/.jsx edit and reports failures to Claude. Only when package.json in the current directory has a test script. Each edit starts its own run.", "يشغّل npm test في الخلفية بعد كل تعديل على ملف ‎.ts/.tsx/.js/.jsx ويُبلغ كلود بالإخفاقات. يعمل فقط إذا كان package.json في المجلد الحالي يحتوي على سكربت test. كل تعديل يبدأ تشغيلًا مستقلًّا."),
      events: ["PostToolUse"],
      fragment: {
        PostToolUse: [{
          matcher: "Write|Edit",
          hooks: [{
            type: "command",
            asyncRewake: true,
            timeout: 300,
            command: `f=$(jq -r '.tool_input.file_path // empty'); case "$f" in *.ts|*.tsx|*.js|*.jsx) ;; *) exit 0;; esac; t=$(jq -r '.scripts.test // empty' package.json 2>/dev/null); case "$t" in ''|*'no test specified'*) exit 0;; esac; out=$(npm test --silent 2>&1) || { printf 'Tests failed after editing %s:\\n%s\\n' "$f" "$(printf '%s' "$out" | tail -n 40)" >&2; exit 2; }`,
          }],
        }],
      },
    },
    {
      id: "guard-secrets",
      title: tr("Block edits to secret files", "منع تعديل الملفات السرّية"),
      desc: tr("Blocks Write/Edit on .env files (including .env.example), keys and credential files. Shell commands can still change them; add deny rules or the sandbox for that.", "يمنع الكتابة/التعديل على ملفات ‎.env (بما فيها ‎.env.example) والمفاتيح وملفات الاعتماد. تبقى أوامر الصدفة قادرة على تغييرها؛ أضِف قواعد منع أو استخدم الصندوق الرملي لذلك."),
      events: ["PreToolUse"],
      fragment: {
        PreToolUse: [{
          matcher: "Write|Edit",
          hooks: [{
            type: "command",
            onFailure: "block",
            command: `f=$(jq -er '.tool_input.file_path // ""') || { echo "Blocked: cannot read hook input" >&2; exit 2; }; if printf '%s' "$f" | grep -qiE '(^|/)(\\.env(\\.[^/]*)?|[^/]*\\.(env|pem|key)|\\.?(credentials|secrets?)|[^/]*(credentials|secrets?)\\.(json|ya?ml|toml|ini|txt)|id_(rsa|ed25519|ecdsa))$'; then echo "Blocked: $f looks like a secret file" >&2; exit 2; fi`,
          }],
        }],
      },
    },
    {
      id: "session-branch",
      title: tr("Inject git branch at session start", "إدراج فرع git عند بدء الجلسة"),
      desc: tr("Tells Claude the current git branch when a session begins.", "يُعلم كلود بالفرع الحالي في git عند بدء الجلسة."),
      events: ["SessionStart"],
      fragment: {
        SessionStart: [{
          hooks: [{ type: "command", command: `printf '{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"Git branch: %s"}}' "$(git branch --show-current 2>/dev/null || echo none)"` }],
        }],
      },
    },
  ];

  const generate = async () => {
    const p = aiPrompt.trim();
    if (!p) return;
    setAiBusy(true); setAiErr(null); setAiCmd(null); setAiResult(null);
    try {
      const r = await api.generateHook(p);
      const invalid = r.ok && r.hooks ? validateHooks(r.hooks, tr) : null;
      if (invalid) {
        setAiErr(tr("Claude returned an invalid hook. ", "أعاد كلود مُشغّلًا غير صالح. ") + invalid);
        setAiResult({ hooks: null, raw: r.raw });
      } else if (r.ok && r.hooks) {
        setAiResult({ hooks: r.hooks, raw: r.raw });
      } else {
        const info = reasonText(r.reason, r.message);
        setAiErr(info.msg);
        setAiCmd(info.cmd ?? null);
        setAiResult(r.raw ? { hooks: null, raw: r.raw } : null);
      }
    } catch (e: any) {
      setAiErr(e.message || String(e));
    } finally {
      setAiBusy(false);
    }
  };

  return (
    <div className="main-inner">
      <div className="page-head">
        <h1>{tr("Hooks", "المُشغّلات (Hooks)")}</h1>
        <p>{tr("Commands Claude Code runs on lifecycle events (", "أوامر ينفّذها Claude Code عند أحداث دورة الحياة (")}{"PreToolUse, PostToolUse, Stop, SessionStart"}{tr("…). Insert an example below or generate one, then Save.", "…). أدرِج مثالًا من الأسفل أو ولِّد واحدًا، ثم احفظ.")}</p>
      </div>

      <div style={{ display: "flex", gap: 10, marginBottom: 12, alignItems: "center" }}>
        <input type="text" placeholder={tr("Search hooks by event or matcher…", "بحث في المُشغّلات حسب الحدث أو المُطابِق…")} value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 380 }} />
        <button className="btn sm" style={{ marginInlineStart: "auto" }} onClick={() => { setDraft(JSON.stringify(hooks, null, 2)); setErr(null); setOpen(true); }}>{tr("Edit raw JSON", "تحرير JSON الخام")}</button>
      </div>

      <Card title={tr("Configured hooks", "المُشغّلات المُعدّة")} sub={summary.length ? `${summary.length} ${tr("matcher group(s)", "مجموعة مُطابِقة")}` : tr("none", "لا شيء")}>
        <Row
          title={tr("Disable all hooks", "تعطيل كل المُشغّلات")}
          desc={tr("Turns hooks off without deleting them. Also disables the custom status line, the file suggestion command, mods you installed and /goal. A project’s settings.local.json can override it.", "يوقف المُشغّلات دون حذفها. يعطّل أيضًا سطر الحالة المخصّص وأمر اقتراح الملفات والتعديلات (mods) التي ثبّتَّها والأمر ‎/goal. يمكن لملف settings.local.json في المشروع تجاوز هذا الإعداد.")}
        >
          <Toggle
            on={settings?.disableAllHooks === true}
            label={tr("Disable all hooks", "تعطيل كل المُشغّلات")}
            onChange={(v) => patch((s) => { if (v) s.disableAllHooks = true; else delete s.disableAllHooks; })}
          />
        </Row>
        {settings?.disableAllHooks === true && (
          <div className="warn" style={{ marginTop: 10 }}><span className="i">⚠</span>{tr("All hooks are disabled. The hooks below are kept but do not run.", "كل المُشغّلات معطّلة. المُشغّلات أدناه محفوظة لكنها لا تعمل.")}</div>
        )}
        {summary.length === 0 && (
          <div className="empty-state" style={{ padding: 30 }}>
            {tr("No hooks configured yet. Insert one of the examples below.", "لا توجد مُشغّلات مُعدّة بعد. أدرِج أحد الأمثلة في الأسفل.")}
          </div>
        )}
        {filtered.map((h, i) => (
          <Row key={i} title={<span><b>{h.event}</b> &nbsp;<span className="mono" style={{ color: "var(--muted)" }}>{h.matcher}</span></span>} desc={`${h.cmds} ${tr("hook(s)", "مُشغِّل")}${h.types ? " · " + h.types : ""}`}>
            <span className="badge neutral">{h.event}</span>
          </Row>
        ))}
      </Card>

      <Card title={tr("Examples", "أمثلة")} sub={tr("one click adds it to your draft", "نقرة واحدة تضيفه إلى مسودتك")}>
        {examples.map((ex) => (
          <div key={ex.id} style={{ padding: "10px 0", borderBottom: "1px solid var(--border)" }}>
            <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}>{ex.title}</div>
                <div style={{ color: "var(--muted)", fontSize: 12, marginTop: 2 }}>{ex.desc}</div>
                <div style={{ display: "flex", gap: 6, marginTop: 6, flexWrap: "wrap" }}>
                  {ex.events.map((e) => <span key={e} className="badge neutral mono" style={{ fontSize: 10 }}>{e}</span>)}
                </div>
              </div>
              <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                <button className="btn ghost sm" onClick={() => setShown(shown === ex.id ? null : ex.id)}>{shown === ex.id ? tr("Hide", "إخفاء") : tr("JSON", "JSON")}</button>
                <button className="btn primary sm" onClick={() => insert(ex.fragment, ex.title)}>{tr("Insert", "إدراج")}</button>
              </div>
            </div>
            {shown === ex.id && (
              <pre className="mono" style={{ marginTop: 8, padding: 10, background: "var(--panel-2, rgba(127,127,127,.08))", borderRadius: 6, fontSize: 11, overflowX: "auto", direction: "ltr", textAlign: "left" }}>
                {JSON.stringify(ex.fragment, null, 2)}
              </pre>
            )}
          </div>
        ))}
      </Card>

      <Card title={tr("Generate with AI", "التوليد بالذكاء الاصطناعي")} sub={tr("describe what you want in plain words", "صِف ما تريد بكلمات واضحة")}>
        <div style={{ color: "var(--muted)", fontSize: 12, marginBottom: 8 }}>
          {tr("Runs the local ", "يشغّل ")}<code className="mono">claude</code>{tr(" CLI (must be installed and signed in) to draft a hook. It is only staged for your review — nothing runs until you Insert and Save.", " محليًّا (يجب أن يكون مُثبَّتًا ومُسجَّلًا دخولُه) لصياغة مُشغّل. يُسجَّل للمراجعة فقط — لا يُنفَّذ شيء حتى تُدرِجه وتحفظ.")}
        </div>
        {cliMissing && (
          <div className="warn" style={{ marginBottom: 8 }}><span className="i">⚠</span>{tr("The claude CLI isn’t detected on this machine. This generator needs it — use the ready-made examples above instead.", "لم يُعثر على claude على هذا الجهاز. يحتاجه هذا المولّد — استخدم الأمثلة الجاهزة في الأعلى بدلًا من ذلك.")}</div>
        )}
        <textarea
          rows={3}
          value={aiPrompt}
          disabled={cliMissing || aiBusy}
          placeholder={tr("e.g. run eslint --fix on every edited JS file", "مثال: شغّل eslint --fix على كل ملف JS مُعدَّل")}
          onChange={(e) => { setAiPrompt(e.target.value); setAiErr(null); setAiCmd(null); }}
          spellCheck={false}
        />
        <div style={{ display: "flex", gap: 8, marginTop: 8, alignItems: "center" }}>
          <button className="btn primary sm" disabled={cliMissing || aiBusy || !aiPrompt.trim()} onClick={generate}>
            {aiBusy ? tr("Generating…", "جارٍ التوليد…") : tr("Generate", "توليد")}
          </button>
          {aiBusy && <span style={{ color: "var(--muted)", fontSize: 12 }}>{tr("asking claude — this can take ~10–30s", "يسأل كلود — قد يستغرق نحو ١٠–٣٠ ثانية")}</span>}
        </div>

        {aiErr && <div className="warn" style={{ marginTop: 10 }}><span className="i">⚠</span>{aiErr}</div>}
        {aiCmd && (
          <pre className="mono" style={{ marginTop: 8, padding: "8px 10px", background: "var(--panel-2, rgba(127,127,127,.08))", borderRadius: 6, fontSize: 12, direction: "ltr", textAlign: "left" }}>{aiCmd}</pre>
        )}

        {aiResult?.hooks && (
          <div style={{ marginTop: 12 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
              <span style={{ fontWeight: 600, fontSize: 13 }}>{tr("Generated hook", "المُشغّل المُولَّد")}</span>
              <button className="btn primary sm" style={{ marginInlineStart: "auto" }} onClick={() => insert(aiResult.hooks as Fragment, tr("generated hook", "مُشغّل مُولَّد"))}>{tr("Insert", "إدراج")}</button>
            </div>
            <pre className="mono" style={{ padding: 10, background: "var(--panel-2, rgba(127,127,127,.08))", borderRadius: 6, fontSize: 11, overflowX: "auto", direction: "ltr", textAlign: "left" }}>
              {JSON.stringify(aiResult.hooks, null, 2)}
            </pre>
          </div>
        )}
        {aiResult && !aiResult.hooks && aiResult.raw && (
          <pre className="mono" style={{ marginTop: 10, padding: 10, background: "var(--panel-2, rgba(127,127,127,.08))", borderRadius: 6, fontSize: 11, overflowX: "auto", direction: "ltr", textAlign: "left", maxHeight: 220 }}>
            {aiResult.raw}
          </pre>
        )}
      </Card>

      {open && (
        <Modal
          title={tr("Edit hooks (raw JSON)", "تحرير المُشغّلات (JSON خام)")}
          width={640}
          onClose={() => setOpen(false)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setOpen(false)}>{tr("Cancel", "إلغاء")}</button>
              <button className="btn primary" onClick={() => {
                let parsed: unknown;
                try { parsed = JSON.parse(draft); }
                catch (e: any) { setErr(tr("Invalid JSON: ", "JSON غير صالح: ") + e.message); return; }
                const invalid = validateHooks(parsed, tr);
                if (invalid) { setErr(invalid); return; }
                const next = parsed as Fragment;
                const known = meta?.hookEvents;
                const unknown = known ? Object.keys(next).filter((ev) => !known.includes(ev)) : [];
                patch((s) => { s.hooks = next; });
                toast(tr("Hooks applied to draft — Save to write", "طُبِّقت المُشغّلات على المسودة — احفظ للكتابة"), "info");
                if (unknown.length) toast(tr("Unknown event, Claude Code may skip it: ", "حدث غير معروف، قد يتجاهله Claude Code: ") + unknown.join(", "), "info");
                setOpen(false);
              }}>{tr("Apply to draft", "تطبيق على المسودة")}</button>
            </>
          }
        >
          <textarea rows={18} dir="ltr" aria-label={tr("Hooks JSON", "JSON المُشغّلات")} value={draft} spellCheck={false} onChange={(e) => { setDraft(e.target.value); setErr(null); }} />
          {err && <div className="warn" role="alert" style={{ marginTop: 8 }}><span className="i">⚠</span>{err}</div>}
        </Modal>
      )}
    </div>
  );
}
