import { z } from 'zod'

/**
 * Contract-First: Jeder IPC-Kanal ist hier genau einmal beschrieben — Request und Response
 * als Zod-Schema. Main-Handler und Renderer werden gegen diesen Vertrag gebaut und können
 * deshalb unabhängig voneinander entstehen.
 */

// ---------------------------------------------------------------------------
// Bausteine
// ---------------------------------------------------------------------------

export const jsonObjectSchema = z.record(z.string(), z.unknown())

export const okSchema = z.object({ ok: z.literal(true) })

export const agentRoleSchema = z.enum(['worker', 'planner', 'pm', 'reviewer'])
export const agentEffortSchema = z.enum(['low', 'medium', 'high', 'xhigh', 'max'])
export const messageRoleSchema = z.enum(['user', 'agent', 'system'])
export const messageStatusSchema = z.enum(['streaming', 'done', 'error', 'stopped'])
export const ticketStatusSchema = z.enum(['open', 'in_progress', 'done'])
export const ticketCategorySchema = z.enum([
  'bug',
  'feature',
  'task',
  'improvement',
  'documentation',
  'question',
  'epic',
])
export const ticketAuthorTypeSchema = z.enum(['user', 'agent'])
export const memorySourceSchema = z.enum(['agent', 'user'])
export const mcpTransportSchema = z.enum(['http', 'sse', 'stdio'])
export const goalModeSchema = z.enum(['ai', 'selected'])
export const goalStatusSchema = z.enum([
  'pending',
  'planning',
  'in_progress',
  'reviewing',
  'done',
  'cancelled',
  'failed',
])
export const goalLogStatusSchema = z.enum(['running', 'success', 'failed'])
export const logLevelSchema = z.enum(['debug', 'info', 'warn', 'error'])
export const agentActivitySchema = z.enum(['idle', 'thinking', 'writing', 'tool', 'error'])
export const changeActionSchema = z.enum(['created', 'updated', 'removed'])
export const pushEnvironmentSchema = z.enum(['sandbox', 'production'])
export const pushEnvironmentChoiceSchema = z.enum(['auto', 'sandbox', 'production'])

// ---------------------------------------------------------------------------
// Entitäten
// ---------------------------------------------------------------------------

export const projectSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  path: z.string().nullable(),
  metadata: jsonObjectSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
})

/**
 * Ein gespeichertes Projekt plus Hinweis, falls der hinterlegte Pfad nicht existiert oder
 * kein Verzeichnis ist. Gespeichert wird trotzdem — die UI zeigt den Hinweis nur an.
 */
export const projectSaveResultSchema = projectSchema.extend({
  pathWarning: z.string().nullable(),
})

export const agentSchema = z.object({
  id: z.string(),
  name: z.string(),
  title: z.string().nullable(),
  mentionKey: z.string(),
  role: agentRoleSchema,
  systemPrompt: z.string(),
  model: z.string(),
  effort: agentEffortSchema,
  color: z.string(),
  avatar: z.string().nullable(),
  skillIds: z.array(z.string()),
  createdAt: z.string(),
  updatedAt: z.string(),
})

export const skillFileSchema = z.object({
  id: z.string(),
  relPath: z.string(),
  size: z.number(),
  createdAt: z.string(),
})

export const skillSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  description: z.string(),
  content: z.string(),
  files: z.array(skillFileSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
})

export const skillImportPreviewSchema = z.object({
  token: z.string(),
  name: z.string(),
  slug: z.string(),
  description: z.string(),
  contentLength: z.number(),
  files: z.array(z.object({ relPath: z.string(), size: z.number() })),
})

/**
 * Ein externer MCP-Server. Header- und Umgebungswerte fehlen hier mit Absicht: sie können
 * Zugangsdaten enthalten, liegen verschlüsselt in der Datenbank und gehen nie über IPC zurück.
 */
export const mcpServerSchema = z.object({
  id: z.string(),
  name: z.string(),
  transport: mcpTransportSchema,
  url: z.string().nullable(),
  command: z.string().nullable(),
  args: z.array(z.string()),
  headerKeys: z.array(z.string()),
  envKeys: z.array(z.string()),
  description: z.string(),
  toolCount: z.number().nullable(),
  checkedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
})

export const mcpProbeResultSchema = z.object({
  serverName: z.string().nullable(),
  serverVersion: z.string().nullable(),
  toolNames: z.array(z.string()),
  instructionsLength: z.number().nullable(),
  durationMs: z.number(),
})

/**
 * Ein Schlüssel-Wert-Paar für Header oder Umgebung. `value: null` heißt „unverändert" — die
 * Oberfläche kennt gespeicherte Werte nicht und schickt nur geänderte mit. Schlüssel, die
 * fehlen, werden gelöscht.
 */
export const mcpSecretPairSchema = z.object({
  key: z.string().min(1),
  value: z.string().nullable(),
})

export const createMcpServerSchema = z.object({
  name: z.string().min(1),
  transport: mcpTransportSchema,
  url: z.string().nullable().optional(),
  command: z.string().nullable().optional(),
  args: z.array(z.string()).optional(),
  headers: z.array(mcpSecretPairSchema).optional(),
  env: z.array(mcpSecretPairSchema).optional(),
  description: z.string().optional(),
})

export const updateMcpServerSchema = z.object({
  id: z.string(),
  patch: z.object({
    name: z.string().min(1).optional(),
    transport: mcpTransportSchema.optional(),
    url: z.string().nullable().optional(),
    command: z.string().nullable().optional(),
    args: z.array(z.string()).optional(),
    headers: z.array(mcpSecretPairSchema).optional(),
    env: z.array(mcpSecretPairSchema).optional(),
    description: z.string().optional(),
  }),
})

export const projectAgentSchema = agentSchema.extend({
  projectId: z.string().nullable(),
  sortOrder: z.number(),
  stopped: z.boolean(),
})

export const messageAttachmentSchema = z.object({
  id: z.string(),
  messageId: z.string().nullable(),
  ticketId: z.string().nullable(),
  fileName: z.string(),
  mimeType: z.string().nullable(),
  relativePath: z.string(),
  size: z.number(),
  createdAt: z.string(),
})

export const chatMessageSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  role: messageRoleSchema,
  agentId: z.string().nullable(),
  content: z.string(),
  thinking: z.string().nullable(),
  mentions: z.array(z.string()),
  replyToId: z.string().nullable(),
  status: messageStatusSchema,
  errorCode: z.string().nullable(),
  metadata: jsonObjectSchema,
  createdAt: z.string(),
  attachments: z.array(messageAttachmentSchema),
})

export const ticketSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  number: z.number(),
  title: z.string(),
  description: z.string().nullable(),
  status: ticketStatusSchema,
  category: ticketCategorySchema,
  assignedAgentId: z.string().nullable(),
  goalId: z.number().nullable(),
  externalId: z.string().nullable(),
  epicId: z.string().nullable(),
  guidelinesDocumentId: z.string().nullable(),
  sortOrder: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
})

export const ticketCommentSchema = z.object({
  id: z.string(),
  ticketId: z.string(),
  authorType: ticketAuthorTypeSchema,
  agentId: z.string().nullable(),
  content: z.string(),
  createdAt: z.string(),
})

export const ticketDetailSchema = ticketSchema.extend({
  comments: z.array(ticketCommentSchema),
  dependencies: z.array(z.string()),
  dependents: z.array(z.string()),
  attachments: z.array(messageAttachmentSchema),
  /** Die Dateien am Epic des Vorhabens, die für dieses Ticket mitgelten. */
  inheritedAttachments: z.array(messageAttachmentSchema),
})

export const projectDocumentSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  title: z.string(),
  content: z.string(),
  createdByAgentId: z.string().nullable(),
  updatedByAgentId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
})

export const agentMemorySchema = z.object({
  id: z.number(),
  agentId: z.string(),
  projectId: z.string().nullable(),
  key: z.string(),
  value: z.string(),
  importance: z.number().int().min(1).max(3),
  source: memorySourceSchema,
  accessCount: z.number(),
  lastAccessedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
})

export const goalSchema = z.object({
  id: z.number(),
  projectId: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  mode: goalModeSchema,
  status: goalStatusSchema,
  phase: z.string().nullable(),
  specDocumentId: z.string().nullable(),
  selectedAgentIds: z.array(z.string()),
  checkpoint: jsonObjectSchema.nullable(),
  retryCount: z.number(),
  errorType: z.string().nullable(),
  errorMessage: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  completedAt: z.string().nullable(),
  /** Gesetzt heißt: im Archiv — weder in der aktiven Liste noch auf dem Ticketboard. */
  archivedAt: z.string().nullable(),
})

export const archivedGoalSchema = z.object({
  goal: goalSchema,
  ticketCount: z.number().int(),
  doneCount: z.number().int(),
  openCount: z.number().int(),
  attachmentCount: z.number().int(),
  commentCount: z.number().int(),
})

export const goalLogEntrySchema = z.object({
  id: z.number(),
  goalId: z.number(),
  phase: z.string().nullable(),
  agentId: z.string().nullable(),
  ticketId: z.string().nullable(),
  message: z.string(),
  status: goalLogStatusSchema,
  createdAt: z.string(),
})

export const claudeStatusSchema = z.object({
  available: z.boolean(),
  path: z.string().nullable(),
  version: z.string().nullable(),
  error: z.string().nullable(),
  checkedAt: z.string(),
})

export const pushTriggersSchema = z.object({
  goalDone: z.boolean(),
  goalFailed: z.boolean(),
  goalCancelled: z.boolean(),
  ticketStuck: z.boolean(),
  rateLimit: z.boolean(),
  chatDone: z.boolean(),
  liveActivity: z.boolean(),
  /** A3: ein Agent hat eine Rückfrage gestellt und wartet auf eine Antwort. */
  questionAsked: z.boolean(),
})

export const appSettingsSchema = z.object({
  claudePath: z.string().nullable(),
  minimizeToTray: z.boolean(),
  notificationsEnabled: z.boolean(),
  language: z.enum(['de', 'en', 'tr']),
  agentsMayWriteTests: z.boolean(),
  remoteEnabled: z.boolean(),
  remotePort: z.number().int().min(1).max(65535),
  webuiPath: z.string().nullable(),
  pushEnabled: z.boolean(),
  pushEnvironment: pushEnvironmentChoiceSchema,
  pushTriggers: pushTriggersSchema,
  openAtLogin: z.boolean(),
  connectorEnabled: z.boolean(),
  connectorPort: z.number().int().min(1).max(65535),
  connectorPublicUrl: z.string().nullable(),
})

export const updateStateSchema = z.enum([
  'unsupported',
  'idle',
  'checking',
  'downloading',
  'ready',
  'error',
])

export const updateStatusSchema = z.object({
  supported: z.boolean(),
  state: updateStateSchema,
  currentVersion: z.string(),
  availableVersion: z.string().nullable(),
  downloadPercent: z.number().nullable(),
  lastCheckedAt: z.string().nullable(),
  error: z.string().nullable(),
  busyCount: z.number().int(),
})

export const remoteStatusSchema = z.object({
  enabled: z.boolean(),
  running: z.boolean(),
  port: z.number().int().nullable(),
  addresses: z.array(z.string()),
  clientCount: z.number().int(),
  staticRoot: z.string(),
  contractVersion: z.string(),
  error: z.string().nullable(),
})

/**
 * Der claude.ai-Konnektor. `url` enthält das Geheimnis im Pfad; `connector.status` steht
 * deshalb in `UNSUPPORTED_METHODS` der Fernzugriff-Brücke.
 */
export const connectorStatusSchema = z.object({
  enabled: z.boolean(),
  running: z.boolean(),
  port: z.number().int().nullable(),
  url: z.string(),
  localUrl: z.string().nullable(),
  publicBase: z.string(),
  callCount: z.number().int(),
  lastCallAt: z.string().nullable(),
  lastCallTool: z.string().nullable(),
  lastCallOutcome: z.string().nullable(),
  error: z.string().nullable(),
})

/**
 * Ein angemeldetes Gerät. Das Activity-Token fehlt mit Absicht: die Oberfläche braucht es
 * nicht, und was nicht hinausgeht, kann auch nicht verloren gehen.
 */
export const pushDeviceSchema = z.object({
  deviceToken: z.string(),
  bundleId: z.string(),
  environment: pushEnvironmentSchema,
  hasActivityToken: z.boolean(),
  registeredAt: z.string(),
  lastSeenAt: z.string(),
  lastPushAt: z.string().nullable(),
  lastPushKind: z.string().nullable(),
  lastPushError: z.string().nullable(),
})

/**
 * Was der Versand über sich erzählen darf. `.p8`, Key-ID und Team-ID stehen hier **nicht** —
 * nur, ob sie hinterlegt sind.
 */
export const pushStatusSchema = z.object({
  enabled: z.boolean(),
  configured: z.boolean(),
  hasKey: z.boolean(),
  hasKeyId: z.boolean(),
  hasTeamId: z.boolean(),
  keyFileName: z.string().nullable(),
  deviceCount: z.number().int(),
  lastSentAt: z.string().nullable(),
  lastError: z.string().nullable(),
  safeStorageAvailable: z.boolean(),
})

export const pushSnapshotSchema = z.object({
  status: pushStatusSchema,
  devices: z.array(pushDeviceSchema),
})

export const appInfoSchema = z.object({
  name: z.string(),
  version: z.string(),
  electronVersion: z.string(),
  platform: z.string(),
  databasePath: z.string(),
  databaseDirectory: z.string(),
})

export const logEntrySchema = z.object({
  id: z.string(),
  level: logLevelSchema,
  scope: z.string(),
  message: z.string(),
  data: jsonObjectSchema.nullable(),
  timestamp: z.string(),
})

export const agentStatusUpdateSchema = z.object({
  projectId: z.string(),
  agentId: z.string(),
  activity: agentActivitySchema,
  detail: z.string().nullable(),
  messageId: z.string().nullable(),
})

export const runOutcomeSchema = z.enum(['done', 'aborted', 'failed', 'rate_limited'])

/**
 * Ein laufender Agentenlauf, wie ihn die Live-Übersicht zeigt. Namen von Projekt, Agent,
 * Vorhaben und Ticket stehen hier mit drin: der Lauf selbst kennt nur IDs, und die Übersicht
 * zeigt alle Projekte gleichzeitig — sie müsste sonst für jede Zeile nachladen.
 */
export const activeRunSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  projectName: z.string(),
  agentId: z.string(),
  agentName: z.string(),
  model: z.string(),
  /** Woher der Lauf kommt: `chat`, `goal-worker`, `goal-spec`, `goal-review`, … */
  label: z.string().nullable(),
  goalId: z.number().int().nullable(),
  goalTitle: z.string().nullable(),
  ticketId: z.string().nullable(),
  ticketNumber: z.number().int().nullable(),
  ticketTitle: z.string().nullable(),
  startedAt: z.string(),
  /** Beschriftung des laufenden Werkzeugs; `null`, solange der Agent überlegt. */
  tool: z.string().nullable(),
  /** Seit wann dieser Werkzeugzustand anhält. */
  toolSince: z.string(),
  /** Die Rückfrage, auf deren Antwort der Lauf wartet (A3); `null`, wenn er arbeitet. */
  waitingQuestionId: z.string().nullable(),
  /** Seit wann gewartet wird — die Laufzeit zählt dann ab hier. */
  waitingSince: z.string().nullable(),
})

export const runFinishedSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  outcome: runOutcomeSchema,
  finishedAt: z.string(),
  durationMs: z.number(),
})

// ---------------------------------------------------------------------------
// Request-Schemas
// ---------------------------------------------------------------------------

const idSchema = z.object({ id: z.string() })
const numericIdSchema = z.object({ id: z.number().int() })

export const createProjectSchema = z.object({
  name: z.string().min(1),
  description: z.string().nullable().optional(),
  path: z.string().nullable().optional(),
  metadata: jsonObjectSchema.optional(),
})

export const updateProjectSchema = z.object({
  id: z.string(),
  patch: z.object({
    name: z.string().min(1).optional(),
    description: z.string().nullable().optional(),
    path: z.string().nullable().optional(),
    metadata: jsonObjectSchema.optional(),
  }),
})

export const createAgentSchema = z.object({
  name: z.string().min(1),
  title: z.string().nullable().optional(),
  mentionKey: z.string().min(1).optional(),
  role: agentRoleSchema,
  systemPrompt: z.string().default(''),
  model: z.string().optional(),
  effort: agentEffortSchema.optional(),
  color: z.string().optional(),
  avatar: z.string().nullable().optional(),
  skillIds: z.array(z.string()).optional(),
})

export const updateAgentSchema = z.object({
  id: z.string(),
  patch: z.object({
    name: z.string().min(1).optional(),
    title: z.string().nullable().optional(),
    mentionKey: z.string().min(1).optional(),
    role: agentRoleSchema.optional(),
    systemPrompt: z.string().optional(),
    model: z.string().optional(),
    effort: agentEffortSchema.optional(),
    color: z.string().optional(),
    avatar: z.string().nullable().optional(),
    skillIds: z.array(z.string()).optional(),
  }),
})

export const createSkillSchema = z.object({
  name: z.string().min(1),
  slug: z.string().optional(),
  description: z.string().default(''),
  content: z.string().default(''),
})

export const updateSkillSchema = z.object({
  id: z.string(),
  patch: z.object({
    name: z.string().min(1).optional(),
    slug: z.string().min(1).optional(),
    description: z.string().optional(),
    content: z.string().optional(),
  }),
})

export const createTicketSchema = z.object({
  projectId: z.string(),
  title: z.string().min(1),
  description: z.string().nullable().optional(),
  status: ticketStatusSchema.optional(),
  category: ticketCategorySchema.optional(),
  assignedAgentId: z.string().nullable().optional(),
  goalId: z.number().int().nullable().optional(),
  externalId: z.string().nullable().optional(),
  epicId: z.string().nullable().optional(),
  sortOrder: z.number().int().optional(),
})

export const updateTicketSchema = z.object({
  id: z.string(),
  patch: z.object({
    title: z.string().min(1).optional(),
    description: z.string().nullable().optional(),
    status: ticketStatusSchema.optional(),
    category: ticketCategorySchema.optional(),
    assignedAgentId: z.string().nullable().optional(),
    goalId: z.number().int().nullable().optional(),
    externalId: z.string().nullable().optional(),
    epicId: z.string().nullable().optional(),
    guidelinesDocumentId: z.string().nullable().optional(),
    sortOrder: z.number().int().optional(),
  }),
})

/** Struktur eines importierten Tickets — bewusst tolerant, damit fremde Exporte passen. */
export const ticketImportItemSchema = z.object({
  title: z.string().min(1),
  description: z.string().nullable().optional(),
  status: ticketStatusSchema.optional(),
  category: ticketCategorySchema.optional(),
  externalId: z.string().nullable().optional(),
  assignedAgentId: z.string().nullable().optional(),
  dependsOn: z.array(z.string()).optional(),
})

export const createDocumentSchema = z.object({
  projectId: z.string(),
  title: z.string().min(1),
  content: z.string().default(''),
  createdByAgentId: z.string().nullable().optional(),
})

export const updateDocumentSchema = z.object({
  id: z.string(),
  patch: z.object({
    title: z.string().min(1).optional(),
    content: z.string().optional(),
    updatedByAgentId: z.string().nullable().optional(),
  }),
})

export const saveMemorySchema = z.object({
  agentId: z.string(),
  projectId: z.string().nullable().optional(),
  key: z.string().min(1),
  value: z.string(),
  importance: z.number().int().min(1).max(3).optional(),
  source: memorySourceSchema.optional(),
})

/**
 * Die Anmeldung eines Geräts. `activityToken` ist das Push-to-Update-Token einer laufenden
 * Live Activity — die App schickt es mit, sobald sie eine startet, und `null`, wenn keine
 * läuft.
 */
export const registerPushDeviceSchema = z.object({
  deviceToken: z.string().min(1).max(256),
  bundleId: z.string().min(1).max(256),
  environment: pushEnvironmentSchema,
  activityToken: z.string().max(256).nullable().optional(),
})

export const pushDeviceTokenSchema = z.object({ deviceToken: z.string().min(1).max(256) })

/**
 * Key-ID und Team-ID aus dem Developer-Konto. Der `.p8`-Schlüssel steht hier **nicht**: er
 * kommt über `push.pickKeyFile` aus einem Dateidialog im Main-Prozess und muss damit nie
 * durch den Renderer.
 */
export const setPushCredentialsSchema = z.object({
  keyId: z.string().min(1).max(64),
  teamId: z.string().min(1).max(64),
})

// ---------------------------------------------------------------------------
// A3 — Rückfragen
// ---------------------------------------------------------------------------

export const questionStatusSchema = z.enum(['open', 'answered', 'discarded', 'expired'])

/** So viele Antwortvorschläge nimmt eine Frage höchstens mit — mehr liest niemand. */
export const QUESTION_MAX_OPTIONS = 6

export const questionKindSchema = z.enum(['question', 'approval'])

export const approvalDecisionSchema = z.enum(['allow', 'deny'])

/**
 * Die Aktion einer Freigabe. Bisher gibt es genau eine: ein Vorhaben über die vorhandenen
 * Tickets starten, über denselben Weg, den die Oberfläche benutzt.
 */
export const goalStartApprovalActionSchema = z.object({
  type: z.literal('goal.startFromTickets'),
  origin: z.literal('connector'),
  projectId: z.string(),
  title: z.string(),
  ticketIds: z.array(z.string()),
  epicNumber: z.number().int().nullable(),
  selectedAgentIds: z.array(z.string()),
  agentLabels: z.array(z.string()),
})

export const approvalResultSchema = z.object({
  goalId: z.number().int().optional(),
  error: z.string().optional(),
})

export const agentQuestionSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  agentId: z.string().nullable(),
  kind: questionKindSchema,
  action: goalStartApprovalActionSchema.nullable(),
  actionResult: approvalResultSchema.nullable(),
  goalId: z.number().int().nullable(),
  ticketId: z.string().nullable(),
  ticketNumber: z.number().int().nullable(),
  question: z.string(),
  context: z.string().nullable(),
  options: z.array(z.string()),
  status: questionStatusSchema,
  answer: z.string().nullable(),
  askedAt: z.string(),
  answeredAt: z.string().nullable(),
  expiresAt: z.string(),
})

// ---------------------------------------------------------------------------
// Der Vertrag
// ---------------------------------------------------------------------------

export interface IpcChannelDefinition {
  request: z.ZodType
  response: z.ZodType
}

export const ipcContract = {
  projects: {
    list: { request: z.void(), response: z.array(projectSchema) },
    get: { request: idSchema, response: projectSchema.nullable() },
    create: { request: createProjectSchema, response: projectSaveResultSchema },
    update: { request: updateProjectSchema, response: projectSaveResultSchema },
    remove: { request: idSchema, response: okSchema },
    pickPath: { request: z.void(), response: z.object({ path: z.string().nullable() }) },
  },
  agents: {
    list: {
      request: z.object({ projectId: z.string().nullable().optional() }),
      response: z.array(projectAgentSchema),
    },
    create: { request: createAgentSchema, response: agentSchema },
    update: { request: updateAgentSchema, response: agentSchema },
    remove: { request: idSchema, response: okSchema },
    addToProject: {
      request: z.object({
        projectId: z.string(),
        agentId: z.string(),
        sortOrder: z.number().int().optional(),
      }),
      response: projectAgentSchema,
    },
    removeFromProject: {
      request: z.object({ projectId: z.string(), agentId: z.string() }),
      response: okSchema,
    },
    setStopped: {
      request: z.object({
        projectId: z.string(),
        agentId: z.string(),
        stopped: z.boolean(),
      }),
      response: projectAgentSchema,
    },
    generatePrompt: {
      request: z.object({
        description: z.string().min(1),
        name: z.string().optional(),
        role: agentRoleSchema.optional(),
      }),
      response: z.object({ systemPrompt: z.string(), title: z.string().nullable() }),
    },
  },
  chat: {
    send: {
      request: z.object({
        projectId: z.string(),
        content: z.string(),
        mentions: z.array(z.string()).optional(),
        replyToId: z.string().nullable().optional(),
        attachmentIds: z.array(z.string()).optional(),
      }),
      response: chatMessageSchema,
    },
    history: {
      request: z.object({
        projectId: z.string(),
        limit: z.number().int().positive().optional(),
        before: z.string().nullable().optional(),
      }),
      response: z.array(chatMessageSchema),
    },
    deleteMessage: { request: idSchema, response: okSchema },
    retryMessage: { request: idSchema, response: chatMessageSchema },
    stopMessage: { request: idSchema, response: okSchema },
    thread: {
      request: z.object({ messageId: z.string() }),
      response: z.array(chatMessageSchema),
    },
    /** Wie viele Nachrichten ein `clearHistory` mit denselben Angaben treffen würde. */
    countHistory: {
      request: z.object({
        projectId: z.string(),
        olderThanDays: z.number().int().positive().optional(),
      }),
      response: z.object({ count: z.number() }),
    },
    /** Ohne `olderThanDays` verschwindet der gesamte Verlauf des Projekts. */
    clearHistory: {
      request: z.object({
        projectId: z.string(),
        olderThanDays: z.number().int().positive().optional(),
      }),
      response: z.object({ deleted: z.number() }),
    },
    saveAttachment: {
      request: z.object({
        fileName: z.string().min(1),
        mimeType: z.string().nullable().optional(),
        dataBase64: z.string(),
        messageId: z.string().nullable().optional(),
        ticketId: z.string().nullable().optional(),
      }),
      response: messageAttachmentSchema,
    },
  },
  tickets: {
    list: {
      request: z.object({
        projectId: z.string(),
        status: ticketStatusSchema.optional(),
        category: ticketCategorySchema.optional(),
        assignedAgentId: z.string().nullable().optional(),
        goalId: z.number().int().nullable().optional(),
      }),
      response: z.array(ticketSchema),
    },
    get: { request: idSchema, response: ticketDetailSchema.nullable() },
    create: { request: createTicketSchema, response: ticketSchema },
    update: { request: updateTicketSchema, response: ticketSchema },
    remove: { request: idSchema, response: okSchema },
    /** Sammellöschen in einer Transaktion — unbekannte IDs werden übersprungen. */
    removeMany: {
      request: z.object({ ids: z.array(z.string()) }),
      response: z.object({ removed: z.number().int() }),
    },
    addComment: {
      request: z.object({
        ticketId: z.string(),
        content: z.string().min(1),
        authorType: ticketAuthorTypeSchema,
        agentId: z.string().nullable().optional(),
      }),
      response: ticketCommentSchema,
    },
    /**
     * Löscht einen einzelnen Kommentar. Bewusst nur für den Nutzer — es gibt kein
     * MCP-Werkzeug dazu, damit ein Agent seine eigenen Fehlversuche nicht wegräumen kann.
     */
    removeComment: {
      request: z.object({ commentId: z.string() }),
      response: z.object({ removed: z.number().int() }),
    },
    /** Räumt alle Kommentare eines Tickets in einer Transaktion, ein Ereignis für alle. */
    clearComments: {
      request: z.object({ ticketId: z.string() }),
      response: z.object({ removed: z.number().int() }),
    },
    /**
     * Löst einen Anhang vom Ticket und löscht seine Datei unter `userData/attachments/`.
     * Angehängt wird über `chat.saveAttachment` mit `ticketId`.
     */
    removeAttachment: {
      request: z.object({ ticketId: z.string(), attachmentId: z.string() }),
      response: okSchema,
    },
    setDependencies: {
      request: z.object({ ticketId: z.string(), dependsOn: z.array(z.string()) }),
      response: ticketDetailSchema,
    },
    importJson: {
      request: z.object({
        projectId: z.string(),
        json: z.string(),
        /**
         * Die Auswahl aus dem Importdialog. Ist sie gesetzt, **ersetzt** sie jedes `assignee`
         * der Datei; fehlt sie, gilt wie bisher die Namensauflösung aus der Datei.
         */
        assignment: z
          .object({
            workerAgentId: z.string().nullable(),
            reviewerAgentId: z.string().nullable(),
            /** `externalId` → Zuständigkeitsart, wo der Nutzer die Erkennung korrigiert hat. */
            duties: z.record(z.string(), z.enum(['work', 'acceptance'])).optional(),
          })
          .optional(),
      }),
      response: z.object({
        created: z.number(),
        updated: z.number(),
        tickets: z.array(ticketSchema),
        /** Das Vorgaben-Dokument des Sets, sofern `meta` Zusatzangaben enthielt. */
        guidelines: z
          .object({
            documentId: z.string(),
            title: z.string(),
            sectionKeys: z.array(z.string()),
            charCount: z.number(),
            created: z.boolean(),
          })
          .nullable(),
        /** Zusätzlich mitgeführte Ticketfelder — der Beleg, dass nichts verloren ging. */
        carriedTicketFields: z.array(z.string()),
        /** Was sich nicht abbilden ließ. Leer heißt: alles ist angekommen. */
        unrepresented: z.array(z.string()),
        /** Tolerierte Ungereimtheiten der Datei — der Import läuft trotzdem durch. */
        warnings: z.array(z.string()),
      }),
    },
  },
  skills: {
    list: { request: z.void(), response: z.array(skillSchema) },
    create: { request: createSkillSchema, response: skillSchema },
    update: { request: updateSkillSchema, response: skillSchema },
    remove: { request: idSchema, response: okSchema },
    /**
     * Liest eine `.md` oder `.zip` und hält das Ergebnis im Main-Prozess bereit, ohne zu
     * speichern. Erst `confirmImport` legt den Skill samt Beidateien an.
     */
    previewImport: {
      request: z.object({ fileName: z.string().min(1), dataBase64: z.string() }),
      response: skillImportPreviewSchema,
    },
    confirmImport: {
      request: z.object({
        token: z.string(),
        name: z.string().min(1),
        slug: z.string().optional(),
      }),
      response: skillSchema,
    },
    discardImport: { request: z.object({ token: z.string() }), response: okSchema },
    /** Legt eine Beidatei nachträglich an. Ein vorhandener Pfad wird nicht überschrieben. */
    addFile: {
      request: z.object({
        skillId: z.string(),
        relPath: z.string().min(1),
        dataBase64: z.string(),
      }),
      response: skillSchema,
    },
    /** Entfernt die Beidatei aus der Datenbank und von der Platte. */
    removeFile: {
      request: z.object({ skillId: z.string(), fileId: z.string() }),
      response: skillSchema,
    },
    /** Schreibt `<slug>.zip` mit `SKILL.md` und Beidateien an einen vom Nutzer gewählten Ort. */
    export: { request: idSchema, response: z.object({ path: z.string().nullable() }) },
  },
  /**
   * Externe MCP-Server. **Alle** Methoden stehen in `UNSUPPORTED_METHODS` der
   * Fernzugriff-Brücke: hier werden Zugangsdaten verwaltet, und die Brücke ist ohne
   * Zugangsschutz erreichbar. MCP-Einrichtung gehört an den Rechner, nicht ans Telefon.
   */
  mcp: {
    list: { request: z.void(), response: z.array(mcpServerSchema) },
    listForProject: {
      request: z.object({ projectId: z.string() }),
      response: z.array(mcpServerSchema),
    },
    create: { request: createMcpServerSchema, response: mcpServerSchema },
    update: { request: updateMcpServerSchema, response: mcpServerSchema },
    remove: { request: idSchema, response: okSchema },
    /** Weist den Server einem Projekt zu und liefert die neue Liste des Projekts. */
    assign: {
      request: z.object({ projectId: z.string(), serverId: z.string() }),
      response: z.array(mcpServerSchema),
    },
    unassign: {
      request: z.object({ projectId: z.string(), serverId: z.string() }),
      response: z.array(mcpServerSchema),
    },
    /**
     * `initialize` → `notifications/initialized` → `tools/list` gegen den Server. Mit `id`
     * gegen den gespeicherten Stand (samt Geheimnissen), ohne `id` gegen einen Entwurf.
     */
    probe: {
      request: createMcpServerSchema.partial().extend({ id: z.string().nullable().optional() }),
      response: mcpProbeResultSchema,
    },
  },
  documents: {
    list: {
      request: z.object({ projectId: z.string() }),
      response: z.array(projectDocumentSchema),
    },
    get: { request: idSchema, response: projectDocumentSchema.nullable() },
    create: { request: createDocumentSchema, response: projectDocumentSchema },
    update: { request: updateDocumentSchema, response: projectDocumentSchema },
    remove: { request: idSchema, response: okSchema },
  },
  memory: {
    list: {
      request: z.object({
        agentId: z.string().optional(),
        projectId: z.string().nullable().optional(),
      }),
      response: z.array(agentMemorySchema),
    },
    save: { request: saveMemorySchema, response: agentMemorySchema },
    remove: { request: numericIdSchema, response: okSchema },
    /** Sammellöschen in einer Transaktion — unbekannte IDs werden übersprungen. */
    removeMany: {
      request: z.object({ ids: z.array(z.number().int()) }),
      response: z.object({ removed: z.number().int() }),
    },
    clear: {
      request: z.object({
        agentId: z.string().optional(),
        projectId: z.string().nullable().optional(),
      }),
      response: z.object({ removed: z.number() }),
    },
  },
  goals: {
    list: { request: z.object({ projectId: z.string() }), response: z.array(goalSchema) },
    get: { request: numericIdSchema, response: goalSchema.nullable() },
    startFromDescription: {
      request: z.object({
        projectId: z.string(),
        description: z.string().min(1),
        title: z.string().optional(),
        selectedAgentIds: z.array(z.string()).optional(),
      }),
      response: goalSchema,
    },
    startFromTickets: {
      request: z.object({
        projectId: z.string(),
        ticketIds: z.array(z.string()).min(1),
        title: z.string().optional(),
        selectedAgentIds: z.array(z.string()).optional(),
      }),
      response: goalSchema,
    },
    cancel: { request: numericIdSchema, response: goalSchema },
    retry: { request: numericIdSchema, response: goalSchema },
    /** Das Archiv eines Projekts, zuletzt archiviertes Vorhaben zuerst. */
    listArchived: {
      request: z.object({ projectId: z.string() }),
      response: z.array(archivedGoalSchema),
    },
    /**
     * Die Tickets eines archivierten Vorhabens. Eigener Kanal, weil `tickets.list` genau
     * diese Tickets ausblendet — das Archiv ist die einzige Stelle, die sie noch zeigt.
     */
    archivedTickets: {
      request: z.object({ goalId: z.number().int() }),
      response: z.array(ticketSchema),
    },
    /** Räumt ein beendetes Vorhaben vom Board weg. Ein laufendes wird abgewiesen. */
    archive: { request: numericIdSchema, response: goalSchema },
    /** Holt es zurück: `archived_at` wird geleert, der Status bleibt, wie er war. */
    unarchive: { request: numericIdSchema, response: goalSchema },
    /**
     * Löscht ein archiviertes Vorhaben endgültig — mit Tickets, Kommentaren,
     * Abhängigkeiten und den Anhangdateien. Nur aus dem Archiv heraus.
     */
    purge: {
      request: numericIdSchema,
      response: z.object({
        goalId: z.number().int(),
        tickets: z.number().int(),
        attachments: z.number().int(),
      }),
    },
    log: {
      request: z.object({
        goalId: z.number().int(),
        limit: z.number().int().positive().optional(),
      }),
      response: z.array(goalLogEntrySchema),
    },
  },
  settings: {
    get: { request: z.void(), response: appSettingsSchema },
    save: { request: appSettingsSchema.partial(), response: appSettingsSchema },
    pickClaudePath: { request: z.void(), response: z.object({ path: z.string().nullable() }) },
  },
  app: {
    info: { request: z.void(), response: appInfoSchema },
    /** Öffnet den Ordner der Datenbank im Dateimanager. */
    openDatabaseFolder: { request: z.void(), response: okSchema },
    /** Zeigt die Datenbankdatei selbst markiert im Dateimanager. */
    showDatabaseFile: { request: z.void(), response: okSchema },
  },
  /**
   * Aktualisierung. Gesucht und geladen wird von selbst; der Neustart bleibt eine Handlung
   * des Nutzers — `restart` lehnt ab, solange Läufe oder Vorhaben arbeiten.
   */
  updates: {
    status: { request: z.void(), response: updateStatusSchema },
    check: { request: z.void(), response: updateStatusSchema },
    restart: {
      request: z.void(),
      response: z.object({ ok: z.boolean(), busyCount: z.number().int() }),
    },
  },
  attachments: {
    /**
     * Öffnet einen Anhang im Standardprogramm des Systems. Der Renderer nennt nur die ID —
     * einen Dateisystempfad bekommt er nie in die Hand.
     */
    open: { request: z.object({ attachmentId: z.string() }), response: okSchema },
  },
  /**
   * Die Live-Übersicht. Nur Lesen und nur der Augenblick — fortgeschrieben wird sie über die
   * `run.*`-Ereignisse, dieser Kanal liefert bloß den Anfangsstand nach dem Fensterstart.
   */
  runs: {
    list: { request: z.void(), response: z.array(activeRunSchema) },
  },
  claude: {
    status: { request: z.void(), response: claudeStatusSchema },
    detect: {
      request: z.object({ path: z.string().nullable().optional() }),
      response: claudeStatusSchema,
    },
  },
  logs: {
    recent: {
      request: z.object({ limit: z.number().int().positive().optional() }),
      response: z.array(logEntrySchema),
    },
  },
  /**
   * Die Fernzugriff-Brücke. Ein- und ausgeschaltet wird sie über `settings.save`; hier steht
   * nur, was zur Laufzeit gilt — Port, erreichbare Adressen, verbundene Geräte.
   */
  remote: {
    status: { request: z.void(), response: remoteStatusSchema },
  },
  /**
   * Der MCP-Konnektor für claude.ai. Ein- und ausgeschaltet wird er über `settings.save`;
   * hier stehen der Laufzustand und die vollständige Adresse samt Geheimnis — und
   * `renewSecret`, das jeden alten Link sofort ungültig macht. Beide Methoden sind über die
   * Fernzugriff-Brücke gesperrt: das Geheimnis darf nicht über `ao.eneskul.com` abrufbar sein.
   */
  connector: {
    status: { request: z.void(), response: connectorStatusSchema },
    renewSecret: { request: z.void(), response: connectorStatusSchema },
  },
  /**
   * Der APNs-Versand. `register` und `unregister` müssen vom iPhone kommen und sind deshalb
   * über die Brücke erreichbar; die Schlüsselverwaltung ist es nicht — sie gehört an den
   * Rechner, auf dem der Schlüsselbund liegt.
   */
  push: {
    register: { request: registerPushDeviceSchema, response: pushDeviceSchema },
    unregister: { request: pushDeviceTokenSchema, response: okSchema },
    status: { request: z.void(), response: pushStatusSchema },
    devices: { request: z.void(), response: z.array(pushDeviceSchema) },
    setCredentials: { request: setPushCredentialsSchema, response: pushStatusSchema },
    clearCredentials: { request: z.void(), response: pushStatusSchema },
    pickKeyFile: { request: z.void(), response: pushStatusSchema },
  },
  /**
   * A3 — Rückfragen. Bewusst **nicht** in `UNSUPPORTED_METHODS`: eine Frage zu beantworten
   * ist genau das, was man unterwegs am Telefon tun will, und es gehen dabei keine
   * Zugangsdaten über die Brücke.
   */
  questions: {
    /** Ohne `projectId` über alle Projekte; `status` weggelassen heißt „nur offene". */
    list: {
      request: z.object({
        projectId: z.string().nullable().optional(),
        status: questionStatusSchema.nullable().optional(),
        limit: z.number().int().positive().optional(),
      }),
      response: z.array(agentQuestionSchema),
    },
    /** Nur die Zahl der offenen Fragen — für den Zähler in der Seitenleiste. */
    openCount: {
      request: z.object({ projectId: z.string().nullable().optional() }),
      response: z.object({ count: z.number().int() }),
    },
    /**
     * Beantwortet die Frage und nimmt den Lauf wieder auf, der sie gestellt hat. Die Antwort
     * ist Freitext; die vorgeschlagenen Optionen sind nur Vorschläge.
     */
    answer: {
      request: z.object({ id: z.string(), answer: z.string().min(1) }),
      response: agentQuestionSchema,
    },
    /** Verwerfen: die Frage wird geschlossen, der Lauf **nicht** wieder aufgenommen. */
    discard: { request: idSchema, response: agentQuestionSchema },
    /**
     * Entscheidet über eine **Freigabe** (`kind: 'approval'`) — bisher über eine Startanfrage
     * aus dem claude.ai-Konnektor. `allow` führt die Aktion über den vorhandenen Startweg
     * aus, `deny` schließt sie, ohne etwas zu starten.
     *
     * Dieser Kanal ist der einzige Weg zu einer Entscheidung, und er ist **nicht** von außen
     * erreichbar: Der Konnektor hat keinen Zugang zu IPC, und die Fernzugriff-Brücke liegt
     * hinter Cloudflare Access. Er steht deshalb bewusst **nicht** in
     * `UNSUPPORTED_METHODS` — vom iPhone aus freigeben zu können ist gewollt.
     */
    decide: {
      request: z.object({ id: z.string(), decision: approvalDecisionSchema }),
      response: agentQuestionSchema,
    },
  },
} as const satisfies Record<string, Record<string, IpcChannelDefinition>>

// ---------------------------------------------------------------------------
// Events (main → renderer)
// ---------------------------------------------------------------------------

export const ipcEvents = {
  'chat.message': z.object({
    projectId: z.string(),
    message: chatMessageSchema,
    /** Neu hinzugekommener Text, damit der Renderer nicht neu rendern muss. */
    delta: z.string().nullable(),
  }),
  'chat.agentStatus': agentStatusUpdateSchema,
  /** Ein gebündeltes Ereignis für das Bereinigen — nicht eines je gelöschter Nachricht. */
  'chat.historyCleared': z.object({
    projectId: z.string(),
    deleted: z.number(),
  }),
  'ticket.changed': z.object({
    projectId: z.string(),
    ticketId: z.string(),
    /** Bei Sammelaktionen alle betroffenen Tickets; `ticketId` ist dann das erste davon. */
    ticketIds: z.array(z.string()).optional(),
    action: changeActionSchema,
  }),
  'document.changed': z.object({
    projectId: z.string(),
    documentId: z.string(),
    action: changeActionSchema,
  }),
  'skill.changed': z.object({
    skillId: z.string(),
    action: changeActionSchema,
  }),
  /** `projectId` ist gesetzt, wenn sich eine Zuweisung geändert hat, sonst der Server selbst. */
  'mcpServer.changed': z.object({
    serverId: z.string(),
    projectId: z.string().nullable(),
    action: changeActionSchema,
  }),
  'agent.changed': z.object({
    agentId: z.string().nullable(),
    projectId: z.string().nullable(),
    action: changeActionSchema,
  }),
  'goal.changed': z.object({
    projectId: z.string(),
    goalId: z.number(),
    goal: goalSchema.nullable(),
    action: changeActionSchema,
  }),
  'goal.log': goalLogEntrySchema,
  /**
   * Was ein Agent in einem Vorhaben gerade tut. Bewusst kein Checkpoint-Feld: das Ereignis
   * kommt bei jedem Werkzeugaufruf und hat in der Datenbank nichts verloren.
   */
  'goal.activity': z.object({
    goalId: z.number(),
    ticketId: z.string().nullable(),
    agentId: z.string(),
    /** Beschriftung des laufenden Werkzeugs; `null`, solange der Agent überlegt. */
    tool: z.string().nullable(),
    /** Seit wann dieser Zustand anhält, als ISO-Zeitstempel. */
    since: z.string(),
  }),
  /**
   * Lauf begonnen. Der Satz ist vollständig — die Übersicht muss für eine neue Zeile nichts
   * nachladen.
   */
  'run.started': activeRunSchema,
  /**
   * Was der Lauf gerade tut. Bewusst nur die drei Felder, die sich ändern: dieses Ereignis
   * kommt bei jedem Werkzeugaufruf, und der Rest der Zeile steht schon im Renderer.
   */
  'run.activity': z.object({
    id: z.string(),
    tool: z.string().nullable(),
    since: z.string(),
  }),
  /**
   * Der Lauf wartet auf die Antwort auf eine Rückfrage (A3). Technisch ist er damit beendet,
   * in der Übersicht bleibt er aber stehen: ein blockierter Agent wäre sonst von einem
   * fertigen nicht zu unterscheiden. Der Satz ist vollständig und ersetzt die Zeile.
   */
  'run.waiting': activeRunSchema,
  /** Lauf beendet — die Zeile verschwindet aus der Übersicht. */
  'run.finished': runFinishedSchema,
  /**
   * Die Aktualisierung hat sich bewegt: gesucht, gefunden, geladen oder bereit. Niemals ein
   * Aufruf zum Neustart — die Oberfläche zeigt den Stand nur an.
   */
  'update.changed': updateStatusSchema,
  'claude.status': claudeStatusSchema,
  'log.entry': logEntrySchema,
  /** Brücke an oder aus, Gerät gekommen oder gegangen. */
  'remote.changed': remoteStatusSchema,
  /** Konnektor an oder aus, neues Geheimnis, oder ein Aufruf von claude.ai ist angekommen. */
  'connector.changed': connectorStatusSchema,
  /** Schlüssel hinterlegt, Gerät angemeldet, Meldung geschickt oder gescheitert. */
  'push.changed': pushSnapshotSchema,
  /**
   * A3: eine Rückfrage ist entstanden, beantwortet, verworfen oder verfallen. `question`
   * ist immer dabei — die Oberfläche soll für den Zähler nicht nachfragen müssen.
   */
  'question.changed': z.object({
    questionId: z.string(),
    projectId: z.string(),
    question: agentQuestionSchema,
    action: changeActionSchema,
    /** Zahl der danach noch offenen Fragen über alle Projekte. */
    openCount: z.number().int(),
  }),
} as const satisfies Record<string, z.ZodType>

// ---------------------------------------------------------------------------
// Abgeleitete Typen
// ---------------------------------------------------------------------------

export type IpcContract = typeof ipcContract
export type IpcDomain = keyof IpcContract
export type IpcMethod<D extends IpcDomain> = keyof IpcContract[D]

type SchemaOf<T> = T extends z.ZodType ? T : never

/** Der Typ, den der Aufrufer schickt (mit `.default()`-Feldern als optional). */
export type IpcRequest<D extends IpcDomain, M extends IpcMethod<D>> = z.input<
  SchemaOf<IpcContract[D][M] extends { request: infer R } ? R : never>
>

/** Der geparste Request, wie ihn der Main-Handler bekommt. */
export type IpcParsedRequest<D extends IpcDomain, M extends IpcMethod<D>> = z.output<
  SchemaOf<IpcContract[D][M] extends { request: infer R } ? R : never>
>

/** Der geparste Typ, den der Aufrufer zurückbekommt. */
export type IpcResponse<D extends IpcDomain, M extends IpcMethod<D>> = z.output<
  SchemaOf<IpcContract[D][M] extends { response: infer R } ? R : never>
>

export type IpcEvents = typeof ipcEvents
export type IpcEventName = keyof IpcEvents
export type IpcEventPayload<E extends IpcEventName> = z.output<IpcEvents[E]>

export type IpcApi = {
  [D in IpcDomain]: {
    [M in IpcMethod<D>]: IpcRequest<D, M> extends void
      ? () => Promise<IpcResponse<D, M>>
      : (input: IpcRequest<D, M>) => Promise<IpcResponse<D, M>>
  }
} & {
  on<E extends IpcEventName>(
    event: E,
    listener: (payload: IpcEventPayload<E>) => void,
  ): () => void
}

/** Kanalname, wie er über `ipcRenderer.invoke` läuft. */
export function ipcChannelName(domain: string, method: string): string {
  return `${domain}:${method}`
}

export const IPC_EVENT_CHANNEL = 'app:event'

export const ipcDomains = Object.keys(ipcContract) as IpcDomain[]

export const ipcEventNames = Object.keys(ipcEvents) as IpcEventName[]
