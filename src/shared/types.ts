import type {
  AgentEffort,
  AgentRole,
  GoalStatus,
  TicketCategory,
  TicketStatus,
} from './constants'
import type { Language } from './i18n/types'

/** Frei geformter JSON-Blob, wie er in `metadata`-Spalten liegt. */
export type JsonObject = Record<string, unknown>

export interface Project {
  id: string
  name: string
  description: string | null
  /** Absoluter Pfad des Repos auf der Platte — wird als `cwd` der Claude-CLI benutzt. */
  path: string | null
  metadata: JsonObject
  createdAt: string
  updatedAt: string
}

export interface Agent {
  id: string
  name: string
  title: string | null
  /** Erwähnungskürzel inklusive `@`, z.B. `@lena`. */
  mentionKey: string
  role: AgentRole
  systemPrompt: string
  model: string
  effort: AgentEffort
  color: string
  avatar: string | null
  /** Zugewiesene Skills — jeder Lauf bekommt genau diese über `--plugin-dir`. */
  skillIds: string[]
  createdAt: string
  updatedAt: string
}

/**
 * Anweisungspaket im Claude-Code-Sinn. Claude sieht pro Lauf nur Name und Beschreibung und
 * lädt den Inhalt erst, wenn die Beschreibung auf die Aufgabe passt.
 */
export interface Skill {
  id: string
  name: string
  /** Verzeichnis- und Aufrufname: klein, nur `[a-z0-9-]`, global eindeutig. */
  slug: string
  description: string
  /** Rumpf der `SKILL.md` ohne Frontmatter — bearbeitbar im Editor. */
  content: string
  /** Beidateien (`references/…`, `assets/…`) — liegen auf der Platte, nur anzeig- und entfernbar. */
  files: SkillFile[]
  createdAt: string
  updatedAt: string
}

export interface SkillFile {
  id: string
  /** Relativ zur `SKILL.md`, Groß- und Kleinschreibung wie beim Import — der Rumpf verweist so. */
  relPath: string
  size: number
  createdAt: string
}

/** Was ein gelesener, noch nicht gespeicherter Import enthält — Grundlage der Vorschau. */
export interface SkillImportPreview {
  token: string
  name: string
  /** Bereits normalisiert und eindeutig; beim Bestätigen wird erneut geprüft. */
  slug: string
  description: string
  contentLength: number
  files: { relPath: string; size: number }[]
}

export type McpTransport = 'http' | 'sse' | 'stdio'

/**
 * Ein externer MCP-Server. Global definiert, Projekten zugewiesen — der `name` ist zugleich
 * das Werkzeug-Präfix der CLI (`mcp__<name>__…`).
 *
 * Header- und Umgebungswerte stehen hier **nicht**: sie können Zugangsdaten enthalten, liegen
 * mit `safeStorage` verschlüsselt in der Datenbank und verlassen den Main-Prozess nie. Die
 * Oberfläche kennt nur die Schlüssel.
 */
export interface McpServer {
  id: string
  name: string
  transport: McpTransport
  /** Bei `http` und `sse`. */
  url: string | null
  /** Bei `stdio`. */
  command: string | null
  args: string[]
  headerKeys: string[]
  envKeys: string[]
  description: string
  /** Werkzeuganzahl des letzten „Prüfen"-Laufs, `null` wenn noch nie geprüft. */
  toolCount: number | null
  checkedAt: string | null
  createdAt: string
  updatedAt: string
}

/** Was der „Prüfen"-Knopf vom Server erfährt. */
export interface McpProbeResult {
  serverName: string | null
  serverVersion: string | null
  toolNames: string[]
  /**
   * Länge des `instructions`-Texts in Zeichen, `null` wenn der Server keinen mitschickt.
   * Dieser Text geht in jeden Lauf — bei Unity ist er der größte Einzelposten.
   */
  instructionsLength: number | null
  durationMs: number
}

/** Ein Agent in seiner Rolle innerhalb eines Projekts (Join über `project_agents`). */
export interface ProjectAgent extends Agent {
  projectId: string | null
  sortOrder: number
  stopped: boolean
}

export type MessageRole = 'user' | 'agent' | 'system'
export type MessageStatus = 'streaming' | 'done' | 'error' | 'stopped'

export interface MessageAttachment {
  id: string
  messageId: string | null
  ticketId: string | null
  fileName: string
  mimeType: string | null
  /** Pfad relativ zu `userData/attachments`, ausgeliefert über `attachment://`. */
  relativePath: string
  size: number
  createdAt: string
}

export interface ChatMessage {
  id: string
  projectId: string
  role: MessageRole
  agentId: string | null
  content: string
  thinking: string | null
  /** Erwähnte Agent-IDs in Reihenfolge des Auftretens. */
  mentions: string[]
  replyToId: string | null
  status: MessageStatus
  errorCode: string | null
  metadata: JsonObject
  createdAt: string
  attachments: MessageAttachment[]
}

export interface Ticket {
  id: string
  projectId: string
  number: number
  title: string
  description: string | null
  status: TicketStatus
  category: TicketCategory
  assignedAgentId: string | null
  goalId: number | null
  /** Kennung aus einem fremden System, z.B. beim JSON-Import. */
  externalId: string | null
  epicId: string | null
  /** Das Vorgaben-Dokument des Ticketsets, aus dem dieses Ticket stammt. */
  guidelinesDocumentId: string | null
  sortOrder: number
  createdAt: string
  updatedAt: string
}

export type TicketAuthorType = 'user' | 'agent'

export interface TicketComment {
  id: string
  ticketId: string
  authorType: TicketAuthorType
  agentId: string | null
  content: string
  createdAt: string
}

export interface TicketDetail extends Ticket {
  comments: TicketComment[]
  /** IDs der Tickets, von denen dieses Ticket abhängt. */
  dependencies: string[]
  /** IDs der Tickets, die auf dieses Ticket warten. */
  dependents: string[]
  attachments: MessageAttachment[]
  /**
   * Die Dateien, die am Epic desselben Vorhabens hängen und für dieses Ticket mitgelten —
   * getrennt von `attachments`, weil sie nicht an diesem Ticket hängen und hier auch nicht
   * entfernt werden können. Sie stehen genau so im Prompt des Agenten.
   */
  inheritedAttachments: MessageAttachment[]
}

export interface ProjectDocument {
  id: string
  projectId: string
  title: string
  content: string
  createdByAgentId: string | null
  updatedByAgentId: string | null
  createdAt: string
  updatedAt: string
}

export type MemorySource = 'agent' | 'user'

export interface AgentMemory {
  id: number
  agentId: string
  projectId: string | null
  key: string
  value: string
  /** 1 = beiläufig, 2 = normal, 3 = wichtig. */
  importance: number
  source: MemorySource
  accessCount: number
  lastAccessedAt: string | null
  createdAt: string
  updatedAt: string
}

export type GoalMode = 'ai' | 'selected'

export interface Goal {
  id: number
  projectId: string
  title: string
  description: string | null
  mode: GoalMode
  status: GoalStatus
  phase: string | null
  specDocumentId: string | null
  selectedAgentIds: string[]
  checkpoint: JsonObject | null
  retryCount: number
  errorType: string | null
  errorMessage: string | null
  createdAt: string
  updatedAt: string
  completedAt: string | null
  /**
   * Gesetzt heißt: weggeräumt. Das Vorhaben steht nicht mehr in der aktiven Liste und seine
   * Tickets nicht mehr auf dem Board, bleibt aber im Archiv lesbar, bis der Nutzer es dort
   * löscht. Bewusst getrennt von `status` — siehe Migration 012.
   */
  archivedAt: string | null
}

/** Ein archiviertes Vorhaben mit den Zahlen, die die Archivliste zeigt. */
export interface ArchivedGoal {
  goal: Goal
  ticketCount: number
  doneCount: number
  /** Tickets, die beim Archivieren offen geblieben sind — bei Auto-Archivierung immer 0. */
  openCount: number
  /** Dateien unter `userData/attachments`, die ein Löschen mitnehmen würde. */
  attachmentCount: number
  commentCount: number
}

export type GoalLogStatus = 'running' | 'success' | 'failed'

export interface GoalLogEntry {
  id: number
  goalId: number
  phase: string | null
  agentId: string | null
  ticketId: string | null
  message: string
  status: GoalLogStatus
  createdAt: string
}

/** Wiederverwendbare Claude-CLI-Session, damit der Prompt-Cache warm bleibt. */
export interface ClaudeSession {
  scopeKey: string
  sessionId: string
  cwd: string | null
  turnCount: number
  createdAt: string
  lastUsedAt: string
}

export interface ClaudeStatus {
  available: boolean
  path: string | null
  version: string | null
  error: string | null
  checkedAt: string
}

export interface AppSettings {
  claudePath: string | null
  minimizeToTray: boolean
  notificationsEnabled: boolean
  /** Sprache der Oberfläche und der Texte, die der Main-Prozess erzeugt. */
  language: Language
  /**
   * Ob Agenten von sich aus Tests schreiben und ausführen dürfen. Standardmäßig aus: der
   * Zurückhaltungsblock verbietet es dann zusätzlich in Großschreibung.
   */
  agentsMayWriteTests: boolean
  /** Fernzugriff-Brücke. Standardmäßig aus — ohne Schalter lauscht nichts. */
  remoteEnabled: boolean
  remotePort: number
  /** Verzeichnis mit dem Bau der Weboberfläche; leer heißt `userData/webui`. */
  webuiPath: string | null
  /** APNs-Versand. Standardmäßig aus — ohne Schalter wird nichts gebaut und nichts geschickt. */
  pushEnabled: boolean
  /** `auto` nimmt die Umgebung, die das Gerät bei der Anmeldung genannt hat. */
  pushEnvironment: PushEnvironmentChoice
  pushTriggers: PushTriggers
  /**
   * Start bei der Anmeldung. Standardmäßig aus und nur in der gepackten App wirksam —
   * im Entwicklungsbetrieb zeigte der Eintrag auf die Electron-Hülle.
   */
  openAtLogin: boolean
  /**
   * Der MCP-Konnektor für claude.ai. Standardmäßig aus — eingeschaltet lauscht ein eigener
   * Server auf {@link connectorPort}, erreichbar aus dem Internet über den Tunnel, geschützt
   * allein durch das Geheimnis im Pfad.
   */
  connectorEnabled: boolean
  connectorPort: number
  /** Öffentliche Basisadresse des Tunnels; leer heißt `https://mcp.eneskul.com`. */
  connectorPublicUrl: string | null
}

/** APNs kennt zwei getrennte Welten mit getrennten Gerätetoken. */
export type PushEnvironment = 'sandbox' | 'production'

export type PushEnvironmentChoice = 'auto' | PushEnvironment

/**
 * Welche Anlässe eine Meldung wert sind. `chatDone` ist aus: ein beendeter Agentenlauf im
 * Chat kommt oft genug, dass daraus sonst Dauerfeuer wird.
 */
export interface PushTriggers {
  goalDone: boolean
  goalFailed: boolean
  goalCancelled: boolean
  ticketStuck: boolean
  rateLimit: boolean
  chatDone: boolean
  liveActivity: boolean
  /** A3: ein Agent hat eine Rückfrage gestellt und wartet auf eine Antwort. */
  questionAsked: boolean
}

/**
 * Ein angemeldetes iPhone. Der Gerätetoken ist kein Geheimnis des Developer-Kontos und bleibt
 * sichtbar — die Oberfläche braucht ihn als Schlüssel zum Entfernen. Das Activity-Token
 * verlässt den Main-Prozess nicht, von ihm kommt nur zurück, ob es da ist.
 */
export interface PushDevice {
  deviceToken: string
  bundleId: string
  environment: PushEnvironment
  hasActivityToken: boolean
  registeredAt: string
  /** Zeitstempel des letzten Kontakts, also der letzten Anmeldung.  */
  lastSeenAt: string
  lastPushAt: string | null
  lastPushKind: string | null
  lastPushError: string | null
}

/**
 * Laufzeitzustand des Versands, nicht gespeichert. `.p8`, Key-ID und Team-ID stehen hier
 * **nicht** — sie gehen nie über IPC zurück, nur die Auskunft, ob sie hinterlegt sind.
 */
export interface PushStatus {
  enabled: boolean
  /** Alle drei Angaben liegen vor, der Versand kann also überhaupt losgehen. */
  configured: boolean
  hasKey: boolean
  hasKeyId: boolean
  hasTeamId: boolean
  /** Dateiname des hinterlegten `.p8` — zur Wiedererkennung, nicht sein Inhalt. */
  keyFileName: string | null
  deviceCount: number
  lastSentAt: string | null
  lastError: string | null
  safeStorageAvailable: boolean
}

/** Status und Geräteliste in einem Zug — so kommt beides beim Ereignis `push.changed` an. */
export interface PushSnapshot {
  status: PushStatus
  devices: PushDevice[]
}

/**
 * Laufzeitzustand des claude.ai-Konnektors, nicht gespeichert. `url` enthält das Geheimnis —
 * deshalb ist `connector.status` über die Fernzugriff-Brücke gesperrt.
 */
export interface ConnectorStatus {
  enabled: boolean
  running: boolean
  port: number | null
  /** Die vollständige Adresse für claude.ai, mit Geheimnis im Pfad. */
  url: string
  /** Dieselbe Adresse auf 127.0.0.1 — zum Prüfen ohne Tunnel. `null`, solange nichts läuft. */
  localUrl: string | null
  publicBase: string
  callCount: number
  lastCallAt: string | null
  lastCallTool: string | null
  lastCallOutcome: string | null
  error: string | null
}

/** Laufzeitzustand der Fernzugriff-Brücke, nicht gespeichert. */
export interface RemoteStatus {
  enabled: boolean
  running: boolean
  port: number | null
  /** Adressen zum Abtippen am Telefon, inklusive Port und Schema. */
  addresses: string[]
  clientCount: number
  staticRoot: string
  contractVersion: string
  error: string | null
}

/**
 * Wo die Aktualisierung steht. `unsupported` heißt: die App läuft nicht gepackt, es gibt also
 * gar keinen Release-Kanal. `ready` heißt: die neue Version liegt fertig auf der Platte und
 * wird beim nächsten Beenden eingespielt — erzwungen wird dieses Beenden nie.
 */
export type UpdateState =
  | 'unsupported'
  | 'idle'
  | 'checking'
  | 'downloading'
  | 'ready'
  | 'error'

/** Laufzeitzustand der Aktualisierung, nicht gespeichert. */
export interface UpdateStatus {
  supported: boolean
  state: UpdateState
  currentVersion: string
  /** Version, die bereitliegt oder geladen wird; `null`, solange es keine gibt. */
  availableVersion: string | null
  /** Fortschritt in Prozent, nur während `downloading`. */
  downloadPercent: number | null
  lastCheckedAt: string | null
  error: string | null
  /**
   * Wie viele Läufe und Vorhaben gerade arbeiten. Solange das über null steht, wird zum
   * Neustart nicht gedrängt — und der Knopf bleibt gesperrt.
   */
  busyCount: number
}

export interface AppInfo {
  name: string
  version: string
  electronVersion: string
  platform: string
  databasePath: string
  databaseDirectory: string
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export interface LogEntry {
  id: string
  level: LogLevel
  scope: string
  message: string
  data: JsonObject | null
  timestamp: string
}

/** Laufzeitzustand eines Agenten im Chat, getrennt von der Nachricht selbst. */
export type AgentActivity = 'idle' | 'thinking' | 'writing' | 'tool' | 'error'

export interface AgentStatusUpdate {
  projectId: string
  agentId: string
  activity: AgentActivity
  detail: string | null
  messageId: string | null
}

/**
 * Wie ein Lauf geendet hat. `aborted` ist kein Fehler, sondern ein Abbruch durch den Nutzer,
 * und `rate_limited` ist noch kein Ende: nach der Pause läuft derselbe Schritt als neuer Lauf.
 */
export type RunOutcome = 'done' | 'aborted' | 'failed' | 'rate_limited'

/**
 * Eine Zeile der Live-Übersicht: ein Lauf, der gerade läuft. Projekt-, Agenten-, Vorhaben-
 * und Ticketname stehen mit drin, weil die Übersicht alle Projekte gleichzeitig zeigt und
 * sonst für jede Zeile nachladen müsste.
 */
export interface ActiveRun {
  id: string
  projectId: string
  projectName: string
  agentId: string
  agentName: string
  model: string
  /** Woher der Lauf kommt: `chat`, `goal-worker`, `goal-spec`, `goal-review`, … */
  label: string | null
  goalId: number | null
  goalTitle: string | null
  ticketId: string | null
  ticketNumber: number | null
  ticketTitle: string | null
  startedAt: string
  /** Beschriftung des laufenden Werkzeugs; `null`, solange der Agent überlegt. */
  tool: string | null
  /** Seit wann dieser Werkzeugzustand anhält. */
  toolSince: string
  /**
   * Die Rückfrage, auf deren Antwort dieser Lauf wartet (A3). Ein wartender Lauf ist beendet,
   * bleibt in der Übersicht aber stehen — sonst wäre er von einem fertigen nicht zu
   * unterscheiden. `null`, solange der Lauf selbst arbeitet.
   */
  waitingQuestionId: string | null
  /** Seit wann gewartet wird. Die Laufzeitspalte zählt dann ab hier, nicht ab `startedAt`. */
  waitingSince: string | null
}

export type { AgentEffort, AgentRole, GoalStatus, TicketCategory, TicketStatus }

// ---------------------------------------------------------------------------
// A3 — Rückfragen
// ---------------------------------------------------------------------------

/**
 * `open` wartet auf eine Antwort, `answered` hat eine, `discarded` hat der Nutzer verworfen
 * und `expired` ist unbeantwortet geschlossen worden (Rückfragen nach sieben Tagen,
 * Freigaben nach 24 Stunden).
 */
export type QuestionStatus = 'open' | 'answered' | 'discarded' | 'expired'

/**
 * Was in der Zeile steht. `question` ist die Rückfrage eines Agenten aus einem wartenden
 * Lauf (A3), `approval` eine Freigabe: etwas von außen Angefragtes, das erst geschieht, wenn
 * Enes „Erlauben" wählt. Beide liegen in derselben Tabelle und erscheinen an derselben
 * Stelle — unterschiedlich ist nur, was die Antwort auslöst.
 */
export type QuestionKind = 'question' | 'approval'

/**
 * Woher eine Freigabe stammt. Bisher gibt es genau eine Herkunft; der Typ steht hier,
 * damit die Anzeige sie benennen kann, ohne zu raten.
 */
export type ApprovalOrigin = 'connector'

/**
 * Die Aktion einer Freigabe: ein Vorhaben über die vorhandenen Tickets starten. Ausgeführt
 * wird sie über **denselben** Weg, den die Oberfläche benutzt
 * (`goals.startFromTickets`) — eine zweite Startlogik gibt es nicht.
 */
export interface GoalStartApprovalAction {
  type: 'goal.startFromTickets'
  origin: ApprovalOrigin
  projectId: string
  /** Titel des Epics bzw. des Vorhabens, wie die Freigabe ihn anzeigt. */
  title: string
  ticketIds: string[]
  /** Nummer des Epics, falls die Anfrage über ein Epic kam. */
  epicNumber: number | null
  /** Die Agentenauswahl, genau wie sie `startFromTickets` bekommt. */
  selectedAgentIds: string[]
  /** Lesbare Namen der gewählten Agenten — für die Anzeige der Freigabe. */
  agentLabels: string[]
}

/** Enes' Entscheidung über eine Freigabe. Es gibt genau diese zwei Wege. */
export type ApprovalDecision = 'allow' | 'deny'

/** Was aus einer freigegebenen Aktion wurde. */
export interface ApprovalResult {
  goalId?: number
  error?: string
}

/**
 * Eine Rückfrage eines Agenten. Sie ist der ganze Zustand eines wartenden Laufs: der Lauf
 * selbst endet, sobald die Frage angelegt ist, und wird aus dieser Zeile heraus später
 * wieder aufgenommen.
 */
export interface AgentQuestion {
  id: string
  projectId: string
  /**
   * Der fragende Agent. `null` nur bei einer Freigabe: die kommt von außen, nicht aus einem
   * Lauf, und wird deshalb auch nicht mit einem Agenten fortgesetzt.
   */
  agentId: string | null
  kind: QuestionKind
  /** Bei `kind: 'approval'` die Aktion, die „Erlauben" ausführt; sonst `null`. */
  action: GoalStartApprovalAction | null
  /** Was die ausgeführte Aktion ergeben hat; sonst `null`. */
  actionResult: ApprovalResult | null
  /** Scope des fragenden Laufs; beide `null` heißt, die Frage kam aus dem Chat. */
  goalId: number | null
  ticketId: string | null
  /** Nummer des Tickets, mitgelesen zur Anzeige. `null`, wenn die Frage an keinem hängt. */
  ticketNumber: number | null
  question: string
  /** Was der Agent zur Lage gesagt hat — damit die Frage ohne Rückblick zu beantworten ist. */
  context: string | null
  /** Vorgeschlagene Antworten, höchstens sechs. Freitext bleibt immer möglich. */
  options: string[]
  status: QuestionStatus
  answer: string | null
  askedAt: string
  answeredAt: string | null
  /** Ab diesem Zeitpunkt gilt die Frage als unbeantwortet geschlossen. */
  expiresAt: string
}
