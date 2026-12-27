"""
Claude Control — local config control-plane for Claude Code.

Reads and writes the REAL ~/.claude files:
  - settings.json          (full object round-tripped; nothing dropped)
  - agents/*.md            (YAML frontmatter + markdown body)
  - projects/*/memory/*    (MEMORY.md index + entry files)

Safety model:
  - Binds to 127.0.0.1 only (see run.sh / uvicorn invocation).
  - Every write is JSON/format validated BEFORE it touches disk.
  - Every overwrite is preceded by a timestamped backup in
    ~/.claude/.claude-control-backups/.
  - All write paths are jailed under ~/.claude — traversal is rejected.
  - Writes happen only on explicit Save from the UI, never implicitly.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
from datetime import datetime
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import Body, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

HOME = Path.home()
CLAUDE_DIR = HOME / ".claude"
SETTINGS = CLAUDE_DIR / "settings.json"
AGENTS_DIR = CLAUDE_DIR / "agents"
PROJECTS_DIR = CLAUDE_DIR / "projects"
BACKUP_DIR = CLAUDE_DIR / ".claude-control-backups"

NAME_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")

# Hook events (Claude Code 2.1.358) -> documented matcher values. None = the event
# takes no matcher (one is silently ignored); () = free-form (tool, agent, MCP
# server, model or file names).
_HOOK_EVENT_MATCHERS: dict[str, tuple[str, ...] | None] = {
    "SessionStart": ("startup", "resume", "clear", "compact", "fork"),
    "Setup": ("init", "maintenance"),
    "UserPromptSubmit": None,
    "UserPromptExpansion": (),
    "PreSkillShellCommand": ("Bash", "PowerShell"),
    "PreToolUse": (),
    "PermissionRequest": (),
    "PermissionDenied": (),
    "PostToolUse": (),
    "PostToolUseFailure": (),
    "PostToolBatch": None,
    "Notification": (
        "permission_prompt", "idle_prompt", "auth_success", "auth_storage_failure",
        "elicitation_dialog", "elicitation_url_dialog", "elicitation_complete",
        "elicitation_response", "agent_needs_input", "agent_completed",
        "quota_auto_resume_fired", "quota_auto_resume_stale",
        "quota_auto_resume_disabled", "plugin_notification",
    ),
    "MessageDisplay": None,
    "SubagentStart": (),
    "SubagentStop": (),
    "TaskCreated": None,
    "TaskCompleted": None,
    "Stop": None,
    "StopFailure": (
        "rate_limit", "authentication_failed", "oauth_org_not_allowed", "account_on_hold",
        "billing_error", "invalid_request", "model_not_found", "server_error",
        "max_output_tokens", "cloud_credential_error", "unknown",
    ),
    "Interrupt": ("user", "session", "system"),
    "TeammateIdle": None,
    "InstructionsLoaded": ("session_start", "nested_traversal", "path_glob_match", "include", "compact"),
    "ConfigChange": ("user_settings", "project_settings", "local_settings", "policy_settings", "skills"),
    "CwdChanged": None,
    "DirectoryAdded": ("slash_command", "register_repo_root"),
    "FileChanged": (),
    "WorktreeCreate": None,
    "WorktreeRemove": None,
    "PreCompact": ("manual", "auto"),
    "PostCompact": ("manual", "auto"),
    "PreModelSwitch": (),
    "PostModelSwitch": (),
    "Elicitation": (),
    "ElicitationResult": (),
    "SessionEnd": ("clear", "resume", "logout", "prompt_input_exit", "other"),
}
_HOOK_EVENTS = tuple(_HOOK_EVENT_MATCHERS)

app = FastAPI(title="Claude Control", version="1.0.0")

# --- loopback-only access control ----------------------------------------- #
# The panel reads and writes your real ~/.claude config and can spawn the
# `claude` CLI, so it must never be driven from another origin. Binding to
# 127.0.0.1 stops other machines but NOT a web page you have open, so we also:
#   * pin CORS to the panel's own loopback origins,
#   * reject any request whose Host header is not loopback (anti-DNS-rebinding),
#   * reject state-changing requests that carry a foreign Origin (CSRF).
# Override the allowed origins with CLAUDE_CONTROL_ALLOWED_ORIGINS (comma-sep).
def _loopback_origins() -> set[str]:
    raw = os.environ.get("CLAUDE_CONTROL_ALLOWED_ORIGINS", "").strip()
    if raw:
        return {o.strip() for o in raw.split(",") if o.strip()}
    out: set[str] = set()
    for host in ("127.0.0.1", "localhost", "[::1]"):
        for port in ("8787", "5173", "5174"):
            out.add(f"http://{host}:{port}")
    return out


_ALLOWED_ORIGINS = _loopback_origins()
_ALLOWED_HOSTS = {"127.0.0.1", "localhost", "::1", "[::1]"}

app.add_middleware(
    CORSMiddleware,
    allow_origins=sorted(_ALLOWED_ORIGINS),
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def _loopback_guard(request: Request, call_next):
    host = request.headers.get("host") or ""
    hostname = host.rsplit(":", 1)[0] if host else ""
    if hostname and hostname not in _ALLOWED_HOSTS:
        return JSONResponse({"detail": "refused: non-loopback Host header"}, status_code=403)
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        origin = request.headers.get("origin")
        if origin and origin not in _ALLOWED_ORIGINS:
            return JSONResponse({"detail": "refused: cross-origin request"}, status_code=403)
    return await call_next(request)


# --------------------------------------------------------------------------- #
# helpers
# --------------------------------------------------------------------------- #
def _jail(path: Path) -> Path:
    """Resolve and ensure the path stays under ~/.claude."""
    p = path.resolve()
    if CLAUDE_DIR.resolve() not in p.parents and p != CLAUDE_DIR.resolve():
        raise HTTPException(400, f"refused: path escapes {CLAUDE_DIR}")
    return p


def _backup(path: Path) -> str | None:
    if not path.exists():
        return None
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    ts = datetime.now().strftime("%Y%m%d-%H%M%S-%f")[:-3]
    # prefix the owning project/user folder so per-scope backups don't collide
    prefix = ""
    if ".claude" in path.parts:
        i = path.parts.index(".claude")
        prefix = f"{path.parts[i - 1] if i > 0 else 'root'}__"
    dest = BACKUP_DIR / f"{prefix}{path.name}.{ts}.bak"
    shutil.copy2(path, dest)
    return str(dest)


def _atomic_write(path: Path, text: str) -> None:
    """Write text so a reader always sees either the old or the new COMPLETE
    file — never a half-written one. Writes to a temp file in the same
    directory, fsyncs, then os.replace (atomic on the same filesystem)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=f".{path.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except Exception:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def _settings_scope_ok(p: Path) -> Path:
    """Allow only <...>/.claude/settings.json|settings.local.json under HOME."""
    rp = p.resolve()
    if HOME.resolve() not in rp.parents:
        raise HTTPException(400, "refused: settings path is outside your home directory")
    if rp.name not in ("settings.json", "settings.local.json"):
        raise HTTPException(400, "refused: not a settings.json / settings.local.json file")
    if rp.parent.name != ".claude":
        raise HTTPException(400, "refused: file is not inside a .claude directory")
    return rp


_FM_KEY = re.compile(r"^([^\s#\-][^:]*?)\s*:(.*)$")
_FM_BLOCK_SCALAR = re.compile(r"^([>|])(?:([1-9])[+-]?|[+-]([1-9])?)?\s*(?:#.*)?$")
_FM_DQ = re.compile(r'^"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$', re.DOTALL)
_FM_SQ = re.compile(r"^'((?:[^']|'')*)'\s*(?:#.*)?$", re.DOTALL)
_FM_ESCAPES = {"n": "\n", "t": "\t", "r": "\r", "0": "\0", "a": "\a", "b": "\b",
               "e": "\x1b", "f": "\f", "v": "\v", "N": "\x85", "_": "\xa0",
               "L": "\u2028", "P": "\u2029"}


def _split_frontmatter(text: str) -> tuple[str, str, str] | None:
    """(opening `---` line, raw frontmatter lines, closing `---` line + body).
    Joining the three gives back the text exactly. None without frontmatter."""
    m = re.match(r"\A(---[ \t]*\n)(.*?)(^---[ \t]*(?:\n.*)?)\Z", text, re.DOTALL | re.MULTILINE)
    return (m.group(1), m.group(2), m.group(3)) if m else None


def _fm_blocks(raw: str) -> list[tuple[str | None, list[str]]]:
    """Group raw frontmatter lines by top-level key. Everything that is not a
    new key (indented, `- item`, blank, comment) belongs to the block above it."""
    blocks: list[tuple[str | None, list[str]]] = []
    for line in raw.removesuffix("\n").split("\n") if raw else []:
        m = _FM_KEY.match(line)
        if m:
            blocks.append((m.group(1).strip("\"'"), [line]))
        elif blocks:
            blocks[-1][1].append(line)
        else:
            blocks.append((None, [line]))
    return blocks


def _fm_unquote(s: str) -> str:
    s = s.strip()
    m = _FM_DQ.match(s)
    if m:
        def esc(e: re.Match[str]) -> str:
            x = e.group(1)
            return chr(int(x[1:], 16)) if len(x) > 1 else _FM_ESCAPES.get(x, x)
        try:
            out = re.sub(r"\\(x[0-9A-Fa-f]{2}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}|.)", esc, m.group(1), flags=re.DOTALL)
        except (ValueError, OverflowError):
            return s
        # join \ud83d\ude00 style pairs; a lone surrogate cannot be sent as UTF-8
        return out.encode("utf-16", "surrogatepass").decode("utf-16", "replace")
    m = _FM_SQ.match(s)
    return m.group(1).replace("''", "'") if m else s


def _fm_fold(lines: list[str]) -> str:
    """YAML folding: a line break is a space, n blank lines are n line breaks."""
    out, blanks, prev = "", 0, ""
    for ln in lines:
        if not ln.strip():
            blanks += 1
            continue
        if out:
            kept = ln[0] in " \t" or prev[0] in " \t"  # more-indented lines keep their breaks
            out += "\n" * (blanks + kept) or " "
        out, blanks, prev = out + ln, 0, ln
    return out


def _fm_value(first: str, rest: list[str]) -> str | list[str] | dict[str, str]:
    first = first.strip()
    m = _FM_BLOCK_SCALAR.match(first)
    if m:
        digit = m.group(2) or m.group(3)
        lines: list[str] = []
        indent = int(digit) if digit else 0
        for ln in rest:
            if ln.strip():
                indent = indent or len(ln) - len(ln.lstrip(" "))
                if not indent or ln[:indent].strip(" "):
                    break
            lines.append(ln[indent:])
        return (_fm_fold(lines) if m.group(1) == ">" else "\n".join(lines)).rstrip()
    if not first or first.startswith("#"):
        kids = [ln for ln in rest if ln.strip() and not ln.lstrip().startswith("#")]
        if not kids:
            return {}
        head = kids[0].strip()
        indent = len(kids[0]) - len(kids[0].lstrip())
        if head.startswith("- ") or head == "-":
            return [_fm_unquote(ln.strip()[2:]) for ln in kids
                    if ln.strip().startswith("- ") and len(ln) - len(ln.lstrip()) == indent]
        kids = [ln for ln in kids if ln[0] in " \t"]
        if not kids:
            return {}
        head = kids[0].strip()
        if re.match(r"""(?:"[^"]*"|'[^']*'|[^"'][^:]*):(?:\s|$)""", head):
            nested: dict[str, str] = {}
            for ln in kids:
                k, sep, v = ln.strip().partition(":")
                if sep and not k.startswith("- "):
                    nested[k.strip()] = _fm_unquote(v)
            return nested
        first = ""
    # plain or quoted scalar, possibly continued on indented lines
    more = [ln.strip() for ln in rest if not ln.strip() or ln[0] in " \t"]
    return _fm_unquote(_fm_fold([first, *more] if first else more))


def _parse_frontmatter(text: str) -> tuple[dict, str]:
    """Return (frontmatter dict, body). Tolerant reader for the YAML used by
    agent, skill and memory files. Values are strings (plain, quoted, folded or
    literal), lists of strings (`- item` lines, indented or not) or a flat dict
    of nested `key: value` lines. An empty value gives an empty dict. It is for
    display only: saving an agent keeps the raw lines (see _update_agent_text)."""
    parts = _split_frontmatter(text)
    if parts is None:
        return {}, text
    fm: dict = {}
    for key, lines in _fm_blocks(parts[1]):
        if key is not None:
            m = _FM_KEY.match(lines[0])
            fm[key] = _fm_value(m.group(2) if m else "", lines[1:])
    return fm, parts[2].partition("\n")[2]


# frontmatter keys the panel edits, in the order a new file gets them
_AGENT_FM_KEYS = ("name", "description", "tools", "disallowedTools", "model", "maxTurns",
                  "effort", "permissionMode", "skills", "memory", "isolation", "background", "color")
_AGENT_LIST_KEYS = ("tools", "disallowedTools", "skills")
_AGENT_ENUMS = {
    "permissionMode": ("default", "acceptEdits", "auto", "dontAsk", "bypassPermissions", "plan", "manual"),
    "memory": ("user", "project", "local"),
    "isolation": ("worktree",),
    "color": ("red", "blue", "green", "yellow", "purple", "orange", "pink", "cyan"),
}


def _fm_list(val: object) -> list[str]:
    """Items of a list field written as a YAML list, `[a, b]` or `a, b`.
    A comma inside parentheses is part of the item: Agent(a, b)."""
    if isinstance(val, list):
        return [x for x in (_fm_unquote(re.sub(r"\s#.*$", "", str(v))) for v in val) if x]
    if not isinstance(val, str):
        return []
    s = re.sub(r"\s#.*$", "", val).strip()
    if s.startswith("[") and s.endswith("]"):
        s = s[1:-1]
    items = re.findall(r"(?:\([^)]*\)|[^,])+", s)
    return [x for x in (_fm_unquote(i) for i in items) if x]


def _agent_fields(fm: dict, body: str) -> dict:
    # stripped like the submitted values, so padding alone never counts as an edit
    def text(key: str) -> str:
        v = fm.get(key)
        return v.strip() if isinstance(v, str) else ""

    def word(key: str) -> str:  # one-word values: a trailing comment is not part of them
        return re.sub(r"\s#.*$", "", text(key)).strip()

    return {
        "name": word("name"),
        "description": text("description"),
        **{k: _fm_list(fm.get(k)) for k in _AGENT_LIST_KEYS},
        **{k: word(k) for k in ("model", "maxTurns", "effort", "permissionMode", "memory", "isolation", "color")},
        "background": word("background").lower() == "true",
        "body": body.strip(),
    }


def _parse_agent(path: Path) -> dict:
    fm, body = _parse_frontmatter(path.read_text(encoding="utf-8"))
    return {
        **_agent_fields(fm, body),
        # keys the panel has no control for; a save leaves their lines untouched
        "otherKeys": [k for k in fm if k not in _AGENT_FM_KEYS],
        "path": str(path),
        "source": "user",
    }


def _fm_scalar(v: str) -> str:
    """Plain when YAML reads it back as the same string, else double-quoted."""
    if (v[:1] in tuple("\"'[]{}>|*&!%@`#,?-:") or re.search(r"[\x00-\x1f\x7f-\x9f\u2028\u2029]|\s#|:\s|:$", v)
            or re.fullmatch(r"(?i)true|false|null|~|[-+.\d][\d.e_:+-]*", v)):
        return json.dumps(v, ensure_ascii=False)
    return v


def _fm_field(key: str, val: str | bool | list[str], as_list: bool) -> str | None:
    """Frontmatter line(s) for one field, or None when it is unset."""
    if not val:
        return None
    if isinstance(val, bool):
        return f"{key}: true"
    if isinstance(val, list):
        if as_list:
            return "\n".join([f"{key}:", *(f"  - {_fm_scalar(v)}" for v in val)])
        return f"{key}: {_fm_scalar(', '.join(val))}"
    return f"{key}: {val if key == 'maxTurns' else _fm_scalar(val)}"


def _update_agent_text(text: str, new: dict) -> str:
    """Apply the edited fields to an agent file. Only the lines of a field whose
    value changed are rewritten; every other line is kept byte for byte."""
    parts = _split_frontmatter(text)
    if parts is None:
        raise HTTPException(400, "this file has no frontmatter, so it is not an agent")
    head, raw, rest = parts
    fm, old_body = _parse_frontmatter(text)
    old = _agent_fields(fm, old_body)
    changed: dict[str, str | None] = {
        k: _fm_field(k, new[k], k == "skills" or isinstance(fm.get(k), list))
        for k in _AGENT_FM_KEYS if k in new and new[k] != old[k]
    }
    out: list[str] = []
    written: set[str] = set()
    for key, lines in _fm_blocks(raw):
        if key is None or key not in changed:
            out += lines
            continue
        val = changed[key]
        if val is not None and key not in written:
            out.append(val)
        written.add(key)
        # comments and blank lines after a field are not part of it
        end = len(lines)
        while end > 1 and (not lines[end - 1].strip() or lines[end - 1].startswith("#")):
            end -= 1
        out += lines[end:]
    out += [v for k, v in changed.items() if v is not None and k not in written]
    if "body" in new and new["body"] != old["body"]:
        close = rest.partition("\n")[0]
        lead = old_body[:len(old_body) - len(old_body.lstrip())] if old["body"] else ""
        rest = f"{close}\n{lead}{new['body']}\n"
    return head + "".join(ln + "\n" for ln in out) + rest


def _parse_memory_entry(path: Path) -> dict:
    fm, body = _parse_frontmatter(path.read_text(encoding="utf-8"))
    meta = fm.get("metadata") if isinstance(fm.get("metadata"), dict) else {}
    return {
        "file": path.name,
        "name": fm.get("name", path.stem),
        "description": fm.get("description", ""),
        "type": (meta or {}).get("type", ""),
        "body": body.strip(),
        "path": str(path),
    }


# --------------------------------------------------------------------------- #
# meta
# --------------------------------------------------------------------------- #
@app.get("/api/meta")
def meta():
    try:
        ver = subprocess.run(
            ["claude", "--version"], capture_output=True, text=True, timeout=5
        ).stdout.strip()
    except Exception:
        ver = "unknown"
    return {
        "claudeVersion": ver,
        "models": [
            "fable", "opus", "sonnet", "haiku",
            "claude-fable-5-2", "claude-opus-5-6", "claude-opus-5-5",
            "claude-sonnet-5-6", "claude-sonnet-5-5", "claude-haiku-5-5",
        ],
        # aliases that only make sense for the main session, not for agents
        "sessionModels": ["opusplan", "best"],
        # current models that take a per-model effort under modelSettings
        "currentModels": ["claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5", "claude-fable-5-2"],
        "efforts": ["low", "medium", "high", "xhigh", "max"],
        # "max" is valid for agents and env vars but not for settings.json
        "settingsEfforts": ["low", "medium", "high", "xhigh"],
        "modes": ["default", "acceptEdits", "plan", "auto", "dontAsk", "bypassPermissions"],
        "toolNames": [
            "Read", "Edit", "Write", "Grep", "Glob", "Bash", "WebSearch",
            "WebFetch", "ToolSearch", "Agent", "SendMessage", "NotebookEdit",
            "Skill", "LSP", "Monitor", "TaskStop", "Artifact", "PowerShell",
            "EnterWorktree", "ExitWorktree",
        ],
        "hookEvents": list(_HOOK_EVENTS),
        "hookMatchers": _HOOK_EVENT_MATCHERS,
        "paths": {
            "settings": str(SETTINGS),
            "agents": str(AGENTS_DIR),
            "backups": str(BACKUP_DIR),
            "projects": str(PROJECTS_DIR),
            "home": str(HOME),
        },
    }


# --------------------------------------------------------------------------- #
# system / machine-aware recommendations
# --------------------------------------------------------------------------- #
def _cpu_counts() -> tuple[int, int]:
    """(logical, physical) CPU counts. Physical derived from unique
    (physical id, core id) pairs in /proc/cpuinfo; falls back to logical."""
    logical = os.cpu_count() or 1
    physical = logical
    try:
        pairs: set[tuple[str, str]] = set()
        cur_phys = "0"
        for line in Path("/proc/cpuinfo").read_text().splitlines():
            if ":" not in line:
                continue
            k, v = (x.strip() for x in line.split(":", 1))
            if k == "physical id":
                cur_phys = v
            elif k == "core id":
                pairs.add((cur_phys, v))
        if pairs:
            physical = len(pairs)
    except Exception:
        pass
    return logical, physical


def _mem_gb() -> tuple[float, float]:
    """(total, available) RAM in GB from /proc/meminfo."""
    tot = avail = 0.0
    try:
        for line in Path("/proc/meminfo").read_text().splitlines():
            if line.startswith("MemTotal:"):
                tot = int(line.split()[1]) / 1024 / 1024
            elif line.startswith("MemAvailable:"):
                avail = int(line.split()[1]) / 1024 / 1024
    except Exception:
        pass
    return tot, avail


def _cpu_model() -> str:
    try:
        for line in Path("/proc/cpuinfo").read_text().splitlines():
            if line.lower().startswith("model name"):
                return line.split(":", 1)[1].strip()
    except Exception:
        pass
    return "unknown"


def _clamp(x: int, lo: int, hi: int) -> int:
    return max(lo, min(hi, x))


@app.get("/api/system")
def system_info():
    """Detected hardware + machine-aware recommended concurrency knobs.

    These knobs gate LOCAL orchestration (the Node coordinator + any tools the
    agents run); the model itself runs in Anthropic's cloud, so specs don't
    drive model choice — only how many agents run in parallel.
    """
    logical, physical = _cpu_counts()
    tot, avail = _mem_gb()
    load1 = 0.0
    try:
        load1 = os.getloadavg()[0]
    except Exception:
        pass

    # Workflow agents: leave ~2 logical cores for the main loop + OS, cap at the
    # platform ceiling of 16, and keep ~2 GB RAM of headroom per concurrent agent.
    wf_cpu = _clamp(logical - 2, 2, 16)
    wf_ram = _clamp(int(tot // 2) if tot else 16, 2, 16)
    workflow = min(wf_cpu, wf_ram)

    # Session-wide Agent-tool cap: ~1.5 GB/agent and 2x logical cores, never above
    # Claude Code's own default (v2.1.349+: 64, or 32 with 4 GB of memory or less).
    default_sub = 32 if 0 < tot <= 4 else 64
    sub_cpu = _clamp(logical * 2, 4, default_sub)
    sub_ram = _clamp(int(tot // 1.5) if tot else default_sub, 4, default_sub)
    subagents = min(sub_cpu, sub_ram)

    # The Bash sandbox needs both on Linux; None where it has no such dependency.
    sandbox_deps = (
        {name: shutil.which(name) is not None for name in ("bwrap", "socat")}
        if os.uname().sysname == "Linux" else None
    )

    return {
        "cpu": {"logical": logical, "physical": physical, "model": _cpu_model()},
        "mem": {"totalGB": round(tot, 1), "availGB": round(avail, 1)},
        "load1": round(load1, 2),
        "recommended": {
            "CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS": workflow,
            "CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS": subagents,
        },
        # Raw numbers so the UI can build a localized rationale (no prose here).
        "detail": {
            "logical": logical,
            "totalGB": round(tot, 1),
            "wfCpu": wf_cpu, "wfRam": wf_ram,
            "subCpu": sub_cpu, "subRam": int(tot // 1.5) if tot else default_sub,
            "subDefault": default_sub,
        },
        "sandboxDeps": sandbox_deps,
    }


# --------------------------------------------------------------------------- #
# settings.json
# --------------------------------------------------------------------------- #
def _project_roots() -> list[Path]:
    """Directories to scan for projects (any dir with a .claude dir or a git
    repo). Override with CLAUDE_CONTROL_PROJECT_ROOTS — an os.pathsep-separated
    list of absolute paths. Default: common dev-folder names under $HOME that
    actually exist, falling back to $HOME itself."""
    raw = os.environ.get("CLAUDE_CONTROL_PROJECT_ROOTS", "").strip()
    if raw:
        roots = [Path(p).expanduser() for p in raw.split(os.pathsep) if p.strip()]
        return [p for p in roots if p.is_dir()] or [HOME]
    candidates = [
        HOME / "Desktop", HOME / "Documents", HOME / "Projects", HOME / "projects",
        HOME / "Development", HOME / "dev", HOME / "Code", HOME / "code",
        HOME / "src", HOME / "git", HOME / "repos", HOME / "workspace",
        HOME / "PycharmProjects", HOME / "IdeaProjects",
    ]
    found = [p for p in candidates if p.is_dir()]
    return found or [HOME]


_SCOPE_ROOTS = _project_roots()
# Longest path first so _short() strips the most specific matching root.
_SCOPE_BASES = [str(p) + "/" for p in sorted(_SCOPE_ROOTS, key=lambda p: -len(str(p)))] + [str(HOME) + "/"]


def _short(projdir: Path) -> str:
    s = str(projdir)
    for b in _SCOPE_BASES:
        if s.startswith(b):
            return s[len(b):]
    return projdir.name


def _discover_claude_dirs() -> set[Path]:
    out: set[Path] = set()
    for root in _SCOPE_ROOTS:
        if not root.exists():
            continue
        for depth in range(1, 5):
            for d in root.glob("/".join(["*"] * depth) + "/.claude"):
                if d.is_dir() and d.resolve() != CLAUDE_DIR.resolve():
                    out.add(d)
    return out


def _discover_project_dirs() -> set[Path]:
    """Any project = a dir with a .claude dir OR a git repo, under the roots."""
    projs: set[Path] = {d.parent for d in _discover_claude_dirs()}
    for root in _SCOPE_ROOTS:
        if not root.exists():
            continue
        for depth in range(1, 4):
            for g in root.glob("/".join(["*"] * depth) + "/.git"):
                if g.exists():
                    projs.add(g.parent)
    return projs


@app.get("/api/scopes")
def list_scopes():
    """Global user settings + every project .claude/settings(.local).json."""
    scopes = [{
        "id": str(SETTINGS), "path": str(SETTINGS), "label": "Global (user)",
        "kind": "user", "project": "", "exists": SETTINGS.exists(),
    }]
    rows = []
    for pd in _discover_project_dirs():
        d = pd / ".claude"
        proj = _short(pd)
        sj, sl = d / "settings.json", d / "settings.local.json"
        if sj.exists():
            rows.append({"id": str(sj), "path": str(sj), "label": f"{proj} · project",
                         "kind": "project", "project": proj, "exists": True})
        rows.append({"id": str(sl), "path": str(sl),
                     "label": f"{proj} · local" + ("" if sl.exists() else " (new)"),
                     "kind": "local", "project": proj, "exists": sl.exists()})
    rows.sort(key=lambda s: (s["project"].lower(), s["kind"]))
    return {"scopes": scopes + rows}


@app.get("/api/projects")
def list_projects():
    """Auto-detected projects (global + any .claude/git dir), with agent info."""
    out = [{
        "id": str(CLAUDE_DIR), "label": "Global (user)", "isGlobal": True,
        "projectDir": str(HOME), "claudeDir": str(CLAUDE_DIR), "agentDir": str(AGENTS_DIR),
        "hasClaude": True, "hasSettings": SETTINGS.exists(),
        "agentCount": len(_agent_files(AGENTS_DIR)),
    }]
    rows = []
    for pd in _discover_project_dirs():
        cd = pd / ".claude"
        ad = cd / "agents"
        sj, sl = cd / "settings.json", cd / "settings.local.json"
        rows.append({
            "id": str(cd), "label": _short(pd), "isGlobal": False,
            "projectDir": str(pd), "claudeDir": str(cd), "agentDir": str(ad),
            "hasClaude": cd.exists(), "hasSettings": sj.exists() or sl.exists(),
            "agentCount": len(_agent_files(ad)),
        })
    rows.sort(key=lambda r: r["label"].lower())
    return {"projects": out + rows}


@app.get("/api/settings")
def get_settings(path: str | None = None):
    target = _settings_scope_ok(Path(path)) if path else SETTINGS
    if not target.exists():
        return {"data": {}, "raw": "{}\n", "path": str(target), "exists": False}
    text = target.read_text(encoding="utf-8")
    try:
        data = json.loads(text)
    except json.JSONDecodeError as e:
        raise HTTPException(500, f"{target.name} is not valid JSON: {e}")
    return {"data": data, "raw": text, "path": str(target), "exists": True}


@app.put("/api/settings")
def put_settings(payload: dict = Body(...)):
    target = _settings_scope_ok(Path(payload["path"])) if payload.get("path") else SETTINGS
    if "raw" in payload and payload["raw"] is not None:
        try:
            data = json.loads(payload["raw"])
        except json.JSONDecodeError as e:
            raise HTTPException(400, f"invalid JSON: {e}")
    else:
        data = payload.get("data")
    if not isinstance(data, dict):
        raise HTTPException(400, "settings must be a JSON object")
    text = json.dumps(data, indent=2, ensure_ascii=False) + "\n"
    json.loads(text)  # paranoia round-trip
    target.parent.mkdir(parents=True, exist_ok=True)
    b = _backup(target)
    _atomic_write(target, text)
    return {"ok": True, "backup": b, "path": str(target)}


# --------------------------------------------------------------------------- #
# agents
# --------------------------------------------------------------------------- #
def _agents_dir_ok(p: Path) -> Path:
    """Allow the global agents dir, or any <project>/.claude/agents under HOME."""
    rp = p.resolve()
    if rp == AGENTS_DIR.resolve():
        return rp
    if HOME.resolve() not in rp.parents:
        raise HTTPException(400, "refused: agents dir outside your home directory")
    if rp.name != "agents" or rp.parent.name != ".claude":
        raise HTTPException(400, "refused: not a .claude/agents directory")
    return rp


def _agent_files(adir: Path) -> dict[Path, str]:
    """Agent files under adir -> declared name. Claude Code scans subfolders and
    takes the identity from `name` only; a file without one is just a document."""
    out: dict[Path, str] = {}
    for p in sorted(adir.rglob("*.md")) if adir.is_dir() else []:
        try:
            fm, _ = _parse_frontmatter(p.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError):
            continue
        name = _agent_fields(fm, "")["name"]
        if name:
            out[p] = name
    return out


def _agent_file_ok(adir: Path, path: object) -> Path:
    """An existing .md file inside adir, or refuse."""
    if not isinstance(path, str) or "\0" in path:
        raise HTTPException(400, "path must be a string without NUL characters")
    p = Path(path)
    if p.suffix != ".md" or adir.resolve() not in p.resolve().parents or p.resolve().suffix != ".md":
        raise HTTPException(400, "refused: not a .md file inside this agents directory")
    if not p.is_file():
        raise HTTPException(404, "agent file not found")
    return p


def _agent_name_ok(name: str, existing: bool) -> None:
    """Existing files may use any name Claude Code accepts; new ones get a slug
    because the name is also the filename."""
    if existing:
        if not re.fullmatch(r"(?!-)[^:\x00-\x1f\x7f]{1,256}", name):
            raise HTTPException(400, "invalid agent name (1-256 characters, no ':', no leading '-')")
    elif not NAME_RE.fullmatch(name):
        raise HTTPException(400, "invalid agent name (use a-z, 0-9, -, _)")


def _clean_agent_fields(name: str, data: dict) -> dict:
    """The editable fields present in a request body, checked and normalized."""
    new: dict = {"name": name}
    for k in _AGENT_LIST_KEYS:
        if k not in data:
            continue
        v = data[k] or []
        if isinstance(v, str):
            v = _fm_list(v)
        if not isinstance(v, list) or not all(isinstance(x, str) for x in v):
            raise HTTPException(400, f"{k} must be a list of strings")
        # "__custom__" was written by an old picker bug and is not a tool
        new[k] = [x.strip() for x in v if x.strip() and x.strip() != "__custom__"]
    for k in ("description", "model", "effort", "body", *_AGENT_ENUMS):
        if k not in data:
            continue
        v = data[k] or ""
        if not isinstance(v, str):
            raise HTTPException(400, f"{k} must be a string")
        new[k] = v.replace("\r\n", "\n").strip()
    if "maxTurns" in data:
        new["maxTurns"] = str(data["maxTurns"] or "").strip()
    if "background" in data:
        if not isinstance(data["background"], bool):
            raise HTTPException(400, "background must be true or false")
        new["background"] = data["background"]
    return new


@app.get("/api/agents")
def list_agents(dir: str | None = None):
    adir = _agents_dir_ok(Path(dir)) if dir else AGENTS_DIR
    src = "user" if adir.resolve() == AGENTS_DIR.resolve() else "project"
    agents = [{**_parse_agent(p), "source": src} for p in _agent_files(adir)]
    return {"agents": agents, "dir": str(adir)}


@app.put("/api/agents/{name:path}")
def save_agent(name: str, data: dict = Body(...)):
    """Update the file at `path`, or create <name>.md when there is no `path`.
    `copyFrom` starts a new agent from another file's frontmatter and body."""
    adir = _agents_dir_ok(Path(data["dir"])) if data.get("dir") else AGENTS_DIR
    existing = bool(data.get("path"))
    _agent_name_ok(name, existing)
    new = _clean_agent_fields(name, data)
    if existing:
        path = _agent_file_ok(adir, data["path"])
    else:
        path = adir / f"{name}.md"
        if path.exists():
            raise HTTPException(409, f"{path.name} already exists in this directory")
    source = path if existing else _agent_file_ok(adir, data["copyFrom"]) if data.get("copyFrom") else None
    # bytes, not read_text: that would hide CRLF and rewrite the line endings
    text = source.read_bytes().decode("utf-8") if source else "---\n---\n"
    crlf = "\r\n" in text
    lf = text.replace("\r\n", "\n")
    fm, body = _parse_frontmatter(lf)
    old = _agent_fields(fm, body)
    if not new.get("description", old["description"]):
        raise HTTPException(400, "description is required: Claude Code skips an agent without one")
    for k, allowed in _AGENT_ENUMS.items():
        if new.get(k) and new[k] != old[k] and new[k] not in allowed:
            raise HTTPException(400, f"{k} must be one of: {', '.join(allowed)}")
    if new.get("maxTurns") and new["maxTurns"] != old["maxTurns"] and not re.fullmatch(r"[1-9][0-9]*", new["maxTurns"]):
        raise HTTPException(400, "maxTurns must be a positive integer")
    if name != old["name"] or not existing:
        clash = next((p for p, n in _agent_files(adir).items() if n == name and p.resolve() != path.resolve()), None)
        if clash:
            raise HTTPException(409, f"an agent named {name} already exists: {clash}")
    out = _update_agent_text(lf, new)
    if out == lf:
        out = text
    elif crlf:
        out = out.replace("\n", "\r\n")
    _backup(path)
    _atomic_write(path.resolve(), out)
    return {"ok": True, "path": str(path), "agent": _parse_agent(path)}


@app.delete("/api/agents/{name:path}")
def delete_agent(name: str, dir: str | None = None, path: str | None = None):
    _agent_name_ok(name, bool(path))
    adir = _agents_dir_ok(Path(dir)) if dir else AGENTS_DIR
    target = _agent_file_ok(adir, path or str(adir / f"{name}.md"))
    b = _backup(target)
    target.unlink()
    return {"ok": True, "backup": b}


# --------------------------------------------------------------------------- #
# memory
# --------------------------------------------------------------------------- #
@app.get("/api/memory")
def get_memory():
    groups = []
    if PROJECTS_DIR.exists():
        for md in sorted(PROJECTS_DIR.glob("*/memory/MEMORY.md")):
            mdir = md.parent
            entries = [
                _parse_memory_entry(f)
                for f in sorted(mdir.glob("*.md"))
                if f.name != "MEMORY.md"
            ]
            groups.append({
                "project": mdir.parent.name,
                "dir": str(mdir),
                "index": md.read_text(encoding="utf-8"),
                "indexPath": str(md),
                "entries": entries,
            })
    return {"groups": groups}


@app.put("/api/memory")
def put_memory(payload: dict = Body(...)):
    raw_path = payload.get("path")
    content = payload.get("content")
    if not raw_path or content is None:
        raise HTTPException(400, "path and content required")
    path = _jail(Path(raw_path))
    if "memory" not in path.parts or not str(path).endswith(".md"):
        raise HTTPException(400, "refused: not a memory .md file")
    _backup(path)
    _atomic_write(path, content)
    return {"ok": True, "path": str(path)}


# --------------------------------------------------------------------------- #
# backups
# --------------------------------------------------------------------------- #
@app.get("/api/backups")
def list_backups():
    if not BACKUP_DIR.exists():
        return {"backups": []}
    items = []
    for p in sorted(BACKUP_DIR.glob("*.bak"), reverse=True):
        st = p.stat()
        items.append({
            "name": p.name,
            "path": str(p),
            "size": st.st_size,
            "mtime": datetime.fromtimestamp(st.st_mtime).isoformat(timespec="seconds"),
        })
    return {"backups": items[:200]}


# --------------------------------------------------------------------------- #
# sessions
# --------------------------------------------------------------------------- #
def _running_claude() -> list[dict]:
    procs: list[dict] = []
    try:
        out = subprocess.run(
            ["ps", "-eo", "pid=,etimes=,args="],
            capture_output=True, text=True, timeout=5,
        ).stdout
    except Exception:
        return procs
    for line in out.splitlines():
        parts = line.strip().split(None, 2)
        if len(parts) < 3:
            continue
        pid, etimes, args = parts
        low = args.lower()
        if "claude" not in low:
            continue
        if any(x in low for x in ("claude-control", "uvicorn", "app:app", "/api/", "ps -eo", "grep ")):
            continue
        try:
            cwd = os.readlink(f"/proc/{pid}/cwd")
        except Exception:
            cwd = ""
        if not cwd or cwd.startswith(("/proc", "/dev", "/sys")):
            continue  # helper/child process, not a real session working dir
        procs.append({
            "pid": int(pid) if pid.isdigit() else pid,
            "uptimeSec": int(etimes) if etimes.isdigit() else 0,
            "cwd": cwd,
            "encoded": cwd.replace("/", "-"),
        })
    # collapse a session's child processes: one entry per working directory
    by_cwd: dict[str, dict] = {}
    for p in procs:
        cur = by_cwd.get(p["cwd"])
        if cur is None or p["uptimeSec"] > cur["uptimeSec"]:
            by_cwd[p["cwd"]] = p
    return sorted(by_cwd.values(), key=lambda p: -p["uptimeSec"])


def _decode_cwd(name: str) -> str:
    # project dirs encode cwd with '/'->'-' (lossy for real dashes); display-only
    return ("/" + name[1:].replace("-", "/")) if name.startswith("-") else name.replace("-", "/")


def _session_title(path: Path) -> str:
    try:
        with path.open("r", encoding="utf-8", errors="ignore") as f:
            for _ in range(60):
                line = f.readline()
                if not line:
                    break
                try:
                    obj = json.loads(line)
                except Exception:
                    continue
                msg = obj.get("message") or {}
                if obj.get("type") == "user" or msg.get("role") == "user":
                    content = msg.get("content")
                    text = ""
                    if isinstance(content, str):
                        text = content
                    elif isinstance(content, list):
                        for c in content:
                            if isinstance(c, dict) and c.get("type") == "text":
                                text = c.get("text", ""); break
                            if isinstance(c, str):
                                text = c; break
                    text = (text or "").strip()
                    if text and not text.startswith("<") and "caveat" not in text.lower()[:30]:
                        return text[:100]
    except Exception:
        pass
    return "(no prompt captured)"


def _count_lines(path: Path, max_bytes: int = 25 * 1024 * 1024) -> int:
    try:
        if path.stat().st_size > max_bytes:
            return -1
        n = 0
        with path.open("rb") as f:
            while True:
                b = f.read(1 << 16)
                if not b:
                    break
                n += b.count(b"\n")
        return n
    except Exception:
        return 0


@app.get("/api/sessions")
def get_sessions(limit: int = 20, offset: int = 0):
    now = datetime.now().timestamp()
    running = _running_claude()
    live_dirs = {p["encoded"] for p in running if p["encoded"]}
    files = []
    if PROJECTS_DIR.exists():
        for jf in PROJECTS_DIR.glob("*/*.jsonl"):
            try:
                st = jf.stat()
            except Exception:
                continue
            files.append((st.st_mtime, st.st_size, jf))
    files.sort(key=lambda x: x[0], reverse=True)
    # newest live file per running-cwd (cheap: just stat/sort above)
    newest_live: dict[str, Path] = {}
    for mt, sz, jf in files:
        d = jf.parent.name
        if d in live_dirs and d not in newest_live:
            newest_live[d] = jf
    offset = max(0, offset)
    window = files[offset: offset + max(1, limit)]
    sessions = []
    for mt, sz, jf in window:  # heavy parsing (title/line-count) only for this page
        d = jf.parent.name
        sessions.append({
            "id": jf.stem,
            "projectDir": d,
            "project": _decode_cwd(d),
            "path": str(jf),
            "mtime": datetime.fromtimestamp(mt).isoformat(timespec="seconds"),
            "ageSec": int(now - mt),
            "size": sz,
            "events": _count_lines(jf),
            "title": _session_title(jf),
            "working": (now - mt) < 120,
            "live": d in live_dirs and newest_live.get(d) == jf,
        })
    working_total = sum(1 for mt, sz, jf in files if (now - mt) < 120)
    return {
        "sessions": sessions, "running": running,
        "total": len(files), "offset": offset, "limit": limit,
        "workingTotal": working_total,
    }


# --------------------------------------------------------------------------- #
# activity — "who is working now", live per-session, with a stop control
# --------------------------------------------------------------------------- #
_TOOL_PHASE = {
    "Edit": "Implementing", "Write": "Implementing", "NotebookEdit": "Implementing",
    "MultiEdit": "Implementing",
    "Bash": "Running / testing",
    "Read": "Exploring", "Grep": "Exploring", "Glob": "Exploring", "LS": "Exploring",
    "WebFetch": "Researching", "WebSearch": "Researching",
    "Task": "Delegating", "Agent": "Delegating",
}


def _content_text(content) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        for c in content:
            if isinstance(c, dict) and c.get("type") == "text":
                return c.get("text", "")
            if isinstance(c, str):
                return c
    return ""


def _tail_lines(path: Path, max_bytes: int = 256 * 1024) -> list[str]:
    try:
        size = path.stat().st_size
        with path.open("rb") as f:
            if size > max_bytes:
                f.seek(size - max_bytes)
                f.readline()  # drop the partial first line
            data = f.read()
        return data.decode("utf-8", "ignore").splitlines()
    except Exception:
        return []


def _session_activity(path: Path) -> dict:
    """Extract the live picture from the tail of a session transcript."""
    last_user = ""
    last_text = ""
    recent_tools: list[str] = []
    steps: list[dict] = []
    last_subagent = None
    model = ""
    tin = tout = 0
    for ln in _tail_lines(path):
        try:
            obj = json.loads(ln)
        except Exception:
            continue
        typ = obj.get("type")
        msg = obj.get("message") or {}
        role = msg.get("role")
        content = msg.get("content")
        if typ == "user" or role == "user":
            t = _content_text(content).strip()
            if t and not t.startswith("<") and "caveat" not in t.lower()[:30]:
                last_user = t[:240]
        elif typ == "assistant" or role == "assistant":
            if msg.get("model"):
                model = msg["model"]
            usage = msg.get("usage") or {}
            if usage:
                full_in = (usage.get("input_tokens", 0)
                           + usage.get("cache_read_input_tokens", 0)
                           + usage.get("cache_creation_input_tokens", 0))
                if full_in:
                    tin = full_in           # last turn's real context footprint
                tout += usage.get("output_tokens", 0)  # cumulative output over the tail
            if isinstance(content, list):
                for c in content:
                    if not isinstance(c, dict):
                        continue
                    if c.get("type") == "tool_use":
                        name = c.get("name", "")
                        recent_tools.append(name)
                        inp = c.get("input") if isinstance(c.get("input"), dict) else {}
                        detail = ""
                        if name == "Bash":
                            detail = (inp.get("command") or "")
                        elif name in ("Edit", "Write", "Read", "NotebookEdit", "MultiEdit"):
                            detail = inp.get("file_path") or inp.get("notebook_path") or ""
                        elif name in ("Grep", "Glob"):
                            detail = inp.get("pattern") or inp.get("query") or ""
                        elif name in ("WebFetch", "WebSearch"):
                            detail = inp.get("url") or inp.get("query") or ""
                        elif name in ("Task", "Agent"):
                            st = inp.get("subagent_type") or ""
                            desc = inp.get("description") or (inp.get("prompt") or "")
                            detail = (st + (": " if st and desc else "") + desc)
                            last_subagent = {"type": st, "task": (inp.get("description") or inp.get("prompt") or "")[:200]}
                        steps.append({"tool": name, "detail": str(detail)[:140]})
                    elif c.get("type") == "text" and c.get("text", "").strip():
                        last_text = c["text"].strip()[:240]
    recent_tools = [t for t in recent_tools if t][-14:]
    counts: dict[str, int] = {}
    for t in recent_tools[-6:]:
        p = _TOOL_PHASE.get(t)
        if p:
            counts[p] = counts.get(p, 0) + 1
    phase = max(counts, key=counts.get) if counts else "Thinking"
    return {
        "currentTask": last_user,
        "lastText": last_text,
        "lastTool": recent_tools[-1] if recent_tools else "",
        "recentTools": recent_tools,
        "steps": steps[-18:],
        "subagent": last_subagent,
        "phase": phase,
        "model": model,
        "tokensIn": tin,
        "tokensOut": tout,
    }


@app.get("/api/activity")
def get_activity():
    now = datetime.now().timestamp()
    running = _running_claude()
    by_dir = {p["encoded"]: p for p in running if p["encoded"]}
    newest: dict[str, tuple[float, Path]] = {}
    if PROJECTS_DIR.exists():
        for jf in PROJECTS_DIR.glob("*/*.jsonl"):
            d = jf.parent.name
            if d not in by_dir:
                continue
            try:
                mt = jf.stat().st_mtime
            except Exception:
                continue
            if d not in newest or mt > newest[d][0]:
                newest[d] = (mt, jf)
    workers = []
    for d, (mt, jf) in newest.items():
        proc = by_dir[d]
        act = _session_activity(jf)
        age = int(now - mt)
        status = "working" if age < 45 else ("idle" if age < 900 else "stale")
        phase = "Idle" if status != "working" else act["phase"]
        workers.append({
            "pid": proc["pid"],
            "cwd": proc["cwd"],
            "project": _decode_cwd(d),
            "uptimeSec": proc["uptimeSec"],
            "sessionId": jf.stem,
            "firstTask": _session_title(jf),
            "ageSec": age,
            "status": status,
            "phase": phase,
            "currentTask": act["currentTask"],
            "lastText": act["lastText"],
            "lastTool": act["lastTool"],
            "recentTools": act["recentTools"],
            "steps": act["steps"],
            "subagent": act["subagent"],
            "model": act["model"],
            "tokensIn": act["tokensIn"],
            "tokensOut": act["tokensOut"],
        })
    workers.sort(key=lambda w: w["ageSec"])
    return {"workers": workers, "count": len(workers),
            "now": datetime.now().isoformat(timespec="seconds")}


@app.get("/api/activity/agents")
def session_agents(session: str = ""):
    """The sub-agents/teammates a session has spawned, grouped by agent — each with its task count and whether it's active now."""
    if not re.match(r"^[A-Za-z0-9._-]{1,120}$", session):
        raise HTTPException(400, "bad session id")
    hits = list(PROJECTS_DIR.glob(f"*/{session}.jsonl"))
    if not hits:
        return {"agents": [], "total": 0}
    subdir = hits[0].parent / session / "subagents"
    now = datetime.now().timestamp()
    agents: dict[str, dict] = {}
    if subdir.exists():
        # rglob so we catch both top-level teammates AND live workflow role-agents under workflows/<wf>/
        for meta in subdir.rglob("agent-*.meta.json"):
            try:
                m = json.loads(meta.read_text(encoding="utf-8"))
            except Exception:
                continue
            atype = m.get("agentType") or m.get("name") or m.get("spawnedAgentType") or "agent"
            jl = meta.with_name(meta.name[:-len(".meta.json")] + ".jsonl")
            try:
                mt = jl.stat().st_mtime
            except Exception:
                try:
                    mt = meta.stat().st_mtime
                except Exception:
                    mt = 0
            g = agents.setdefault(atype, {"type": atype, "count": 0, "tasks": [], "lastActive": 0.0, "color": m.get("color", ""), "model": m.get("model", "")})
            g["count"] += 1
            desc = (m.get("description") or "").strip()
            if desc and desc not in g["tasks"]:
                g["tasks"].append(desc[:160])
            g["lastActive"] = max(g["lastActive"], mt)
    out = []
    for g in agents.values():
        age = int(now - g["lastActive"]) if g["lastActive"] else 999999
        status = "working" if age < 45 else ("waiting" if age < 600 else "hold")
        out.append({
            "type": g["type"], "count": g["count"], "tasks": g["tasks"][:8],
            "color": g["color"], "model": g["model"],
            "running": age < 45, "status": status, "ago": age,
        })
    # keep only the recent cluster (the last run): agents active within an hour of the
    # most recent activity, plus anything running right now
    if out:
        freshest = min(a["ago"] for a in out)
        cutoff = freshest + 3600
        out = [a for a in out if a["ago"] <= cutoff or a["status"] == "working"]
    rank = {"working": 0, "waiting": 1, "hold": 2}
    out.sort(key=lambda a: (rank.get(a["status"], 3), a["ago"]))  # running first, then most recent
    return {"agents": out, "total": sum(a["count"] for a in out),
            "working": sum(1 for a in out if a["status"] == "working"),
            "waiting": sum(1 for a in out if a["status"] == "waiting"),
            "hold": sum(1 for a in out if a["status"] == "hold")}


@app.post("/api/sessions/stop")
def stop_session(payload: dict = Body(...)):
    try:
        pid = int(payload.get("pid"))
    except Exception:
        raise HTTPException(400, "pid must be an integer")
    # Safety: only ever signal a PID that is a live Claude session right now.
    valid = {p["pid"] for p in _running_claude()}
    if pid not in valid:
        raise HTTPException(404, "no live Claude session with that pid (it may have already exited)")
    import signal
    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        return {"ok": True, "pid": pid, "note": "already exited"}
    except PermissionError:
        raise HTTPException(403, "not permitted to signal that process")
    except Exception as e:
        raise HTTPException(500, f"could not stop: {e}")
    return {"ok": True, "pid": pid, "signal": "SIGTERM"}


# --------------------------------------------------------------------------- #
# self-hosted sandboxes (Managed Agents) — local readiness + worker control
# --------------------------------------------------------------------------- #
_SANDBOX_LOG = CLAUDE_DIR / ".claude-control-sandbox-worker.log"


def _ant_version():
    """Version of the Anthropic `ant` CLI, or None. Rejects Apache Ant (same name)."""
    try:
        r = subprocess.run(["ant", "--version"], capture_output=True, text=True, timeout=5)
    except Exception:
        return None
    out = ((r.stdout or "") + (r.stderr or "")).strip()
    if "Apache Ant" in out:
        return None  # the Java build tool, not Anthropic's CLI
    if r.returncode == 0 and out:
        return out.splitlines()[0][:80]
    return None


def _sandbox_worker_pids():
    pids = []
    try:
        out = subprocess.run(["ps", "-eo", "pid=,args="], capture_output=True, text=True, timeout=5).stdout
    except Exception:
        return pids
    for line in out.splitlines():
        parts = line.strip().split(None, 1)
        if len(parts) < 2:
            continue
        pid, args = parts
        if "beta:worker" in args and ("ant" in args.split()[0] or "/ant " in args or args.strip().startswith("ant ")):
            if pid.isdigit():
                pids.append(int(pid))
    return pids


def _anthropic_get(path: str):
    """GET the Managed Agents API with the user's key. Never returns the key."""
    import urllib.request
    import urllib.error
    key = os.environ.get("ANTHROPIC_API_KEY")
    if not key:
        return None, "no ANTHROPIC_API_KEY"
    req = urllib.request.Request(
        "https://api.anthropic.com" + path,
        headers={
            "x-api-key": key,
            "anthropic-version": "2026-10-21",
            "anthropic-beta": "managed-agents-2026-04-01",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return json.loads(r.read().decode("utf-8")), None
    except urllib.error.HTTPError as e:
        try:
            body = e.read().decode("utf-8")[:300]
        except Exception:
            body = ""
        return None, f"HTTP {e.code}: {body}"
    except Exception as e:
        return None, str(e)


@app.get("/api/sandbox/status")
def sandbox_status():
    import platform
    ant = _ant_version()
    worker_pids = _sandbox_worker_pids()
    system = platform.system()
    return {
        "antInstalled": ant is not None,
        "antVersion": ant,
        "apiKey": bool(os.environ.get("ANTHROPIC_API_KEY")),          # presence only
        "envId": os.environ.get("ANTHROPIC_ENVIRONMENT_ID", ""),      # an id, not a secret
        "envKey": bool(os.environ.get("ANTHROPIC_ENVIRONMENT_KEY")),  # presence only
        "workerRunning": len(worker_pids) > 0,
        "workerPids": worker_pids,
        "os": system,
        "defaultWorkdir": "/workspace" if system == "Linux" else os.path.expanduser("~/workspace"),
        "installCmd": "go install github.com/anthropics/anthropic-cli/v2/cmd/ant@latest",
        "installNote": "needs Go 1.26.10+; macOS: brew install anthropics/tap/ant. See the docs for the curl method.",
        "docsUrl": "https://platform.claude.com/docs/en/managed-agents/self-hosted-sandboxes",
        "logPath": str(_SANDBOX_LOG),
    }


@app.get("/api/sandbox/stats")
def sandbox_stats():
    env_id = os.environ.get("ANTHROPIC_ENVIRONMENT_ID", "").strip()
    if not re.match(r"^env_[A-Za-z0-9_-]+$", env_id):
        return {"configured": False, "reason": "set ANTHROPIC_ENVIRONMENT_ID (env_…) to read health"}
    if not os.environ.get("ANTHROPIC_API_KEY"):
        return {"configured": False, "reason": "set ANTHROPIC_API_KEY to read health"}
    data, err = _anthropic_get(f"/v1/environments/{env_id}/work/stats")
    if err:
        return {"configured": True, "ok": False, "error": err}
    return {"configured": True, "ok": True,
            "workersPolling": data.get("workers_polling", 0), "raw": data}


@app.post("/api/sandbox/worker/start")
def sandbox_worker_start(payload: dict = Body(...)):
    if not _ant_version():
        raise HTTPException(400, "the Anthropic `ant` CLI is not installed")
    workdir = (payload.get("workdir") or "/workspace").strip()
    if not re.match(r"^[A-Za-z0-9_./~ -]{1,256}$", workdir):
        raise HTTPException(400, "invalid workdir")
    workdir = os.path.expanduser(workdir)
    if _sandbox_worker_pids():
        return {"ok": True, "note": "a worker is already running", "pids": _sandbox_worker_pids()}
    if not os.environ.get("ANTHROPIC_ENVIRONMENT_KEY"):
        raise HTTPException(400, "ANTHROPIC_ENVIRONMENT_KEY is not set in the panel's environment — the worker needs it to authenticate")
    try:
        os.makedirs(workdir, exist_ok=True)
    except Exception as e:
        raise HTTPException(400, f"cannot create workdir {workdir}: {e}")
    try:
        # the child inherits its own dup of lf via fork; the parent must not
        # keep the handle open (fd leak across start/stop cycles)
        with open(_SANDBOX_LOG, "ab") as lf:
            p = subprocess.Popen(
                ["ant", "beta:worker", "poll", "--workdir", workdir],
                stdout=lf, stderr=lf, stdin=subprocess.DEVNULL, start_new_session=True,
            )
    except FileNotFoundError:
        raise HTTPException(400, "the Anthropic `ant` CLI is not installed")
    except Exception as e:
        raise HTTPException(500, f"could not start worker: {e}")
    return {"ok": True, "pid": p.pid, "workdir": workdir, "log": str(_SANDBOX_LOG)}


@app.post("/api/sandbox/worker/stop")
def sandbox_worker_stop():
    pids = _sandbox_worker_pids()
    if not pids:
        return {"ok": True, "note": "no worker running"}
    import signal
    stopped = []
    for pid in pids:
        try:
            os.kill(int(pid), signal.SIGTERM)
            stopped.append(pid)
        except Exception:
            pass
    return {"ok": True, "stopped": stopped}


# --------------------------------------------------------------------------- #
# workflows — save a generated Team pipeline to <project>/.claude/workflows
# --------------------------------------------------------------------------- #
def _workflows_dir(claude_dir: str) -> Path:
    cd = Path(claude_dir or CLAUDE_DIR).expanduser().resolve()
    if cd.name != ".claude":
        raise HTTPException(400, "not a .claude directory")
    if cd != CLAUDE_DIR and HOME not in cd.parents:
        raise HTTPException(400, "refused: path is outside your home directory")
    return cd / "workflows"


@app.get("/api/workflows")
def list_workflows(claudeDir: str = ""):
    wd = _workflows_dir(claudeDir)
    out = []
    if wd.exists():
        for f in sorted(wd.glob("*.js")):
            desc = ""
            try:
                txt = f.read_text(encoding="utf-8", errors="ignore")
                m = re.search(r"""description:\s*['"]([^'"]*)['"]""", txt)
                if m:
                    desc = m.group(1)
            except Exception:
                pass
            out.append({"name": f.stem, "path": str(f), "description": desc})
    return {"workflows": out, "dir": str(wd)}


@app.get("/api/workflows/read")
def read_workflow(name: str = "", claudeDir: str = ""):
    if not re.match(r"^[a-z0-9][a-z0-9_-]*$", name):
        raise HTTPException(400, "invalid workflow name")
    wd = _workflows_dir(claudeDir or "")
    dest = wd / f"{name}.js"
    if not dest.exists():
        raise HTTPException(404, "workflow not found")
    content = dest.read_text(encoding="utf-8", errors="ignore")
    meta = None
    side = wd / f"{name}.team.json"
    if side.exists():
        try:
            meta = json.loads(side.read_text(encoding="utf-8"))
        except Exception:
            meta = None
    return {"name": name, "content": content, "meta": meta}


@app.post("/api/workflows/save")
def save_workflow(payload: dict = Body(...)):
    import shutil
    name = (payload.get("name") or "").strip()
    content = payload.get("content") or ""
    if not re.match(r"^[a-z0-9][a-z0-9_-]*$", name):
        raise HTTPException(400, "name must be a lowercase slug (letters, digits, - _)")
    if "export const meta" not in content or len(content) > 400_000:
        raise HTTPException(400, "content does not look like a workflow script")
    wd = _workflows_dir(payload.get("claudeDir") or "")
    wd.mkdir(parents=True, exist_ok=True)
    dest = wd / f"{name}.js"
    backup = None
    if dest.exists():
        BACKUP_DIR.mkdir(parents=True, exist_ok=True)
        backup = str(BACKUP_DIR / f"{name}.js.{int(datetime.now().timestamp())}.bak")
        shutil.copy2(dest, backup)
    _atomic_write(dest, content)
    # Optional role-model sidecar so the builder can re-open this workflow losslessly.
    meta = payload.get("meta")
    if isinstance(meta, dict) and isinstance(meta.get("roles"), list):
        blob = json.dumps(meta, ensure_ascii=False, indent=2)
        if len(blob) <= 200_000:
            side = wd / f"{name}.team.json"
            if side.exists():
                BACKUP_DIR.mkdir(parents=True, exist_ok=True)
                shutil.copy2(side, BACKUP_DIR / f"{name}.team.json.{int(datetime.now().timestamp())}.bak")
            _atomic_write(side, blob)
    return {"ok": True, "path": str(dest), "backup": backup}


@app.post("/api/workflows/delete")
def delete_workflow(payload: dict = Body(...)):
    import shutil
    name = (payload.get("name") or "").strip()
    if not re.match(r"^[a-z0-9][a-z0-9_-]*$", name):
        raise HTTPException(400, "invalid workflow name")
    wd = _workflows_dir(payload.get("claudeDir") or "")
    dest = wd / f"{name}.js"
    if not dest.exists():
        raise HTTPException(404, "workflow not found")
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    backup = str(BACKUP_DIR / f"{name}.js.{int(datetime.now().timestamp())}.bak")
    shutil.copy2(dest, backup)
    dest.unlink()
    side = wd / f"{name}.team.json"
    if side.exists():
        shutil.copy2(side, BACKUP_DIR / f"{name}.team.json.{int(datetime.now().timestamp())}.bak")
        side.unlink()
    return {"ok": True, "backup": backup}


# --------------------------------------------------------------------------- #
# plugins: catalog + install + marketplace add
# --------------------------------------------------------------------------- #
# Leading alphanumeric so a name can never be read as a CLI flag (--keep-data).
_PLUGIN_NAME = r"[A-Za-z0-9][A-Za-z0-9._-]*"
_PLUGIN_SPEC_RE = re.compile(rf"^{_PLUGIN_NAME}@{_PLUGIN_NAME}$")
_MARKETPLACE_RE = re.compile(rf"^{_PLUGIN_NAME}$")

# mcpServers is deliberately absent: definitions can carry env and headers.
_INSTALLED_FIELDS = (
    "id", "version", "scope", "enabled", "projectPath", "lastUpdated",
    "errors", "notes", "hasUserConfig", "displayName",
)


def _cli_scope(path: str | None) -> tuple[str, Path | None]:
    """Map a settings-file path to the CLI's --scope and the cwd it applies to."""
    if not path:
        return "user", None
    if not isinstance(path, str):
        raise HTTPException(400, "path must be a string")
    _settings_scope_ok(Path(path))
    # Scope and folder come from the path as given: a symlinked .claude or
    # settings file resolves to some other project, or to the user's own file.
    p = Path(path)
    if p.name not in ("settings.json", "settings.local.json") or p.parent.name != ".claude":
        raise HTTPException(400, "refused: not a .claude settings file")
    root = p.parent.parent.resolve()
    home = HOME.resolve()
    if root != home and home not in root.parents:
        raise HTTPException(400, "refused: project is outside your home directory")
    if root == home and p.name == "settings.json":
        return "user", None
    if not root.is_dir():
        raise HTTPException(400, f"project folder no longer exists: {root}")
    return ("local" if p.name == "settings.local.json" else "project"), root


def _plugin_cli(args: list[str], cwd: Path | None = None) -> dict:
    try:
        r = subprocess.run(
            ["claude", "plugin", *args],
            capture_output=True, text=True, timeout=180, cwd=cwd, stdin=subprocess.DEVNULL,
        )
    except Exception as e:
        raise HTTPException(500, f"could not run claude plugin {args[0]}: {e}")
    return {"ok": r.returncode == 0, "code": r.returncode,
            "stdout": (r.stdout or "")[-4000:], "stderr": (r.stderr or "")[-4000:]}


def _plugin_cli_list(args: list[str]) -> list[dict]:
    """Run a read-only `claude plugin … --json` command that prints an array."""
    try:
        r = subprocess.run(
            ["claude", "plugin", *args, "--json"],
            capture_output=True, text=True, timeout=60, stdin=subprocess.DEVNULL,
        )
    except Exception as e:
        raise HTTPException(500, f"could not run claude plugin {args[0]}: {e}")
    if r.returncode != 0:
        raise HTTPException(500, f"claude plugin {args[0]} exited {r.returncode}: {(r.stderr or '')[-300:]}")
    try:
        data = json.loads(r.stdout)
    except json.JSONDecodeError:
        data = None
    if not isinstance(data, list):
        raise HTTPException(500, f"claude plugin {args[0]} returned unexpected output")
    return [x for x in data if isinstance(x, dict)]


def _plugin_spec(payload: dict) -> str:
    spec = str(payload.get("spec") or "").strip()
    if not _PLUGIN_SPEC_RE.match(spec):
        raise HTTPException(400, "spec must look like name@marketplace")
    return spec


def _marketplace_name(payload: dict) -> str:
    name = str(payload.get("name") or "").strip()
    if not _MARKETPLACE_RE.match(name):
        raise HTTPException(400, "invalid marketplace name")
    return name


def _url_without_secrets(url: str) -> str:
    """Drop userinfo, query and fragment: git URLs can embed a token there."""
    try:
        u = urlsplit(url)
    except ValueError:
        return ""
    if not u.scheme or not u.netloc:
        return url.split("?")[0]  # scp-style git@host:org/repo
    return f"{u.scheme}://{u.netloc.rpartition('@')[2]}{u.path}"


def _marketplace_plugins(name: str, location: str) -> list[dict] | None:
    """Plugins in a local marketplace manifest; None when it can't be read."""
    if not location:
        return None
    mf = Path(location)
    if not mf.is_file():  # a `file` source is the manifest itself
        mf = mf / ".claude-plugin" / "marketplace.json"
    try:
        data = json.loads(mf.read_text(encoding="utf-8"))
        return [{"name": p["name"], "description": str(p.get("description") or ""),
                 "key": f"{p['name']}@{name}"}
                for p in data["plugins"] if isinstance(p, dict) and isinstance(p.get("name"), str)]
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return None


def _cli_reachable(p: dict) -> bool:
    """Whether _cli_scope can address this installation. A project install in
    the home folder can't be: its settings file is also the user one, so acting
    on it would hit the user-scope copy instead."""
    scope, project = p.get("scope"), p.get("projectPath")
    if scope == "user":
        return True
    if scope not in ("project", "local") or not isinstance(project, str) or not project:
        return False
    name = "settings.local.json" if scope == "local" else "settings.json"
    try:
        return _cli_scope(f"{project}/.claude/{name}")[0] == scope
    except HTTPException:
        return False


@app.get("/api/plugins/installed")
def plugins_installed():
    return {"plugins": [{**{k: p[k] for k in _INSTALLED_FIELDS if k in p}, "reachable": _cli_reachable(p)}
                        for p in _plugin_cli_list(["list"]) if isinstance(p.get("id"), str)]}


@app.get("/api/plugins/catalog")
def plugins_catalog():
    error = ""
    try:
        markets = _plugin_cli_list(["marketplace", "list"])
    except HTTPException as e:
        error = str(e.detail)
        try:
            settings = json.loads(SETTINGS.read_text(encoding="utf-8")) if SETTINGS.exists() else {}
            known = settings.get("extraKnownMarketplaces") or {}
            markets = [{**((v or {}).get("source") or {}), "name": k} for k, v in known.items()]
        except (ValueError, OSError, AttributeError, TypeError):
            markets = []  # a hand-broken settings.json shouldn't 500 the panel
    out = []
    for m in markets:
        name = m.get("name")
        if not isinstance(name, str):
            continue
        plugins = _marketplace_plugins(name, str(m.get("installLocation") or m.get("path") or ""))
        out.append({
            "marketplace": name, "sourceType": str(m.get("source") or "?"),
            "location": str(m.get("repo") or _url_without_secrets(str(m.get("url") or "")) or m.get("path") or ""),
            "plugins": plugins or [], "readable": plugins is not None,
        })
    return {"catalog": out, "error": error}


@app.post("/api/plugins/install")
def plugins_install(payload: dict = Body(...)):
    spec = _plugin_spec(payload)
    scope, cwd = _cli_scope(payload.get("path"))
    # No -y: it would silently accept a marketplace-declared shell command.
    return _plugin_cli(["install", spec, "--scope", scope], cwd)


@app.post("/api/plugins/update")
def plugins_update(payload: dict = Body(...)):
    spec = _plugin_spec(payload)
    scope, cwd = _cli_scope(payload.get("path"))
    return _plugin_cli(["update", spec, "--scope", scope], cwd)  # no -y, as for install


@app.post("/api/marketplaces/add")
def marketplace_add(payload: dict = Body(...)):
    source = str(payload.get("source") or "").strip()
    if not source or len(source) > 400 or source.startswith("-"):
        raise HTTPException(400, "source required")
    return _plugin_cli(["marketplace", "add", source])


@app.post("/api/plugins/uninstall")
def plugins_uninstall(payload: dict = Body(...)):
    spec = _plugin_spec(payload)
    scope, cwd = _cli_scope(payload.get("path"))
    args = ["uninstall", spec, "--scope", scope, "-y"]
    if payload.get("keepData") is True:
        args.append("--keep-data")
    return _plugin_cli(args, cwd)


@app.post("/api/marketplaces/update")
def marketplace_update(payload: dict = Body(...)):
    return _plugin_cli(["marketplace", "update", _marketplace_name(payload)])


@app.post("/api/marketplaces/remove")
def marketplace_remove(payload: dict = Body(...)):
    return _plugin_cli(["marketplace", "remove", _marketplace_name(payload)])


# --------------------------------------------------------------------------- #
# mcp servers (read-only)
# --------------------------------------------------------------------------- #
CLAUDE_JSON = HOME / ".claude.json"


def _mcp_entry(name: str, cfg: object, scope: str, project: Path | None) -> dict:
    """Describe a server without anything that can hold a secret: no env,
    headers or args, only the host of a URL and the basename of a command."""
    c = cfg if isinstance(cfg, dict) else {}
    url, command = c.get("url"), c.get("command")
    target = ""
    if isinstance(url, str):
        try:
            target = urlsplit(url).hostname or ""
        except ValueError:
            pass
    elif isinstance(command, str) and command.strip():
        word = command.split()[0]
        target = "" if "=" in word else Path(word).name  # skip an inline VAR=value
    kind = c.get("type")
    return {"name": name, "scope": scope,
            "project": _short(project) if project else "", "projectPath": str(project) if project else "",
            "type": kind if isinstance(kind, str) and kind else "stdio", "target": target}


@app.get("/api/mcp")
def list_mcp_servers():
    """Configured servers, read from the files: `claude mcp list` health-checks
    and can start them."""
    servers: list[dict] = []
    unreadable: list[str] = []

    def read(path: Path) -> dict:
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return {}
        except (OSError, ValueError):
            data = None
        if not isinstance(data, dict):
            unreadable.append(str(path))
            return {}
        return data

    def add(holder: object, scope: str, project: Path | None) -> None:
        found = holder.get("mcpServers") if isinstance(holder, dict) else None
        if isinstance(found, dict):
            servers.extend(_mcp_entry(n, c, scope, project) for n, c in found.items())

    main = read(CLAUDE_JSON)
    add(main, "user", None)
    known = main.get("projects")
    known = known if isinstance(known, dict) else {}
    for proj, val in known.items():
        add(val, "local", Path(proj))
    roots = {p.resolve() for p in _discover_project_dirs()} | {Path(p).resolve() for p in known}
    for root in sorted(roots):
        add(read(root / ".mcp.json"), "project", root)
    servers.sort(key=lambda s: (s["project"].lower(), s["name"].lower()))
    return {"servers": servers, "unreadable": unreadable}


# --------------------------------------------------------------------------- #
# hooks — AI example generator
# --------------------------------------------------------------------------- #
def _claude_text_argv(prompt: str, model: str) -> list[str]:
    """argv for `claude` as an isolated text generator.

    The prompt contains user-supplied text, so the boundary is `--tools ""` (no
    built-in tools) plus --strict-mcp-config (none of the user's MCP servers).
    Plan mode alone is not one: it still reads files and runs shell commands.
    """
    return [
        "claude", "-p", prompt, "--model", model, "--permission-mode", "plan",
        "--tools", "", "--strict-mcp-config",
        # otherwise the user's own SessionStart/Stop/... hooks fire on every run, and
        # the built-in artifacts MCP server still loads under --strict-mcp-config
        "--settings", '{"disableAllHooks": true, "enableArtifact": false}',
        "--no-session-persistence",
    ]


# Events whose hooks may be type "prompt"; the others skip or reject it.
_HOOK_PROMPT_TYPE_EVENTS = (
    "PreToolUse", "PostToolUse", "PostToolUseFailure", "PostToolBatch", "PermissionRequest",
    "PermissionDenied", "Stop", "SubagentStop", "TaskCreated", "TaskCompleted",
    "TeammateIdle", "UserPromptSubmit", "UserPromptExpansion",
)
_HOOK_IF_EVENTS = (
    "PreToolUse", "PostToolUse", "PostToolUseFailure", "PermissionRequest",
    "PermissionDenied", "PreSkillShellCommand",
)
# Events where exit code 2 stops the action.
_HOOK_EXIT2_EVENTS = (
    "PreToolUse", "UserPromptSubmit", "UserPromptExpansion", "PreSkillShellCommand", "Stop",
    "SubagentStop", "TeammateIdle", "TaskCreated", "TaskCompleted", "ConfigChange",
    "PostToolBatch", "PreCompact", "PreModelSwitch", "Elicitation", "ElicitationResult",
)

_HOOK_PROMPT = (
    "You generate ONE Claude Code hooks configuration fragment and nothing else.\n"
    "Output ONLY a compact JSON object — no prose, no explanation, no markdown fences.\n"
    "Top-level keys must be hook event names from: " + ", ".join(_HOOK_EVENTS) + ".\n"
    "Each value is an array of groups: {\"matcher\": \"Tool|Tool\", "
    "\"hooks\": [{\"type\": \"command\", \"command\": \"<shell one-liner>\"}]}.\n"
    "Matcher values: "
    + "; ".join(f"{e}={'|'.join(m)}" for e, m in _HOOK_EVENT_MATCHERS.items() if m)
    + ". Tool events match tool names (e.g. Bash, Write|Edit, mcp__.*), SubagentStart/"
    "SubagentStop agent types, FileChanged literal file names separated by |, "
    "Pre/PostModelSwitch model names, Elicitation/ElicitationResult MCP server names, "
    "UserPromptExpansion command names. Omit \"matcher\" to match everything, and always "
    "omit it for: "
    + ", ".join(e for e, m in _HOOK_EVENT_MATCHERS.items() if m is None) + ".\n"
    "Optional keys on any hook: \"timeout\" (seconds), \"statusMessage\", and \"if\": exactly one "
    "permission rule such as \"Edit(*.ts)\" or \"Bash(git *)\", allowed only on "
    + ", ".join(_HOOK_IF_EVENTS) + " (on any other event a hook with \"if\" never runs).\n"
    "Optional keys on type \"command\" only: \"async\": true (background) or \"asyncRewake\": true "
    "(background, and exit code 2 wakes Claude with stderr; use it for slow checks such as tests).\n"
    "Instead of a command, a hook may be {\"type\": \"prompt\", \"prompt\": \"<yes/no rule for a "
    "model; $ARGUMENTS is the event JSON>\"} when the request needs judgement, only on: "
    + ", ".join(_HOOK_PROMPT_TYPE_EVENTS) + " (it cannot deny a PermissionRequest).\n"
    "A command receives the hook event JSON on stdin — "
    "use `jq -r` to read fields like .tool_input.file_path or .tool_input.command.\n"
    "The command MUST be safe and non-destructive: never delete, overwrite, push, or send "
    "data anywhere; prefer read-only logging, formatting, notifications, or a deny decision.\n"
    "Logging, formatting and notification commands: end with `|| true` so a failure never "
    "gets in the way.\n"
    "Commands meant to block: never use `|| true`. Print the reason to stderr and exit 2, which "
    "blocks only on " + ", ".join(_HOOK_EXIT2_EVENTS) + ". Also set \"onFailure\": \"block\" on the "
    "hook so a crash or timeout blocks too, except on Stop, SubagentStop, TaskCompleted, "
    "TeammateIdle or with async/asyncRewake, where it has no effect. PreToolUse may instead exit 0 "
    "and print {\"hookSpecificOutput\":{\"hookEventName\":\"PreToolUse\",\"permissionDecision\":"
    "\"deny\",\"permissionDecisionReason\":\"...\"}}. PermissionRequest ignores exit 2: print "
    "{\"hookSpecificOutput\":{\"hookEventName\":\"PermissionRequest\",\"decision\":{\"behavior\":"
    "\"allow\" or \"deny\"}}}. PostToolUse cannot block, but exit 2 shows stderr to Claude.\n"
    "Example of a complete answer: {\"PostToolUse\":[{\"matcher\":\"Bash\",\"hooks\":[{\"type\":"
    "\"command\",\"command\":\"jq -r '.tool_input.command' >> ~/bash.log || true\"}]}]}\n"
    "The answer must have at least one event key with at least one hook that does what the "
    "request asks.\n"
    "Request: "
)


def _extract_json_object(text: str):
    """Pull the first balanced {...} JSON object out of model output."""
    t = (text or "").strip()
    if t.startswith("```"):
        parts = t.split("```")
        if len(parts) >= 2:
            t = parts[1]
            if t.lstrip().lower().startswith("json"):
                t = t.lstrip()[4:]
    i, j = t.find("{"), t.rfind("}")
    if i == -1 or j == -1 or j < i:
        return None
    try:
        obj = json.loads(t[i:j + 1])
    except Exception:
        return None
    if not isinstance(obj, dict):
        return None
    # models often answer in the settings.json shape, {"hooks": {...}}
    if isinstance(obj.get("hooks"), dict):
        obj = obj["hooks"]
    # keep only recognised events and well-formed groups so junk never reaches the draft
    clean = {}
    for event, groups in obj.items():
        if event not in _HOOK_EVENTS or not isinstance(groups, list):
            continue
        good = [g for g in groups
                if isinstance(g, dict) and isinstance(g.get("hooks"), list) and g["hooks"]
                and all(isinstance(h, dict) for h in g["hooks"])]
        if good:
            clean[event] = good
    return clean or None


def _classify_claude_error(stderr: str, stdout: str):
    """Map a failed `claude` run to a (reason, message) the UI can act on."""
    blob = ((stderr or "") + "\n" + (stdout or "")).lower()
    auth = (
        "not logged in", "logged out", "log in", "login", "sign in", "signed in",
        "unauthorized", "401", "invalid api key", "api key", "credential",
        "authenticate", "authentication", "setup-token", "oauth",
        "token has expired", "session has expired", "please run claude",
    )
    limit = (
        "usage limit", "rate limit", "rate-limit", "quota", "credit balance",
        "too many requests", "429", "overloaded", "insufficient", "billing",
    )
    if any(m in blob for m in auth):
        return ("not_authenticated",
                "The claude CLI is not signed in on this device. Run `claude auth login` "
                "in a terminal (or `claude setup-token` for unattended use), then try again.")
    if any(m in blob for m in limit):
        return ("usage_limit",
                "Claude is unavailable right now (usage or rate limit). Try again later.")
    return ("error", "The claude CLI returned an error — see the details below.")


@app.post("/api/hooks/generate")
def hooks_generate(payload: dict = Body(...)):
    prompt = (payload.get("prompt") or "").strip()
    if not prompt:
        raise HTTPException(400, "prompt required")
    if len(prompt) > 800:
        raise HTTPException(400, "prompt too long (max 800 chars)")
    model = (payload.get("model") or "haiku").strip()
    if not re.match(r"^[A-Za-z0-9._-]+$", model):
        raise HTTPException(400, "invalid model")

    def fail(reason, message, raw="", stderr=""):
        # 200 with ok=False so the UI can show a precise, actionable reason
        return {"ok": False, "reason": reason, "message": message,
                "hooks": None, "code": None, "raw": raw, "stderr": stderr}

    try:
        r = subprocess.run(
            _claude_text_argv(_HOOK_PROMPT + prompt, model), stdin=subprocess.DEVNULL,
            capture_output=True, text=True, timeout=120, cwd=tempfile.gettempdir(),
        )
    except FileNotFoundError:
        return fail("not_installed",
                    "The `claude` CLI isn’t installed on this machine. Install Claude Code, "
                    "or use the ready-made examples above.")
    except subprocess.TimeoutExpired:
        return fail("timeout",
                    "Generation timed out after 120s. Try again, or simplify the request.")
    except Exception as e:
        return fail("error", f"Could not run the claude CLI: {e}")

    raw = (r.stdout or "").strip()[-4000:]
    stderr = (r.stderr or "")[-2000:]
    obj = _extract_json_object(r.stdout or "")
    if obj is not None:
        return {"ok": True, "reason": "ok", "message": "", "hooks": obj,
                "code": r.returncode, "raw": raw, "stderr": stderr}
    if r.returncode == 0:
        return fail("parse_failed",
                    "claude ran but didn’t return a usable hook. See the raw output below, "
                    "or rephrase your request.", raw, stderr)
    reason, message = _classify_claude_error(r.stderr or "", r.stdout or "")
    return fail(reason, message, raw, stderr)


# --------------------------------------------------------------------------- #
# agents — AI generator (for Team roles with no teammate yet)
# --------------------------------------------------------------------------- #
_AGENT_PROMPT = (
    "You write ONE Claude Code subagent definition and nothing else.\n"
    "Output ONLY a compact JSON object (no prose, no markdown fences) with keys:\n"
    "  name        lowercase-slug handle, e.g. \"business-analyst\"\n"
    "  description  one or two sentences: what it does and WHEN to use it (this is "
    "what triggers the agent — be specific and action-oriented)\n"
    "  tools        array of tool names it needs (subset of Read, Edit, Write, Grep, "
    "Glob, Bash, WebSearch, WebFetch), or [] to inherit all\n"
    "  model        one of fable, opus, sonnet, haiku, or \"\" to inherit\n"
    "  effort       low, medium, high, xhigh, max, or \"\" to inherit\n"
    "  body         the system prompt — a few focused markdown paragraphs telling the "
    "agent how to do its job well.\n"
    "Role to design the agent for: "
)
_MODELS_OK = {"fable", "opus", "sonnet", "haiku", ""}
_EFFORT_OK = {"low", "medium", "high", "xhigh", "max", ""}


def _extract_agent_json(text: str):
    t = (text or "").strip()
    if t.startswith("```"):
        parts = t.split("```")
        if len(parts) >= 2:
            t = parts[1]
            if t.lstrip().lower().startswith("json"):
                t = t.lstrip()[4:]
    i, j = t.find("{"), t.rfind("}")
    if i == -1 or j == -1 or j < i:
        return None
    try:
        obj = json.loads(t[i:j + 1])
    except Exception:
        return None
    if not isinstance(obj, dict):
        return None
    name = re.sub(r"[^a-z0-9_-]", "-", str(obj.get("name", "")).lower()).strip("-_")[:64]
    description = str(obj.get("description") or "").strip()[:600]
    if not name or not description or not str(obj.get("body", "")).strip():
        return None
    tools = obj.get("tools") if isinstance(obj.get("tools"), list) else []
    model = str(obj.get("model", "") or "")
    effort = str(obj.get("effort", "") or "")
    max_turns = ""
    try:
        mt = int(str(obj.get("maxTurns", "")).strip())
        if mt > 0:
            max_turns = str(mt)
    except (TypeError, ValueError):
        max_turns = ""
    return {
        "name": name,
        "description": description,
        "tools": [str(t) for t in tools][:20],
        "model": model if model in _MODELS_OK else "",
        "effort": effort if effort in _EFFORT_OK else "",
        "maxTurns": max_turns,
        "body": str(obj.get("body", ""))[:10000],
    }


@app.post("/api/agents/generate")
def agents_generate(payload: dict = Body(...)):
    role = (payload.get("role") or "").strip()
    if not role:
        raise HTTPException(400, "role required")
    hint = (payload.get("hint") or "").strip()
    model = (payload.get("model") or "haiku").strip()
    if not re.match(r"^[A-Za-z0-9._-]+$", model):
        raise HTTPException(400, "invalid model")
    prompt = _AGENT_PROMPT + role[:200] + (("\nContext: " + hint[:600]) if hint else "")

    def fail(reason, message, raw=""):
        return {"ok": False, "reason": reason, "message": message, "agent": None, "raw": raw}

    try:
        r = subprocess.run(_claude_text_argv(prompt, model),
                           capture_output=True, text=True, timeout=120, cwd=tempfile.gettempdir())
    except FileNotFoundError:
        return fail("not_installed", "The `claude` CLI isn’t installed on this machine.")
    except subprocess.TimeoutExpired:
        return fail("timeout", "Generation timed out. Try again.")
    except Exception as e:
        return fail("error", f"Could not run the claude CLI: {e}")
    obj = _extract_agent_json(r.stdout or "")
    if obj is not None:
        return {"ok": True, "agent": obj}
    if r.returncode == 0:
        return fail("parse_failed", "claude ran but didn’t return a usable agent.", (r.stdout or "").strip()[-2000:])
    reason, message = _classify_claude_error(r.stderr or "", r.stdout or "")
    return fail(reason, message, (r.stdout or "").strip()[-2000:])


# --------------------------------------------------------------------------- #
# skills
# --------------------------------------------------------------------------- #
SKILLS_DIR = CLAUDE_DIR / "skills"
COMMANDS_DIR = CLAUDE_DIR / "commands"


def _parse_skill(md: Path) -> dict:
    fm, _ = _parse_frontmatter(md.read_text(encoding="utf-8", errors="ignore"))
    d = md.parent
    synced = "synced" in d.parts
    raw = fm.get("name")
    name = raw.strip("\"'") if isinstance(raw, str) else ""
    name = name or d.name
    desc = fm.get("description")
    return {
        "name": name,
        # skillOverrides key. The prefix for synced skills is the full command
        # name; the docs don't spell out the key form for them.
        "key": f"anthropic-skills:{name}" if synced else name,
        "description": desc if isinstance(desc, str) else "",
        "dir": str(d),
        "path": str(md),
        "source": "synced" if synced else "user",
    }


def _parse_command(md: Path) -> dict:
    fm, _ = _parse_frontmatter(md.read_text(encoding="utf-8", errors="ignore"))
    desc = fm.get("description")
    key = ":".join(md.relative_to(COMMANDS_DIR).with_suffix("").parts)
    return {
        "name": key, "key": key,
        "description": desc if isinstance(desc, str) else "",
        "dir": str(md.parent), "path": str(md), "source": "command",
    }


@app.get("/api/skills")
def list_skills():
    skills = []
    if SKILLS_DIR.exists():
        seen = set()
        for pat in ("SKILL.md", "skill.md"):
            for md in SKILLS_DIR.rglob(pat):
                if str(md) in seen:
                    continue
                seen.add(str(md))
                try:
                    skills.append(_parse_skill(md))
                except Exception:
                    continue
    for md in COMMANDS_DIR.rglob("*.md"):
        try:
            skills.append(_parse_command(md))
        except (OSError, ValueError):
            continue
    skills.sort(key=lambda s: (s["source"], s["name"].lower()))
    return {"skills": skills, "dir": str(SKILLS_DIR)}


@app.post("/api/skills/delete")
def delete_skill(payload: dict = Body(...)):
    d = _jail(Path(payload.get("dir") or ""))
    if SKILLS_DIR.resolve() not in d.parents:
        raise HTTPException(400, "not inside the skills directory")
    if "synced" in d.parts:
        raise HTTPException(400, "refused: synced skills are managed by sync settings")
    if not d.is_dir():
        raise HTTPException(404, "skill directory not found")
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    ts = datetime.now().strftime("%Y%m%d-%H%M%S")
    dest = BACKUP_DIR / f"skill-{d.name}-{ts}"
    shutil.copytree(d, dest)
    shutil.rmtree(d)
    return {"ok": True, "backup": str(dest)}


# --------------------------------------------------------------------------- #
# memory: delete (edit is PUT /api/memory above)
# --------------------------------------------------------------------------- #
@app.post("/api/memory/delete")
def delete_memory(payload: dict = Body(...)):
    path = _jail(Path(payload.get("path") or ""))
    if "memory" not in path.parts or not str(path).endswith(".md") or path.name == "MEMORY.md":
        raise HTTPException(400, "refused: not a deletable memory entry")
    if not path.exists():
        raise HTTPException(404, "entry not found")
    b = _backup(path)
    fname = path.name
    path.unlink()
    idx = path.parent / "MEMORY.md"
    if idx.exists():
        _backup(idx)
        lines = idx.read_text(encoding="utf-8").splitlines()
        kept = [ln for ln in lines if f"({fname})" not in ln]
        idx.write_text("\n".join(kept) + ("\n" if kept else ""), encoding="utf-8")
    return {"ok": True, "backup": b}


# --------------------------------------------------------------------------- #
# static (production): serve the built SPA if present. Mounted LAST so the
# /api routes above always win.
# --------------------------------------------------------------------------- #
_DIST = Path(__file__).resolve().parent.parent / "frontend" / "dist"
if _DIST.exists():
    app.mount("/", StaticFiles(directory=str(_DIST), html=True), name="spa")
