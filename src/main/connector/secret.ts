import { randomBytes, timingSafeEqual } from 'node:crypto'
import { getConnectorSecret, setConnectorSecret } from '../app/settings'

/**
 * Das Geheimnis im Pfad ist der **einzige** Zugangsschutz dieses Servers: `claude.ai` ruft
 * Konnektoren von Anthropics Rechnern aus auf und kann dabei keine eigenen Kopfzeilen setzen,
 * ein Token in der Kopfzeile ist also kein Weg. Deshalb gilt:
 *
 * - 32 Byte aus `randomBytes`, base64url — 256 Bit, nicht zu erraten.
 * - Verglichen wird in konstanter Zeit; ein Längenunterschied bricht vorher ab.
 * - Es wird **nie** protokolliert und steht in keiner Fehlermeldung. Wer den Pfad nicht kennt,
 *   bekommt eine 404 und erfährt damit nicht einmal, dass es etwas zu treffen gäbe.
 */
const SECRET_BYTES = 32

export function generateSecret(): string {
  return randomBytes(SECRET_BYTES).toString('base64url')
}

/** Das gespeicherte Geheimnis; beim ersten Zugriff wird eines erzeugt. */
export function ensureSecret(): string {
  const stored = getConnectorSecret()
  if (stored && stored.length >= 32) return stored

  const fresh = generateSecret()
  setConnectorSecret(fresh)
  return fresh
}

/** Erzeugt ein neues Geheimnis und macht damit jeden alten Link sofort ungültig. */
export function rotateSecret(): string {
  const fresh = generateSecret()
  setConnectorSecret(fresh)
  return fresh
}

/**
 * Vergleich in konstanter Zeit. Die Längenprüfung vorab ist unvermeidlich — `timingSafeEqual`
 * wirft bei unterschiedlichen Längen —, verrät aber nur die Länge, nicht den Inhalt.
 */
export function matchesSecret(candidate: string, secret: string): boolean {
  const left = Buffer.from(candidate, 'utf8')
  const right = Buffer.from(secret, 'utf8')
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}
