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
braucht es ein **„Developer ID Application"**-Zertifikat. Es kostet nichts extra, setzt aber
die bezahlte Mitgliedschaft im Apple Developer Program voraus.

> **Nimm das Portal, nicht Xcode.** Xcodes Dialog *Manage Certificates* bricht bei diesem
> Kontotyp mit „Communication with Apple failed — This operation can only be performed by
> the Account Holder" ab, obwohl das Konto in Ordnung ist. Am 10.11.2026 geprüft. Der
> Portal-Weg unten funktioniert und liefert dasselbe Ergebnis.

### 1a — Zertifikatsanforderung erzeugen

Das muss auf dem Rechner passieren, auf dem später signiert wird: dabei entsteht der private
Schlüssel, und der verlässt diesen Mac nie.

Der sichere Weg ist das Terminal — der Zertifikatsassistent der Schlüsselbundverwaltung tut
dasselbe, ist unter macOS 26 aber schwer zu finden (die App liegt nicht mehr unter
*Dienstprogramme*, sondern unter
`/System/Library/CoreServices/Applications/Keychain Access.app`).

```bash
mkdir -p ~/Developer-ID-Zertifikat && chmod 700 ~/Developer-ID-Zertifikat
cd ~/Developer-ID-Zertifikat
openssl genrsa -out developerID.key 2048
chmod 600 developerID.key
openssl req -new -key developerID.key -out developerID.csr -subj "/CN=Enes Kul/C=DE"
# Apples Dateiauswahl filtert auf diese Endung:
cp developerID.csr CertificateSigningRequest.certSigningRequest
```

Kontrolle:

```bash
openssl req -in developerID.csr -noout -subject -verify
# erwartet: "Certificate request self-signature verify OK"
```

### 1b — Im Portal einreichen

1. <https://developer.apple.com/account/resources/certificates/add>
2. Unter **Software** → **Developer ID Application** → **Continue**.
3. **Profile Type:** **G2 Sub-CA (Xcode 11.4.1 or later)**.
4. `CertificateSigningRequest.certSigningRequest` hochladen → **Continue** → **Download**.

Ergebnis: `developerID_application.cer` im Download-Ordner.

### 1c — Mit dem Schlüssel zusammenführen und einspielen

**Nicht doppelklicken.** Der private Schlüssel liegt als Datei und nicht im Schlüsselbund; ein
Doppelklick fände seinen Partner nicht. Stattdessen:

```bash
cd ~/Developer-ID-Zertifikat
cp ~/Downloads/developerID_application.cer .
openssl x509 -inform DER -in developerID_application.cer -out developerID_application.pem

# Gehören Schlüssel und Zertifikat zusammen? Beide Zeilen müssen gleich sein.
openssl rsa  -in developerID.key            -noout -modulus | openssl md5
openssl x509 -in developerID_application.pem -noout -modulus | openssl md5

# In den Anmeldeschlüsselbund importieren
PW=$(openssl rand -hex 16)
openssl pkcs12 -export -legacy \
  -inkey developerID.key -in developerID_application.pem \
  -name "Developer ID Application: Enes Kul (2494AUQ9YE)" \
  -out import-temp.p12 -passout pass:"$PW"
security import import-temp.p12 -k ~/Library/Keychains/login.keychain-db -P "$PW" \
  -T /usr/bin/codesign -T /usr/bin/security -T /usr/bin/productbuild
rm -f import-temp.p12
```

### 1d — Prüfen

```bash
security find-identity -v -p codesigning
```

In der Liste muss eine Zeile wie diese stehen:

```
2) ABCDEF1234567890ABCDEF1234567890ABCDEF12 "Developer ID Application: Enes Kul (2494AUQ9YE)"
```

Die Klammer ist hier die **Team-ID** — bei „Developer ID"-Zertifikaten steht sie dort. (Bei
„Apple Development" nicht: dort ist die Klammer eine Kennung des Zertifikats, und die Team-ID
steckt im `OU`-Feld. Nicht verwechseln.) Taucht nur „Apple Development: …" auf, hat Schritt 1
nicht funktioniert — ohne dieses Zertifikat ist der Rest sinnlos.

Der Beweis, dass damit auch wirklich unterschrieben werden kann — an einer Wegwerfdatei, nicht
an der App:

```bash
T=$(mktemp -d); cp /bin/echo "$T/probe"
codesign --force --timestamp --options runtime \
  --sign "Developer ID Application: Enes Kul (2494AUQ9YE)" "$T/probe"
codesign --verify --strict --verbose=2 "$T/probe"
codesign -dv --verbose=4 "$T/probe" 2>&1 | grep -E "Authority|TeamIdentifier|flags"
rm -rf "$T"
```

Erwartet: `valid on disk`, `flags=0x10000(runtime)`, und die drei Autoritäten
*Developer ID Application → Developer ID Certification Authority → Apple Root CA*.

Dass `--timestamp` durchläuft, ist mehr als eine Formalie: der Zeitstempel hält die Signatur
gültig, **nachdem das Zertifikat abgelaufen ist**. Ohne ihn würden ausgelieferte Versionen am
Ablauftag unbrauchbar. Das Ablaufdatum selbst steht in der Ausgabe von
`security find-certificate -c "Developer ID Application" -p | openssl x509 -noout -dates`.

### 1e — Den privaten Schlüssel sichern

Nicht aufschieben. Apple kann dir das Zertifikat jederzeit neu ausstellen, den privaten
Schlüssel nie. Ohne ihn lässt sich keine Aktualisierung mehr unterschreiben, die zu den schon
ausgelieferten Versionen passt.

Nach 1c liegt der Schlüssel noch **unverschlüsselt** als Datei. Also in eine passwortgeschützte
Sicherung packen und das Rohmaterial wegwerfen:

```bash
cd ~/Developer-ID-Zertifikat
openssl pkcs12 -export -legacy \
  -inkey developerID.key -in developerID_application.pem \
  -name "Developer ID Application: Enes Kul (2494AUQ9YE)" \
  -out DeveloperID-Backup.p12          # fragt interaktiv nach einem Passwort

openssl pkcs12 -in DeveloperID-Backup.p12 -nokeys -noout -legacy && echo "Sicherung lesbar"
rm -P developerID.key developerID.csr CertificateSigningRequest.certSigningRequest
```

Die `DeveloperID-Backup.p12` gehört an einen Ort, der ein Festplattenversagen überlebt, das
Passwort in den Passwortmanager. Mit beidem zusammen lässt sich die Signieridentität auf jedem
Mac wiederherstellen.

> Erzeug das Zertifikat **einmal**. Apple begrenzt die Zahl gültiger Developer IDs pro Konto;
> jeder Fehlversuch verbraucht einen Platz. Überflüssige lassen sich im Portal zurückziehen —
> aber nie eines, mit dem schon etwas veröffentlicht wurde.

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

**4b. Bauen — ohne Hochladen.** electron-builder lädt die Dateien **parallel** hoch, und wenn
der Release noch nicht existiert, stellen alle Vorgänge gleichzeitig „gibt es nicht" fest und
legen je einen an — das Ergebnis sind zwei Releases mit demselben Tag und den Dateien darauf
verteilt. Am 10.11.2026 bei v2.0.0 passiert, danach noch zweimal. Deshalb wird nicht mehr
beim Bauen hochgeladen, sondern erst in 4d, in einem Schritt:

```bash
npm run build && npx electron-builder --mac --publish never
```

Was dabei passiert, in dieser Reihenfolge:

1. `electron-vite build` baut Main, Preload und Renderer nach `out/`.
2. `electron-builder` packt die App, unterschreibt sie mit „Developer ID Application" und
   der gehärteten Laufzeit (`assets/entitlements.mac.plist`).
3. Notarisierung wird übersprungen, solange `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` und
   `APPLE_TEAM_ID` nicht in der Umgebung stehen. Mit ihnen geht die App zu Apple, und
   **das dauert fünf bis zwanzig Minuten**, in denen die Ausgabe stillsteht — nicht abbrechen.
4. In `release/` entstehen `.dmg`, `.dmg.blockmap`, `.zip`, `.zip.blockmap` und
   `latest-mac.yml`.

**4c. Vor dem Hochladen nachweisen, dass das Paket stimmt.** Drei Prüfungen, jede ein
Abbruchgrund:

```bash
# 1. Sucht der Updater nach veröffentlichten Releases — nicht nach Entwürfen?
grep releaseType "release/mac-arm64/Orchestrator Agent.app/Contents/Resources/app-update.yml"
```

Erwartet: `releaseType: release` oder die Zeile fehlt ganz. Steht dort `draft`, ist die
fertige App blind: Entwürfe sind ohne Authentifizierung unsichtbar, und die Suche endet mit
„No published versions on GitHub".

```bash
# 2. Liegt der vollständige Produktionsbaum im app.asar?
npx asar extract "release/mac-arm64/Orchestrator Agent.app/Contents/Resources/app.asar" /tmp/asar-check
```

Dann für jede der Produktionsabhängigkeiten aus `package.json` den Einstiegspunkt mit Nodes
Resolver auflösen (`require.resolve` mit `paths: ['/tmp/asar-check']`). Jede fehlgeschlagene
Auflösung ist ein Abbruchgrund. Zusätzlich müssen die transitiven Brocken da sein (`conf`,
`type-fest`, `unified`, `vfile`) und die Entwicklungswerkzeuge nicht (`electron`,
`typescript`, `vite`, `tailwindcss`).

```bash
# 3. Führt latest-mac.yml die ZIP als `path`?
grep -A2 '^path:' release/latest-mac.yml
```

Squirrel.Mac spielt ausschließlich ZIPs ein. Zeigt `path` auf das DMG, bricht
electron-updater mit „ZIP file not provided" ab.

**4d. In einem Schritt hochladen und veröffentlichen.** Kein Entwurf — die installierten Apps
suchen nach veröffentlichten Releases:

```bash
gh release create v2.0.1 --repo enesk/Agent-Orchestrator-releases \
  --title v2.0.1 --notes "Was sich geändert hat." \
  release/*.dmg release/*.dmg.blockmap release/*.zip release/*.zip.blockmap \
  release/latest-mac.yml
```

> `gh` ersetzt Leerzeichen in Dateinamen durch Punkte. Die hochgeladenen Namen **müssen**
> exakt denen in `latest-mac.yml` entsprechen. Passt das nicht, die Dateien vorher umbenennen
> und `latest-mac.yml` an die neuen Namen angleichen — niemals umgekehrt.

**4e. Nachsehen, dass der Release vollständig ist:**

```bash
gh api repos/enesk/Agent-Orchestrator-releases/releases \
  -q '.[] | "id=\(.id) tag=\(.tag_name) draft=\(.draft) assets=\([.assets[].name] | join(\", \"))"'
gh api repos/enesk/Agent-Orchestrator-releases/releases/latest -q .tag_name
```

Erwartet: **genau ein** Eintrag je Version mit fünf Dateien, `draft=false`,
`prerelease=false`, und `releases/latest` nennt die neue Version.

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

**Xcode: „Communication with Apple failed — This operation can only be performed by the
Account Holder"** im Dialog *Manage Certificates*. Keine Aussage über dein Konto: Xcodes
Dialog kommt bei diesem Kontotyp mit Developer-ID-Zertifikaten nicht zurecht. Nimm das
Portal, Schritt 1a bis 1c. Dort wird dieselbe Sorte Zertifikat problemlos ausgestellt.

**„Notarization failed"** — Apple nennt den Grund. Den vollen Bericht holen:

```bash
xcrun notarytool history --apple-id "$APPLE_ID" --team-id "$APPLE_TEAM_ID" \
  --password "$APPLE_APP_SPECIFIC_PASSWORD"
xcrun notarytool log <submission-id> --apple-id "$APPLE_ID" --team-id "$APPLE_TEAM_ID" \
  --password "$APPLE_APP_SPECIFIC_PASSWORD"
```

Der häufigste Grund ist eine fehlende gehärtete Laufzeit an einem mitgelieferten Binary —
dann steht in `assets/entitlements.mac.plist` etwas nicht, was dort stehen müsste.

**Zwei Entwürfe mit demselben Tag, Dateien darauf verteilt.** Der Wettlauf aus 4b. `gh`
spricht Releases über den Tag an und erwischt dann den falschen — über die ID geht es:

```bash
# Fehlende Datei in den richtigen Entwurf nachladen
gh api --method POST \
  "https://uploads.github.com/repos/enesk/Agent-Orchestrator-releases/releases/<ID>/assets?name=<DATEINAME>" \
  -H "Content-Type: application/octet-stream" --input <PFAD>

# Den leeren Entwurf wegräumen
gh api --method DELETE repos/enesk/Agent-Orchestrator-releases/releases/<ID>
```

Der Dateiname auf GitHub hat **Bindestriche statt Leerzeichen** (`Orchestrator-Agent-…`), die
lokale Datei nicht. Er muss zu dem passen, was in `latest-mac.yml` unter `url:` steht.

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
