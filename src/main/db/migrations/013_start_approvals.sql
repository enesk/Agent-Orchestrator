-- Freigaben: eine Startanfrage aus dem claude.ai-Konnektor, die auf Enes' ausdrückliche
-- Entscheidung wartet. Sie liegt in derselben Tabelle wie die Rückfragen (A3) — absichtlich:
-- so erscheint sie dort, wo Enes Rückfragen schon beantwortet, mit derselben
-- Benachrichtigung und demselben Push. Eine zweite Anzeige- und Meldewege-Infrastruktur
-- daneben wäre genau der Fehler, den dieser Weg vermeidet.
--
-- Zwei Dinge unterscheiden eine Freigabe von einer Rückfrage, und nur deshalb gibt es diese
-- Migration überhaupt:
--
--   1. Sie hat KEINEN fragenden Agenten. Eine Rückfrage kommt aus einem Lauf und wird mit
--      demselben Agenten im selben Scope fortgesetzt; eine Freigabe kommt von außen und
--      startet etwas Neues. `agent_id` muss dafür NULL sein dürfen — in SQLite geht das
--      nur über einen Tabellenneubau.
--   2. Ihre Antwort setzt keinen Lauf fort, sondern führt eine Aktion aus. Was zu tun ist,
--      steht in `action`; was dabei herauskam, in `action_result`.
--
-- `kind = 'question'` ist der bisherige Fall und bleibt der Standardwert: alles, was A3
-- schreibt, schreibt weiter wie vorher.

PRAGMA legacy_alter_table = OFF;

CREATE TABLE questions_new (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  -- NULL heißt: niemand hat gefragt — eine Freigabe von außen.
  agent_id     TEXT REFERENCES agents (id) ON DELETE CASCADE,
  goal_id      INTEGER REFERENCES goals (id) ON DELETE SET NULL,
  ticket_id    TEXT REFERENCES tickets (id) ON DELETE SET NULL,
  question     TEXT NOT NULL,
  context      TEXT,
  options      TEXT NOT NULL DEFAULT '[]',
  status       TEXT NOT NULL DEFAULT 'open'
                 CHECK (status IN ('open', 'answered', 'discarded', 'expired')),
  answer       TEXT,
  asked_at     TEXT NOT NULL,
  answered_at  TEXT,
  expires_at   TEXT NOT NULL,
  -- 'question' = Rückfrage eines Agenten (A3), 'approval' = Freigabe mit Aktion.
  kind         TEXT NOT NULL DEFAULT 'question'
                 CHECK (kind IN ('question', 'approval')),
  -- Was bei „Erlauben" geschehen soll, als JSON. NULL bei jeder Rückfrage.
  action       TEXT,
  -- Was dabei herauskam, als JSON: die Kennung des Vorhabens oder der Fehler.
  action_result TEXT,
  -- Eine Freigabe ohne Agenten ist erlaubt, eine Rückfrage ohne Agenten nicht: sie wäre
  -- nicht fortsetzbar. Und eine Freigabe ohne Aktion wäre ein Knopf, der nichts tut.
  CHECK ((kind = 'approval' AND action IS NOT NULL) OR (kind = 'question' AND agent_id IS NOT NULL))
);

INSERT INTO questions_new
  (id, project_id, agent_id, goal_id, ticket_id, question, context, options,
   status, answer, asked_at, answered_at, expires_at, kind, action, action_result)
SELECT
  id, project_id, agent_id, goal_id, ticket_id, question, context, options,
  status, answer, asked_at, answered_at, expires_at, 'question', NULL, NULL
FROM questions;

DROP TABLE questions;
ALTER TABLE questions_new RENAME TO questions;

CREATE INDEX IF NOT EXISTS idx_questions_status_asked ON questions (status, asked_at DESC);
CREATE INDEX IF NOT EXISTS idx_questions_ticket ON questions (ticket_id, status);
-- Die Abfrage, die bei jeder Startanfrage läuft: wie viele Freigaben warten schon?
CREATE INDEX IF NOT EXISTS idx_questions_kind_status ON questions (kind, status);
