export type PermList = "allow" | "deny" | "ask";

export interface Settings {
  [key: string]: any;
  permissions?: {
    allow?: string[];
    deny?: string[];
    ask?: string[];
    defaultMode?: string;
    additionalDirectories?: string[];
    blockReadsOutsideWorkingDirectories?: boolean;
    blockWritesOutsideWorkingDirectories?: boolean;
  };
  sandbox?: {
    [key: string]: unknown;
    enabled?: boolean;
    failIfUnavailable?: boolean;
    autoAllowBashIfSandboxed?: boolean;
    allowUnsandboxedCommands?: boolean;
    excludedCommands?: string[];
    filesystem?: { [key: string]: unknown; allowWrite?: string[]; denyRead?: string[] };
    network?: { [key: string]: unknown; allowedDomains?: string[]; deniedDomains?: string[] };
  };
  autoMemoryEnabled?: boolean;
  cleanupPeriodDays?: number;
  disableWorkflows?: boolean;
  env?: Record<string, string>;
  enabledPlugins?: Record<string, boolean>;
  extraKnownMarketplaces?: Record<string, any>;
  syncClaudeAiPlugins?: boolean;
  skillOverrides?: Record<string, string>;
  syncClaudeAiSkills?: boolean;
  hooks?: Record<string, any>;
  model?: string;
  effortLevel?: string;
  autoCompactEnabled?: boolean;
  autoCompactWindow?: number;
  // Ultra & Workflow / multi-agent orchestration
  ultracode?: boolean;
  workflowSizeGuideline?: string;
  skipWorkflowUsageWarning?: boolean;
  skipDangerousModePermissionPrompt?: boolean;
  switchModelsOnFlag?: boolean;
  teammateMode?: string;
  crossSessionInbound?: string;
  agentPushNotifEnabled?: boolean;
  inputNeededNotifEnabled?: boolean;
  askUserQuestionTimeout?: string | number;
  fallbackModel?: string[];
  modelSettings?: Record<string, { effortLevel?: string; maxEffortLevel?: string; autoCompactWindow?: number | "auto" }>;
}

export interface Agent {
  name: string;
  description: string;
  tools: string[];
  model: string;
  effort: string;
  maxTurns: string;
  body: string;
  path: string;
  source: string;
  disallowedTools: string[];
  permissionMode: string;
  skills: string[];
  memory: string;
  isolation: string;
  background: boolean;
  color: string;
  // frontmatter keys the panel has no control for; a save keeps their lines as they are
  otherKeys?: string[];
  // new agents only: file whose frontmatter this one starts from
  copyFrom?: string;
}

export interface MemoryEntry {
  file: string;
  name: string;
  description: string;
  type: string;
  modified: string;
  body: string;
  /** the whole file, frontmatter included — what the editor must round-trip */
  raw: string;
  path: string;
}

export interface MemoryGroup {
  project: string;
  dir: string;
  index: string;
  indexPath: string;
  entries: MemoryEntry[];
}

export interface Session {
  id: string;
  projectDir: string;
  project: string;
  path: string;
  mtime: string;
  ageSec: number;
  size: number;
  events: number;
  name: string;
  title: string;
  working: boolean;
  live: boolean;
  waiting: boolean;
  bgId: string;
}

export interface RunningProc {
  key: string;
  /** null for a background session that has no process right now */
  pid: number | null;
  uptimeSec: number;
  cwd: string;
  encoded: string;
  kind: "interactive" | "background" | "";
  bgId: string;
  sessionId: string;
  name: string;
  state: string;
  status: string;
  waitingFor: string;
}

export interface FinishedSession {
  key: string;
  bgId: string;
  name: string;
  state: "done" | "failed" | "stopped" | string;
  cwd: string;
  startedSec: number;
  firstTask: string;
}

export interface Worker {
  key: string;
  pid: number | null;
  kind: "interactive" | "background" | "";
  bgId: string;
  state: string;
  waitingFor: string;
  name: string;
  cwd: string;
  project: string;
  uptimeSec: number;
  sessionId: string;
  firstTask: string;
  ageSec: number | null;
  status: "working" | "waiting" | "idle" | "stale" | string;
  phase: string;
  currentTask: string;
  lastText: string;
  lastTool: string;
  recentTools: string[];
  steps?: { tool: string; detail: string }[];
  subagent?: { type: string; task: string } | null;
  model: string;
  tokensIn: number;
  tokensOut: number;
}

export interface SessionAgent {
  type: string;
  count: number;
  tasks: string[];
  color: string;
  model: string;
  running: boolean;
  status: "working" | "waiting" | "hold" | string;
  ago: number;
}

export interface CatalogEntry {
  marketplace: string;
  sourceType: string;
  location: string;
  readable: boolean;
  plugins: { name: string; description: string; key: string }[];
}

export interface InstalledPlugin {
  id: string;
  version: string;
  scope: "user" | "project" | "local" | "managed" | "synced" | "session" | string;
  enabled: boolean;
  reachable: boolean; // the panel can update or uninstall this installation
  projectPath?: string;
  lastUpdated?: string;
  errors?: string[];
  notes?: string[];
  hasUserConfig?: boolean;
  displayName?: string;
}

export interface McpServer {
  name: string;
  scope: "user" | "local" | "project";
  project: string;
  projectPath: string;
  type: string;
  target: string;
}

export interface Skill {
  name: string;
  key: string; // name used in settings.skillOverrides
  description: string;
  dir: string;
  path: string;
  source: "user" | "synced" | "command" | string;
}

export interface CliResult {
  ok: boolean;
  code: number;
  stdout: string;
  stderr: string;
}

export interface Project {
  id: string;
  label: string;
  isGlobal: boolean;
  projectDir: string;
  claudeDir: string;
  agentDir: string;
  hasClaude: boolean;
  hasSettings: boolean;
  agentCount: number;
}

export interface Scope {
  id: string;
  path: string;
  label: string;
  kind: "user" | "project" | "local" | string;
  project: string;
  exists: boolean;
}

export interface SystemInfo {
  cpu: { logical: number; physical: number; model: string };
  mem: { totalGB: number; availGB: number };
  load1: number;
  recommended: Record<string, number>;
  detail: { logical: number; totalGB: number; wfCpu: number; wfRam: number; subCpu: number; subRam: number; subDefault: number };
  sandboxDeps: { bwrap: boolean; socat: boolean } | null;   // null: not needed on this OS
}

export interface SandboxStatus {
  antInstalled: boolean;
  antVersion: string | null;
  apiKey: boolean;
  envId: string;
  envKey: boolean;
  workerRunning: boolean;
  workerPids: number[];
  os: string;
  defaultWorkdir: string;
  installCmd: string;
  installNote: string;
  docsUrl: string;
  logPath: string;
}

export interface SandboxStats {
  configured: boolean;
  reason?: string;
  ok?: boolean;
  error?: string;
  workersPolling?: number;
  raw?: any;
}

export interface Meta {
  claudeVersion: string;
  models: string[];
  sessionModels: string[];
  currentModels: string[];
  efforts: string[];
  settingsEfforts: string[];
  modes: string[];
  toolNames: string[];
  hookEvents: string[];
  hookMatchers: Record<string, string[] | null>;
  paths: Record<string, string>;
}
