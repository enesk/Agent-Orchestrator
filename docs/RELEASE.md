# Eine Version herausgeben

Diese Anleitung ist für den Fall gedacht, dass du das noch nie gemacht hast. Sie ist von
oben nach unten abzuarbeiten. Schritte 1 bis 3 sind **einmalig**; Schritt 4 wiederholt sich
bei jeder Version.

Was am Ende passiert: die App wird gebaut, mit deinem Apple-Zertifikat unterschrieben, von
Apple notarisiert und als `.dmg` in das öffentliche Release-Repo
[enesk/Agent-Orchestrator-releases](https://github.com/enesk/Agent-Orchestrator-releases)
geladen. Der Quellcode bleibt im privaten Repo. Jede installierte App findet die neue
Version von selbst.

---

## Schritt 1 — Das Zertifikat „Developer ID Application" anlegen

Im Schlüsselbund liegt bisher nur **„Apple Development: Enes Kul"**. Damit kann man die App
auf dem eigenen Rechner starten, aber **nicht** verteilen und **nicht** notarisieren. Dafür
braucht es ein **„Developer ID Application"**-Zertifikat. Das musst du einmal selbst
anlegen — es kostet nichts, du brauchst nur die bezahlte Apple-Developer-Mitgliedschaft.

Der bequeme Weg geht über Xcode:

1. Xcode öffnen → Menü **Xcode → Settings…** → Reiter **Accounts**.
2. Links deinen Apple-Account auswählen. Unten rechts **Manage Certificates…** klicken.
3. Unten links auf **+** → **Developer ID Application** wählen.
4. Xcode erzeugt das Zertifikat, lädt es herunter und legt es samt privatem Schlüssel in
   deinen Schlüsselbund. Fertig.

Falls Xcode nicht installiert ist, geht es auch im Browser:

1. Im Schlüsselbundverwaltung (Keychain Access) eine Zertifikatsanforderung erzeugen:
   Menü **Schlüsselbundverwaltung → Zertifikatsassistent → Zertifikat von einer
   Zertifizierungsinstanz anfordern…**
   - **E-Mail-Adresse:** deine Apple-ID
   - **Allgemeiner Name:** `Enes Kul`
   - **Anforderung:** *Auf der Festplatte speichern* ankreuzen, Schlüsselpaar selbst angeben
   - Schlüsselgröße **2048 Bit**, Algorithmus **RSA**
   - Ergebnis ist eine Datei `CertificateSigningRequest.certSigningRequest`.
2. Auf <https://developer.apple.com/account/resources/certificates/list> anmelden →
   **+** → **Developer ID Application** → **Profile Type: G2 Sub-CA** →
   die `.certSigningRequest` hochladen → **Continue** → **Download**.
3. Die heruntergeladene `.cer`-Datei doppelklicken. Sie landet im Schlüsselbund und findet
   dort den privaten Schlüssel von Schritt 1.

**Danach prüfen**, dass das Zertifikat wirklich da ist:

```bash
security find-identity -v -p codesigning
```

In der Liste muss eine Zeile wie diese stehen:

```
1) ABCDEF1234567890ABCDEF1234567890ABCDEF12 "Developer ID Application: Enes Kul (2494AUQ9YE)"
```

Taucht nur „Apple Development: …" auf, hat Schritt 1 nicht funktioniert — ohne dieses
Zertifikat ist der Rest sinnlos.

> Die Zeichenfolge in Klammern ist deine **Team-ID**: `2494AUQ9YE`.

---

## Schritt 2 — App-spezifisches Passwort für die Notarisierung

Die Notarisierung lädt die fertige App zu Apple hoch, dort wird sie auf Schadsoftware
geprüft und das Ergebnis an die App geheftet. Ohne das zeigt macOS beim ersten Start die
Warnung „kann nicht geöffnet werden, da sie von einem nicht verifizierten Entwickler
stammt". Dafür braucht Apple ein eigenes Passwort — **nicht** dein normales Apple-ID-Passwort.

1. Auf <https://account.apple.com/account/manage> anmelden.
2. Unter **Anmelden und Sicherheit** → **App-spezifische Passwörter** → **Passwort erzeugen**.
3. Als Namen etwas Wiedererkennbares nehmen, z. B. `electron-builder notarize`.
4. Das angezeigte Passwort der Form `abcd-efgh-ijkl-mnop` **sofort kopieren** — es wird
   nie wieder angezeigt.

---

## Schritt 3 — Umgebungsvariablen setzen

Vier Werte müssen in der Shell stehen, in der du baust. **Sie gehören nicht ins Repo** —
keine `.env`-Datei, die eingecheckt wird.

| Variable | Wert | Wofür |
| --- | --- | --- |
| `APPLE_ID` | deine Apple-ID (E-Mail) | Notarisierung |
| `APPLE_APP_SPECIFIC_PASSWORD` | das Passwort aus Schritt 2 | Notarisierung |
| `APPLE_TEAM_ID` | `2494AUQ9YE` | Notarisierung |
| `GH_TOKEN` | GitHub-Token mit `repo`-Recht | Hochladen ins Release-Repo |

Das `GH_TOKEN` bekommst du am einfachsten über die GitHub-CLI, die du schon installiert hast:

```bash
gh auth token
```

Der empfohlene Weg, die vier Werte dauerhaft und außerhalb des Repos zu halten: eine Datei
`~/.orchestrator-release.env` mit Rechten nur für dich.

```bash
cat > ~/.orchestrator-release.env <<'EOF'
export APPLE_ID="deine@apple-id.de"
export APPLE_APP_SPECIFIC_PASSWORD="abcd-efgh-ijkl-mnop"
export APPLE_TEAM_ID="2494AUQ9YE"
export GH_TOKEN="ghp_…"
EOF
chmod 600 ~/.orchestrator-release.env
```

Vor jedem Bauen einmal einlesen:

```bash
source ~/.orchestrator-release.env
```

Kontrolle, dass alles gesetzt ist (es darf nichts leer bleiben):

```bash
echo "APPLE_ID=$APPLE_ID TEAM=$APPLE_TEAM_ID PW=${APPLE_APP_SPECIFIC_PASSWORD:+gesetzt} GH=${GH_TOKEN:+gesetzt}"
```

> Falls `security find-identity` mehrere „Developer ID Application"-Zertifikate zeigt, kannst
> du die Wahl festnageln: `export CSC_NAME="Developer ID Application: Enes Kul (2494AUQ9YE)"`.
> Bei genau einem Zertifikat ist das nicht nötig.

---

## Schritt 4 — Eine Version bauen und veröffentlichen

Das ist der Teil, der sich wiederholt.

**4a. Versionsnummer erhöhen.** `electron-updater` vergleicht nur Versionsnummern; eine
Version, die schon draußen ist, wird nie ersetzt.

```bash
npm version patch --no-git-tag-version   # 2.0.0 → 2.0.1
```

(`minor` für neue Funktionen, `major` für Brüche. `--no-git-tag-version` lässt Git in Ruhe;
committen kannst du danach wie immer.)

**4b. Bauen, unterschreiben, notarisieren, hochladen — ein Befehl:**

```bash
source ~/.orchestrator-release.env
npm run release:mac
```

Was dabei passiert, in dieser Reihenfolge:

1. `electron-vite build` baut Main, Preload und Renderer nach `out/`.
2. `electron-builder` packt die App, unterschreibt sie mit „Developer ID Application" und
   der gehärteten Laufzeit (`assets/entitlements.mac.plist`).
3. Die App geht zur Notarisierung an Apple. **Das dauert: fünf bis zwanzig Minuten**, in
   denen die Ausgabe stillsteht. Das ist normal, nicht abbrechen.
4. Das Ergebnis wird an die App geheftet (`stapler`), dann entsteht das `.dmg` in `release/`.
5. Das `.dmg` und die `latest-mac.yml` werden als **Entwurf** eines Releases in
   `enesk/Agent-Orchestrator-releases` hochgeladen.

**4c. Den Release-Entwurf veröffentlichen.** Solange der Entwurf nicht veröffentlicht ist,
sieht ihn keine installierte App:

```bash
gh release list --repo enesk/Agent-Orchestrator-releases
gh release edit v2.0.1 --repo enesk/Agent-Orchestrator-releases --draft=false
```

Ab diesem Moment finden alle installierten Apps die neue Version — beim Start und danach
alle sechs Stunden. Geladen wird im Hintergrund, **eingespielt erst beim nächsten Beenden**.
Ein laufender Agentenlauf wird dafür nie abgebrochen.

---

## Prüfen, dass die Signatur sitzt

Nach dem Bauen liegt die App unter
`release/mac-arm64/Orchestrator Agent.app`. Diese drei Prüfungen sollten alle durchgehen:

```bash
# 1. Ist die Signatur in sich gültig und vollständig?
codesign --verify --deep --strict --verbose=2 "release/mac-arm64/Orchestrator Agent.app"
```

Erwartet: `… valid on disk` und `… satisfies its Designated Requirement`.

```bash
# 2. Mit welchem Zertifikat, und ist die gehärtete Laufzeit an?
codesign -dv --verbose=4 "release/mac-arm64/Orchestrator Agent.app" 2>&1 | grep -E "Authority|flags|TeamIdentifier"
```

Erwartet:
- `Authority=Developer ID Application: Enes Kul (2494AUQ9YE)`
- `TeamIdentifier=2494AUQ9YE`
- `flags=0x10000(runtime)` — das `runtime` ist die gehärtete Laufzeit. Fehlt es, scheitert
  die Notarisierung.

```bash
# 3. Würde Gatekeeper die App durchlassen? Das prüft auch die Notarisierung.
spctl --assess --type execute --verbose=4 "release/mac-arm64/Orchestrator Agent.app"
```

Erwartet: `accepted` und `source=Notarized Developer ID`.

Steht dort `source=Developer ID` **ohne** „Notarized", ist unterschrieben, aber die
Notarisierung fehlt. Dann nachsehen, ob die drei `APPLE_*`-Variablen gesetzt waren.

```bash
# 4. Hängt das Notarisierungs-Ticket wirklich an der App?
xcrun stapler validate "release/mac-arm64/Orchestrator Agent.app"
```

Erwartet: `The validate action worked!`.

Und für das `.dmg` selbst:

```bash
spctl --assess --type open --context context:primary-signature --verbose=4 \
  release/Orchestrator*.dmg
```

---

## Wenn etwas schiefgeht

**„skipped macOS application code signing reason=cannot find valid … identity"**
Das „Developer ID Application"-Zertifikat fehlt oder liegt in einem anderen Schlüsselbund.
Schritt 1 wiederholen und mit `security find-identity -v -p codesigning` prüfen.

**„Notarization failed"** — Apple nennt den Grund. Den vollen Bericht holen:

```bash
xcrun notarytool history --apple-id "$APPLE_ID" --team-id "$APPLE_TEAM_ID" \
  --password "$APPLE_APP_SPECIFIC_PASSWORD"
xcrun notarytool log <submission-id> --apple-id "$APPLE_ID" --team-id "$APPLE_TEAM_ID" \
  --password "$APPLE_APP_SPECIFIC_PASSWORD"
```

Der häufigste Grund ist eine fehlende gehärtete Laufzeit an einem mitgelieferten Binary —
dann steht in `assets/entitlements.mac.plist` etwas nicht, was dort stehen müsste.

**Die App findet keine Aktualisierung.** Drei Dinge prüfen:
1. Ist der Release in `enesk/Agent-Orchestrator-releases` **veröffentlicht** und kein Entwurf?
2. Liegt neben dem `.dmg` auch die `latest-mac.yml`? Ohne sie kann `electron-updater` nichts
   vergleichen.
3. Ist die Versionsnummer wirklich **höher** als die installierte? Zu sehen in
   *Einstellungen → Aktualisierung*; dort steht auch der letzte Fehler, falls einer kam.

**Die Suche läuft im Entwicklungsbetrieb nicht.** Richtig so: Aktualisierungen gibt es nur in
der gepackten App. `npm run dev` zeigt in den Einstellungen deshalb den Hinweis
„Aktualisierungen gibt es nur in der installierten App".

---

## Was die App von sich aus tut

- **Sucht** 20 Sekunden nach dem Start und danach alle sechs Stunden nach einer neuen Version.
- **Lädt** sie im Hintergrund, ohne zu fragen.
- **Spielt sie ein**, sobald du die App das nächste Mal beendest (`autoInstallOnAppQuit`).
- **Erzwingt nie einen Neustart.** Es gibt keinen Programmpfad, der von sich aus
  `quitAndInstall` aufruft.
- **Zeigt** in der Kopfzeile ein unauffälliges „Update bereit" und in
  *Einstellungen → Aktualisierung* einen Knopf **„Jetzt neu starten"**.
- **Sperrt diesen Knopf**, solange Agentenläufe oder Vorhaben arbeiten, und nennt die Zahl.
  Erst wenn alle fertig sind, lässt er sich drücken.

Der Autostart (*Einstellungen → Verhalten → „Beim Anmelden starten"*) ist standardmäßig
**aus** und wirkt nur in der installierten App.
