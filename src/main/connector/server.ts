import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import {
  APP_NAME,
  CONNECTOR_MAX_FILE_BYTES,
  CONNECTOR_MCP_SEGMENT,
  CONNECTOR_RATE_LIMIT_PER_MINUTE,
  DEFAULT_CONNECTOR_PUBLIC_URL,
} from '@shared/constants'
import type { ConnectorStatus } from '@shared/types'
import { getSettings, mainT } from '../app/settings'
import { emitEvent } from '../ipc/events'
import { describeError, scopedLogger } from '../Logger'
import { callStats, onCall, recordCall } from './audit'
import { ensureSecret, matchesSecret, rotateSecret } from './secret'
import { registerConnectorTools } from './tools'

/**
 * Der Konnektor für claude.ai. **Ein eigener Server auf einem eigenen Port**, der
 * ausschließlich den MCP-Endpunkt bedient — bewusst nicht an der Fernzugriff-Brücke:
 * sonst wäre deren komplette API samt Vorhaben-Start über die neue, nicht durch Cloudflare
 * Access geschützte Adresse erreichbar.
 *
 * Zugang über das Geheimnis im Pfad: `https://mcp.eneskul.com/<geheimnis>/mcp`. claude.ai ruft
 * Konnektoren von Anthropics Rechnern aus auf und kann keine eigene `Authorization`-Kopfzeile
 * setzen; der Pfad ist deshalb der einzige Weg, ein Geheimnis mitzugeben. Alles, was den Pfad
 * nicht genau trifft, bekommt **404** — kein 401, keine Fehlermeldung, kein Hinweis darauf,
 * dass es hier etwas zu treffen gäbe.
 *
 * Gelauscht wird nur auf 127.0.0.1: von außen kommt man ausschließlich über den
 * cloudflared-Tunnel herein, der auf demselben Rechner läuft.
 */
const log = scopedLogger('connector')

const HOST = '127.0.0.1'

/** Der Grenzwert für den Nachrichtenkörper: Base64 von 5 MB plus Luft für den JSON-Rahmen. */
const MAX_BODY_BYTES = Math.ceil(CONNECTOR_MAX_FILE_BYTES * 1.4) + 256 * 1024

const RATE_WINDOW_MS = 60_000

let httpServer: Server | null = null
let activePort: number | null = null
let lastError: string | null = null
let unobserveCalls: (() => void) | null = null

/** Zeitpunkte der letzten Aufrufe, für das Fenster der Ratenbegrenzung. */
const recentHits: number[] = []

function publicBase(): string {
  const configured = getSettings().connectorPublicUrl?.trim()
  const base = configured && configured !== '' ? configured : DEFAULT_CONNECTOR_PUBLIC_URL
  return base.replace(/\/+$/, '')
}

function allowRequest(): boolean {
  const now = Date.now()
  while (recentHits.length > 0 && now - recentHits[0]! > RATE_WINDOW_MS) recentHits.shift()
  if (recentHits.length >= CONNECTOR_RATE_LIMIT_PER_MINUTE) return false
  recentHits.push(now)
  return true
}

/**
 * Der Status für die Oberfläche. Die vollständige Adresse ist hier mit Absicht enthalten —
 * Enes muss sie kopieren können —, und genau deshalb ist dieser Kanal in
 * `UNSUPPORTED_METHODS` der Fernzugriff-Brücke gesperrt: über `ao.eneskul.com` darf das
 * Geheimnis nicht abrufbar sein.
 */
export function getStatus(): ConnectorStatus {
  const settings = getSettings()
  const stats = callStats()
  const secret = ensureSecret()
  const base = publicBase()

  return {
    enabled: settings.connectorEnabled,
    running: activePort !== null,
    port: activePort,
    url: `${base}/${secret}/${CONNECTOR_MCP_SEGMENT}`,
    localUrl:
      activePort === null
        ? null
        : `http://${HOST}:${activePort}/${secret}/${CONNECTOR_MCP_SEGMENT}`,
    publicBase: base,
    callCount: stats.callCount,
    lastCallAt: stats.lastCall?.at ?? null,
    lastCallTool: stats.lastCall?.tool ?? null,
    lastCallOutcome: stats.lastCall?.outcome ?? null,
    error: lastError,
  }
}

function announce(): void {
  emitEvent('connector.changed', getStatus())
}

/** Erzeugt ein neues Geheimnis; der alte Link ist damit sofort wertlos. */
export function renewSecret(): ConnectorStatus {
  rotateSecret()
  // Das Geheimnis selbst steht nicht in der Meldung — nur, dass es gewechselt wurde.
  log.info('Neues Konnektor-Geheimnis erzeugt — alte Links sind ungültig')
  announce()
  return getStatus()
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  if (response.headersSent) {
    response.end()
    return
  }
  const payload = JSON.stringify(body)
  response.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
  })
  response.end(payload)
}

/** Dieselbe Antwort für jeden falschen Pfad, jede falsche Länge, jedes fehlende Geheimnis. */
function notFound(response: ServerResponse): void {
  sendJson(response, 404, { error: 'not_found' })
}

export function isRunning(): boolean {
  return activePort !== null
}

export function start(port: number): Promise<void> {
  if (httpServer) return Promise.resolve()

  const server = createServer((request, response) => {
    void handle(request, response).catch((error: unknown) => {
      log.error('Anfrage fehlgeschlagen', describeError(error))
      sendJson(response, 500, { error: 'internal_error' })
    })
  })
  httpServer = server

  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      httpServer = null
      activePort = null
      lastError = error.message
      announce()
      reject(error)
    }
    server.once('error', onError)
    server.listen(port, HOST, () => {
      server.off('error', onError)
      const address = server.address()
      if (address === null || typeof address === 'string') {
        onError(new Error(mainT()('main.error.connectorNoPort')))
        return
      }
      activePort = address.port
      lastError = null
      unobserveCalls = onCall(announce)
      // Ohne das Geheimnis, aber mit dem Hinweis, dass der Weg offen ist.
      log.info('claude.ai-Konnektor gestartet', {
        port: activePort,
        host: HOST,
        publicBase: publicBase(),
      })
      announce()
      resolve()
    })
  })
}

export function stop(): Promise<void> {
  const server = httpServer
  httpServer = null
  activePort = null
  unobserveCalls?.()
  unobserveCalls = null
  recentHits.length = 0

  if (!server) {
    announce()
    return Promise.resolve()
  }

  return new Promise((resolve) => {
    server.closeAllConnections()
    server.close(() => {
      log.info('claude.ai-Konnektor beendet')
      announce()
      resolve()
    })
  })
}

/**
 * Bringt den Lauf mit den Einstellungen in Übereinstimmung — wie bei der Fernzugriff-Brücke.
 * Standardmäßig aus: ohne Schalter lauscht auf diesem Port nichts.
 */
export async function applySettings(): Promise<void> {
  const { connectorEnabled, connectorPort } = getSettings()

  if (!connectorEnabled) {
    if (httpServer) await stop()
    else announce()
    return
  }

  if (activePort === connectorPort && httpServer) return
  if (httpServer) await stop()

  try {
    await start(connectorPort)
  } catch (error) {
    log.error('claude.ai-Konnektor konnte nicht gestartet werden', describeError(error))
  }
}

/**
 * Der Pfad muss genau `/<geheimnis>/mcp` sein. Geprüft wird in dieser Reihenfolge:
 * Ratenbegrenzung, Form des Pfads, Geheimnis in konstanter Zeit, Größe des Körpers.
 */
async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
  if (!allowRequest()) {
    // Die Ratenbegrenzung greift vor der Pfadprüfung: sie soll auch das Durchprobieren
    // des Geheimnisses bremsen.
    log.warn('Konnektor-Anfrage wegen Ratenbegrenzung abgewiesen', {
      limitPerMinute: CONNECTOR_RATE_LIMIT_PER_MINUTE,
    })
    response.setHeader('Retry-After', '60')
    sendJson(response, 429, { error: 'rate_limited' })
    return
  }

  const url = (request.url ?? '').split('?')[0] ?? ''
  const segments = url.split('/').filter((segment) => segment !== '')

  if (segments.length !== 2 || segments[1] !== CONNECTOR_MCP_SEGMENT) {
    notFound(response)
    return
  }

  if (!matchesSecret(decodeURIComponent(segments[0]!), ensureSecret())) {
    // Kein 401, kein Hinweis: wer den Pfad nicht kennt, erfährt nichts.
    log.warn('Konnektor-Anfrage mit falschem Pfad abgewiesen')
    notFound(response)
    return
  }

  const declared = Number.parseInt(request.headers['content-length'] ?? '', 10)
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    recordCall('(unbekannt)', null, 'abgelehnt', 'Nachricht zu groß')
    sendJson(response, 413, { error: 'payload_too_large' })
    return
  }

  /**
   * Ein eigener Server samt Transport je Anfrage, zustandslos — wie beim Werkzeugserver der
   * Agenten. So kann keine Antwort in der falschen Anfrage landen.
   */
  const mcp = new McpServer(
    { name: 'orchestrator-connector', version: '1.0.0', title: `${APP_NAME} — claude.ai` },
    {
      capabilities: { tools: {} },
      instructions:
        'Dies ist der Konnektor zum Orchestrator von Enes. Er kann Projekte auflisten, ein ' +
        'Ticketset prüfen, ein Ticketset importieren, eine Datei an ein Ticket hängen und ' +
        'den Start eines Vorhabens ANFRAGEN — mehr nicht. Es lässt sich damit nichts ' +
        'löschen und keine Einstellung ändern, und vor allem lässt sich damit nichts ' +
        'starten: `request_goal_start` legt nur eine Anfrage an, die in Enes\u2019 App auf ' +
        'seine Freigabe wartet. Behaupte nie, ein Vorhaben laufe — ob er freigegeben hat, ' +
        'sagt dir allein `get_start_request`. Prüfe ein Ticketset immer mit ' +
        '`validate_ticket_set`, bevor du es importierst.',
    },
  )
  registerConnectorTools(mcp)

  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
    // Das SDK begrenzt den Körper selbst auf 4 MiB. Base64 von 5 MB ist größer als das —
    // ohne diese Angabe wäre das Größenlimit für Anhänge in Wahrheit der Wert des SDK,
    // und zwar als Transportfehler statt als lesbare Ablehnung des Werkzeugs.
    maxRequestBodySize: MAX_BODY_BYTES,
  })

  response.on('close', () => {
    void mcp.close().catch(() => undefined)
  })

  try {
    await mcp.connect(transport)
    await transport.handleRequest(request, response)
  } catch (error) {
    await mcp.close().catch(() => undefined)
    throw error
  }
}
