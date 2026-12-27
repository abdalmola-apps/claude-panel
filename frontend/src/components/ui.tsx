import React, { useEffect, useRef, useState } from "react";
import { useT } from "../lib/i18n";

const CONFIRM_SECONDS = 30;

export function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <button
      className="toggle"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      type="button"
    />
  );
}

export function Segmented<T extends string>({
  value, options, onChange, label,
}: {
  value: T;
  options: { value: T; label?: string; disabled?: boolean }[];
  onChange: (v: T) => void;
  label?: string;
}) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          className={value === o.value ? "on" : ""}
          disabled={o.disabled}
          onClick={() => onChange(o.value)}
        >
          {o.label ?? o.value}
        </button>
      ))}
    </div>
  );
}

export function Select({
  value, options, onChange, allowEmpty, label,
}: {
  value: string;
  options: string[];
  onChange: (v: string) => void;
  allowEmpty?: string;
  label?: string;
}) {
  const t = useT();
  return (
    <select className="input-sm" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {allowEmpty !== undefined && <option value="">{allowEmpty}</option>}
      {/* a value we don't list must still show, never look unset */}
      {value && !options.includes(value) && <option value={value}>{value} {t("(custom)", "(مخصّص)")}</option>}
      {options.map((o) => (
        <option key={o} value={o}>{o}</option>
      ))}
    </select>
  );
}

export function Row({
  title, desc, children,
}: {
  title: React.ReactNode;
  desc?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="row">
      <div className="label">
        <div className="t">{title}</div>
        {desc && <div className="d">{desc}</div>}
      </div>
      <div className="control">{children}</div>
    </div>
  );
}

export function Card({
  title, sub, right, children,
}: {
  title?: React.ReactNode;
  sub?: React.ReactNode;
  right?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="card">
      {(title || right) && (
        <header>
          {title && <h2>{title}</h2>}
          {sub && <span className="sub">{sub}</span>}
          {right && <div style={{ marginInlineStart: "auto" }}>{right}</div>}
        </header>
      )}
      <div className="body">{children}</div>
    </section>
  );
}

export function Chips({
  values, onRemove, suggestions, onAdd,
}: {
  values: string[];
  onRemove: (v: string) => void;
  suggestions?: string[];
  onAdd?: (v: string) => void;
}) {
  const t = useT();
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState("");
  const [custom, setCustom] = useState(false);
  const close = () => { setText(""); setCustom(false); setAdding(false); };
  const avail = (suggestions ?? []).filter((s) => !values.includes(s));
  return (
    <div className="chips">
      {values.map((v) => (
        <span className="chip" key={v}>
          <bdi dir="ltr">{v}</bdi>
          <button type="button" aria-label={`remove ${v}`} onClick={() => onRemove(v)}>×</button>
        </span>
      ))}
      {onAdd && !adding && (
        <button type="button" className="chip add" onClick={() => setAdding(true)}>+ {t("add", "إضافة")}</button>
      )}
      {onAdd && adding && (
        <span style={{ display: "inline-flex", gap: 4 }}>
          {avail.length > 0 && !custom ? (
            <select
              autoFocus
              className="input-sm"
              value=""
              onChange={(e) => {
                if (e.target.value === "__custom__") setCustom(true);
                else if (e.target.value) { onAdd(e.target.value); close(); }
              }}
              style={{ width: 160 }}
            >
              <option value="">{t("choose…", "اختر…")}</option>
              {avail.map((s) => <option key={s} value={s}>{s}</option>)}
              <option value="__custom__">{t("custom…", "مخصّص…")}</option>
            </select>
          ) : (
            <input
              autoFocus
              type="text"
              style={{ width: 160 }}
              value={text}
              placeholder={t("value + Enter", "القيمة + Enter")}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && text.trim()) { onAdd(text.trim()); close(); }
                if (e.key === "Escape") { e.stopPropagation(); close(); }
              }}
              onBlur={close}
            />
          )}
        </span>
      )}
    </div>
  );
}

export function Modal({
  title, children, onClose, footer, width = 440,
}: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
  footer?: React.ReactNode;
  width?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const focusables = () =>
      ref.current
        ? Array.from(
            ref.current.querySelectorAll<HTMLElement>(
              'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'
            )
          )
        : [];
    // respect an inner autoFocus; otherwise land focus on the first control
    if (ref.current && !ref.current.contains(document.activeElement)) focusables()[0]?.focus();
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") { onClose(); return; }
      if (e.key !== "Tab") return;
      const f = focusables();
      if (!f.length) return;
      const i = f.indexOf(document.activeElement as HTMLElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
    };
    window.addEventListener("keydown", h);
    return () => { window.removeEventListener("keydown", h); opener?.focus?.(); };
  }, [onClose]);
  return (
    <div className="cmdk-overlay" onMouseDown={onClose}>
      <div
        className="cmdk"
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        style={{ width, marginTop: "4vh" }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header style={{ padding: "13px 16px", borderBottom: "1px solid var(--border)", fontWeight: 600 }}>
          {title}
        </header>
        <div style={{ padding: 16 }}>{children}</div>
        {footer && (
          <div style={{ padding: 12, borderTop: "1px solid var(--border)", display: "flex", justifyContent: "flex-end", gap: 8 }}>
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

export function paginate<T>(items: T[], page: number, size: number): { slice: T[]; pageCount: number; page: number } {
  const pageCount = Math.max(1, Math.ceil(items.length / size));
  const p = Math.min(Math.max(0, page), pageCount - 1);
  return { slice: items.slice(p * size, p * size + size), pageCount, page: p };
}

export function Pager({
  page, pageCount, onPage, total, unit,
}: {
  page: number;
  pageCount: number;
  onPage: (p: number) => void;
  total?: number;
  unit?: string;
}) {
  const t = useT();
  if (pageCount <= 1 && !total) return null;
  return (
    <div className="pager">
      <button className="btn ghost sm" disabled={page <= 0} onClick={() => onPage(page - 1)}>‹ {t("Prev", "السابق")}</button>
      <span className="pginfo">
        {t("Page", "صفحة")} {page + 1} / {pageCount}{total !== undefined ? ` · ${total} ${unit ?? ""}` : ""}
      </span>
      <button className="btn ghost sm" disabled={page >= pageCount - 1} onClick={() => onPage(page + 1)}>{t("Next", "التالي")} ›</button>
    </div>
  );
}

function ConfirmDialog({
  msg, danger, onDone,
}: {
  msg: string;
  danger?: boolean;
  onDone: (v: boolean) => void;
}) {
  const t = useT();
  const [left, setLeft] = useState(CONFIRM_SECONDS);
  const done = useRef(false);
  const finish = (v: boolean) => { if (!done.current) { done.current = true; onDone(v); } };
  useEffect(() => {
    const id = window.setInterval(() => {
      setLeft((s) => {
        if (s <= 1) { window.clearInterval(id); finish(true); return 0; }
        return s - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <Modal
      title={t("Confirm", "تأكيد")}
      onClose={() => finish(false)}
      footer={
        <>
          <button className="btn ghost" onClick={() => finish(false)}>{t("Cancel", "إلغاء")}</button>
          <button className={danger ? "btn danger" : "btn primary"} onClick={() => finish(true)}>
            {t("Confirm", "تأكيد")} ({left}{t("s", "ث")})
          </button>
        </>
      }
    >
      <div style={{ fontSize: 13, lineHeight: 1.6 }}>{msg}</div>
      <div style={{ marginTop: 10, color: "var(--muted)", fontSize: 11.5 }}>
        {t("Auto-confirms in", "يُؤكَّد تلقائيًا خلال")} {left}{t("s", "ث")} {t("if you don’t choose.", "إن لم تختر.")}
      </div>
    </Modal>
  );
}

export function useConfirm() {
  const [state, setState] = useState<{ msg: string; danger?: boolean; resolve: (v: boolean) => void } | null>(null);
  const confirm = (msg: string, danger = false) =>
    new Promise<boolean>((resolve) => setState({ msg, danger, resolve }));
  const node = state ? (
    <ConfirmDialog
      msg={state.msg}
      danger={state.danger}
      onDone={(v) => { state.resolve(v); setState(null); }}
    />
  ) : null;
  return { confirm, node };
}
