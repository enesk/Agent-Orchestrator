-- Archiv für Vorhaben: Ein abgeschlossenes Vorhaben soll das Ticketboard nicht länger
-- füllen, aber auch nicht verloren gehen. Es verschwindet vom Board und bleibt im Archiv
-- lesbar, bis der Nutzer es dort löscht.
--
-- Bewusst eine eigene Spalte und nicht `status = 'done'`: Archiviert ist eine Entscheidung
-- über die Sichtbarkeit, `status` ist eine Aussage über die Arbeit. Nur getrennt lässt sich
-- ein Vorhaben wiederherstellen, ohne seinen Status zu verfälschen — und nur getrennt kann
-- ein abgeschlossenes Vorhaben mit liegengebliebenen Tickets auf dem Board stehen bleiben.

ALTER TABLE goals ADD COLUMN archived_at TEXT;

-- Die beiden Abfragen, die es gibt: die aktive Liste eines Projekts (archived_at IS NULL)
-- und das Archiv eines Projekts, nach Archivierungszeit sortiert.
CREATE INDEX IF NOT EXISTS idx_goals_archived ON goals (project_id, archived_at);

-- Bestandsdaten: Was abgeschlossen ist und keine offenen Tickets hinterlässt, wandert
-- rückwirkend ins Archiv — sonst müsste der Nutzer Jahre an fertigen Vorhaben von Hand
-- wegräumen. Als Archivierungszeitpunkt gilt der Abschluss; fehlt er, die letzte Änderung.
--
-- Vorhaben mit mindestens einem nicht erledigten Ticket bleiben unangetastet: Ihre offene
-- Arbeit steht weiter auf dem Board, wo der Nutzer sie sehen muss. Still verschwindende
-- offene Tickets wären schlimmer als ein volles Board. Wer so ein Vorhaben trotzdem
-- wegräumen will, archiviert es in der Oberfläche von Hand.
--
-- Gelöscht wird hier nichts, es wird nur ein Zeitstempel gesetzt.
UPDATE goals
   SET archived_at = COALESCE(completed_at, updated_at)
 WHERE archived_at IS NULL
   AND status = 'done'
   AND NOT EXISTS (
         SELECT 1 FROM tickets t WHERE t.goal_id = goals.id AND t.status <> 'done'
       );
