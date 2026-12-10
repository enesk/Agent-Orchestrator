import type { TicketImportFile } from '@shared/ticketImport'

/**
 * Enes' Schnittregeln als Prüfung, nicht als Vorschrift: Welche Tickets eines Sets könnten
 * gleichzeitig laufen, und würden zwei davon dieselbe Datei anfassen?
 *
 * Beides ergibt sich allein aus der Importdatei — `depends_on` und `files` —, deshalb stehen
 * hier reine Funktionen ohne Datenbank. Das Epic zählt nicht mit: es ist der Rahmen des Sets
 * und wird nicht bearbeitet.
 */

export interface ScheduleStage {
  /** 1 ist die erste Stufe: alles, was ohne Vorbedingung losgehen kann. */
  stage: number
  externalIds: string[]
}

export interface FileCollision {
  stage: number
  /** Die Datei, wie sie in `files` steht — vergleichen wird normalisiert. */
  file: string
  externalIds: string[]
}

export interface ScheduleAnalysis {
  stages: ScheduleStage[]
  /** Die tiefste Kette, also die Zahl der Stufen. */
  depth: number
  /** Die größte Stufe — so viele Tickets könnten gleichzeitig laufen. */
  widest: number
  collisions: FileCollision[]
  /** Kennungen, die in einem Abhängigkeitszyklus hängen und deshalb nie startbar sind. */
  cyclic: string[]
}

function filesOf(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.filter((entry): entry is string => typeof entry === 'string')
  return []
}

/**
 * Vergleichsform eines Datei-Eintrags. Erlaubt ist beides: ein reiner Pfad und ein Pfad mit
 * Anmerkung („src/main/x.ts — neu"). Verglichen wird kleingeschrieben, ohne Anführungszeichen,
 * Backticks, führendes `./` und ohne die Anmerkung dahinter.
 */
export function normalizeFileEntry(raw: string): string {
  const cleaned = raw.trim().replace(/^[-*]\s+/, '').replace(/[`'"]/g, '').trim()
  const head = cleaned.split(/\s+/).find((part) => part.includes('/') || part.includes('.')) ?? cleaned
  return head.replace(/^\.\//, '').replace(/\/+$/, '').toLowerCase()
}

export function analyzeSchedule(file: TicketImportFile): ScheduleAnalysis {
  const epicId = file.epic?.id
  const entries = file.tickets.filter((entry) => entry.id !== epicId)
  const known = new Set(entries.map((entry) => entry.id))

  // Nur Verweise innerhalb des Sets zählen; auf das Epic oder auf Unbekanntes wartet niemand.
  const dependencies = new Map<string, string[]>()
  for (const entry of entries) {
    const refs = (entry.depends_on ?? []).filter(
      (reference) => reference !== entry.id && known.has(reference),
    )
    dependencies.set(entry.id, [...new Set(refs)])
  }

  const stageOf = new Map<string, number>()
  let remaining = entries.map((entry) => entry.id)

  // Stufe für Stufe: alles, dessen Vorbedingungen schon eine Stufe haben, kommt in die nächste.
  for (let stage = 1; remaining.length > 0; stage += 1) {
    const ready = remaining.filter((id) =>
      (dependencies.get(id) ?? []).every((reference) => stageOf.has(reference)),
    )
    // Nichts mehr startbar: der Rest hängt im Kreis.
    if (ready.length === 0) break
    for (const id of ready) stageOf.set(id, stage)
    remaining = remaining.filter((id) => !stageOf.has(id))
  }

  const byStage = new Map<number, string[]>()
  for (const entry of entries) {
    const stage = stageOf.get(entry.id)
    if (stage === undefined) continue
    const bucket = byStage.get(stage)
    if (bucket) bucket.push(entry.id)
    else byStage.set(stage, [entry.id])
  }

  const stages: ScheduleStage[] = [...byStage.entries()]
    .sort(([a], [b]) => a - b)
    .map(([stage, externalIds]) => ({ stage, externalIds }))

  const collisions: FileCollision[] = []
  for (const { stage, externalIds } of stages) {
    const owners = new Map<string, { file: string; ids: string[] }>()
    for (const id of externalIds) {
      const entry = entries.find((candidate) => candidate.id === id)!
      const seen = new Set<string>()
      for (const raw of filesOf(entry.files)) {
        const key = normalizeFileEntry(raw)
        if (key === '' || seen.has(key)) continue
        seen.add(key)
        const owner = owners.get(key)
        if (owner) owner.ids.push(id)
        else owners.set(key, { file: raw.trim(), ids: [id] })
      }
    }
    for (const { file: name, ids } of owners.values()) {
      if (ids.length > 1) collisions.push({ stage, file: name, externalIds: ids })
    }
  }

  return {
    stages,
    depth: stages.length,
    widest: stages.reduce((max, entry) => Math.max(max, entry.externalIds.length), 0),
    collisions,
    cyclic: remaining,
  }
}
