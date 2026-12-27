import type { Agent, CatalogEntry, CliResult, FinishedSession, InstalledPlugin, McpServer, MemoryGroup, Meta, Project, RunningProc, SandboxStats, SandboxStatus, Scope, Session, SessionAgent, Settings, Skill, SystemInfo, Worker } from "./types";

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function j<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try {
      const b = await res.json();
      if (b?.detail) msg = typeof b.detail === "string" ? b.detail : JSON.stringify(b.detail);
    } catch { /* ignore */ }
    throw new ApiError(msg, res.status);
  }
  return res.json() as Promise<T>;
}

const H = { "Content-Type": "application/json" };

export const api = {
  meta: () => fetch("/api/meta").then((r) => j<Meta>(r)),
  system: () => fetch("/api/system").then((r) => j<SystemInfo>(r)),

  scopes: () => fetch("/api/scopes").then((r) => j<{ scopes: Scope[] }>(r)),
  getSettings: (path?: string) =>
    fetch("/api/settings" + (path ? `?path=${encodeURIComponent(path)}` : "")).then(
      (r) => j<{ data: Settings; raw: string; path: string; exists?: boolean; rev: string }>(r)
    ),
  saveSettings: (data: Settings, path?: string, rev?: string) =>
    fetch("/api/settings", { method: "PUT", headers: H, body: JSON.stringify({ data, path, rev }) }).then(
      (r) => j<{ ok: boolean; backup: string | null; path: string; rev: string }>(r)
    ),
  saveSettingsRaw: (raw: string, path?: string) =>
    fetch("/api/settings", { method: "PUT", headers: H, body: JSON.stringify({ raw, path }) }).then(
      (r) => j<{ ok: boolean; backup: string | null; path: string }>(r)
    ),

  projects: () => fetch("/api/projects").then((r) => j<{ projects: Project[] }>(r)),
  listAgents: (dir?: string) =>
    fetch("/api/agents" + (dir ? `?dir=${encodeURIComponent(dir)}` : "")).then(
      (r) => j<{ agents: Agent[]; dir: string }>(r)
    ),
  saveAgent: (name: string, data: Partial<Agent>, dir?: string) =>
    fetch(`/api/agents/${encodeURIComponent(name)}`, {
      method: "PUT",
      headers: H,
      body: JSON.stringify({ ...data, dir }),
    }).then((r) => j<{ ok: boolean; agent: Agent }>(r)),
  deleteAgent: (name: string, path: string, dir?: string) =>
    fetch(`/api/agents/${encodeURIComponent(name)}?path=${encodeURIComponent(path)}` + (dir ? `&dir=${encodeURIComponent(dir)}` : ""), {
      method: "DELETE",
    }).then((r) => j<{ ok: boolean }>(r)),

  getMemory: () => fetch("/api/memory").then((r) => j<{ groups: MemoryGroup[]; customDirs: { settings: string; dir: string }[] }>(r)),
  saveMemory: (path: string, content: string) =>
    fetch("/api/memory", { method: "PUT", headers: H, body: JSON.stringify({ path, content }) }).then(
      (r) => j<{ ok: boolean; frontmatterKept: boolean }>(r)
    ),
  deleteMemory: (path: string) =>
    fetch("/api/memory/delete", { method: "POST", headers: H, body: JSON.stringify({ path }) }).then(
      (r) => j<{ ok: boolean; backup: string | null }>(r)
    ),

  listSkills: () => fetch("/api/skills").then((r) => j<{ skills: Skill[]; dir: string }>(r)),
  deleteSkill: (dir: string) =>
    fetch("/api/skills/delete", { method: "POST", headers: H, body: JSON.stringify({ dir }) }).then(
      (r) => j<{ ok: boolean; backup: string }>(r)
    ),

  backups: () => fetch("/api/backups").then((r) => j<{ backups: any[] }>(r)),

  sessions: (offset = 0, limit = 20) =>
    fetch(`/api/sessions?offset=${offset}&limit=${limit}`).then(
      (r) => j<{ sessions: Session[]; running: RunningProc[]; total: number; offset: number; limit: number; workingTotal: number; source: "agents" | "ps" }>(r)
    ),

  activity: () => fetch("/api/activity").then((r) => j<{ workers: Worker[]; count: number; finished: FinishedSession[]; source: "agents" | "ps"; now: string }>(r)),
  sessionAgents: (session: string) =>
    fetch(`/api/activity/agents?session=${encodeURIComponent(session)}`).then((r) => j<{ agents: SessionAgent[]; total: number; working: number; waiting: number; hold: number }>(r)),
  stopSession: (target: { id: string } | { pid: number }) =>
    fetch("/api/sessions/stop", { method: "POST", headers: H, body: JSON.stringify(target) }).then(
      (r) => j<{ ok: boolean; id?: string; pid?: number; signal?: string; note?: string }>(r)
    ),
  respawnSession: (id: string) =>
    fetch("/api/sessions/respawn", { method: "POST", headers: H, body: JSON.stringify({ id }) }).then(
      (r) => j<{ ok: boolean; id: string }>(r)
    ),

  listWorkflows: (claudeDir?: string) =>
    fetch("/api/workflows" + (claudeDir ? `?claudeDir=${encodeURIComponent(claudeDir)}` : "")).then(
      (r) => j<{ workflows: { name: string; path: string; description: string }[]; dir: string }>(r)
    ),
  readWorkflow: (name: string, claudeDir?: string) =>
    fetch(`/api/workflows/read?name=${encodeURIComponent(name)}` + (claudeDir ? `&claudeDir=${encodeURIComponent(claudeDir)}` : "")).then(
      (r) => j<{ name: string; content: string; meta: any | null }>(r)
    ),
  saveWorkflow: (name: string, content: string, claudeDir?: string, meta?: any) =>
    fetch("/api/workflows/save", { method: "POST", headers: H, body: JSON.stringify({ name, content, claudeDir, meta }) }).then(
      (r) => j<{ ok: boolean; path: string; backup: string | null }>(r)
    ),
  deleteWorkflow: (name: string, claudeDir?: string) =>
    fetch("/api/workflows/delete", { method: "POST", headers: H, body: JSON.stringify({ name, claudeDir }) }).then(
      (r) => j<{ ok: boolean; backup: string | null }>(r)
    ),
  generateAgent: (role: string, hint?: string) =>
    fetch("/api/agents/generate", { method: "POST", headers: H, body: JSON.stringify({ role, hint }) }).then(
      (r) => j<{ ok: boolean; reason?: string; message?: string; agent: { name: string; description: string; tools: string[]; model: string; effort: string; maxTurns?: string; body: string } | null; raw?: string }>(r)
    ),

  sandboxStatus: () => fetch("/api/sandbox/status").then((r) => j<SandboxStatus>(r)),
  sandboxStats: () => fetch("/api/sandbox/stats").then((r) => j<SandboxStats>(r)),
  sandboxWorkerStart: (workdir: string) =>
    fetch("/api/sandbox/worker/start", { method: "POST", headers: H, body: JSON.stringify({ workdir }) }).then(
      (r) => j<{ ok: boolean; pid?: number; workdir?: string; log?: string; note?: string; pids?: number[] }>(r)
    ),
  sandboxWorkerStop: () =>
    fetch("/api/sandbox/worker/stop", { method: "POST", headers: H, body: JSON.stringify({}) }).then(
      (r) => j<{ ok: boolean; stopped?: number[]; note?: string }>(r)
    ),

  pluginCatalog: () => fetch("/api/plugins/catalog").then((r) => j<{ catalog: CatalogEntry[]; error: string }>(r)),
  installedPlugins: () => fetch("/api/plugins/installed").then((r) => j<{ plugins: InstalledPlugin[] }>(r)),
  installPlugin: (spec: string, path?: string) =>
    fetch("/api/plugins/install", { method: "POST", headers: H, body: JSON.stringify({ spec, path }) }).then(
      (r) => j<CliResult>(r)
    ),
  updatePlugin: (spec: string, path?: string) =>
    fetch("/api/plugins/update", { method: "POST", headers: H, body: JSON.stringify({ spec, path }) }).then(
      (r) => j<CliResult>(r)
    ),
  addMarketplace: (source: string) =>
    fetch("/api/marketplaces/add", { method: "POST", headers: H, body: JSON.stringify({ source }) }).then(
      (r) => j<CliResult>(r)
    ),
  uninstallPlugin: (spec: string, path?: string, keepData = false) =>
    fetch("/api/plugins/uninstall", { method: "POST", headers: H, body: JSON.stringify({ spec, path, keepData }) }).then(
      (r) => j<CliResult>(r)
    ),
  updateMarketplace: (name: string) =>
    fetch("/api/marketplaces/update", { method: "POST", headers: H, body: JSON.stringify({ name }) }).then(
      (r) => j<CliResult>(r)
    ),
  removeMarketplace: (name: string) =>
    fetch("/api/marketplaces/remove", { method: "POST", headers: H, body: JSON.stringify({ name }) }).then(
      (r) => j<CliResult>(r)
    ),

  mcpServers: () => fetch("/api/mcp").then((r) => j<{ servers: McpServer[]; unreadable: string[] }>(r)),

  generateHook: (prompt: string) =>
    fetch("/api/hooks/generate", { method: "POST", headers: H, body: JSON.stringify({ prompt }) }).then(
      (r) => j<{ ok: boolean; reason: string; message: string; code: number | null; hooks: Record<string, any> | null; raw: string; stderr: string }>(r)
    ),
};
