# Alpine Ty · Masterplan für die Arbeit mit mehreren Terminals

**Ausgangspunkt** · [0.7.0 auf main](https://github.com/hackit90/alpty/commit/2db0a9b), lokal am 20. Dezember 2026 übernommen. Dieser Plan ergänzt die [bisherige Roadmap](../MASTERPLAN.md). Er beschreibt die Weiterentwicklung nach Version 0.7.0.

## Ziel im Alltag

Öffne zwei Shells nebeneinander und lass eine dritte im Hintergrund. Sende `hostname` an die sichtbaren Shells und prüfe deren Ausgabe. Starte danach ein gespeichertes Makro mit einem gemeinsamen Parameter. Jede Shell erhält dieselben freigegebenen Schritte. Wenn eine Verbindung abbricht, erkennst du, wie weit der Lauf kam und welche Terminals du prüfen musst. Die dritte Shell bleibt unberührt.

## Vergleich und Entscheidungen

- [PuTTY, Abschnitt 3.1.3.3](https://the.earth.li/~sgtatham/putty/0.85/htmldoc/Chapter3.html) bietet Duplizieren und Neustart einer Sitzung. Für Alpine Ty soll sich ein zweites Terminal mit demselben Profil direkt neben dem ersten öffnen lassen. Die neue Sitzung durchläuft den gewohnten Verbindungsdialog. Zugangsdaten und laufende Prozesse werden nicht kopiert.
- [MobaXterm, Abschnitt 1.3](https://mobaxterm.mobatek.net/documentation.html) zeigt mehrere Terminals und verteilt Tastenanschläge mit MultiExec. Alpine Ty verteilt eine bewusst bestätigte Eingabe. Tastendrücke im Terminal und Passwortabfragen bleiben auf das einzelne Ziel beschränkt. Für Befehlsfolgen lässt sich die Zielauswahl wiederverwenden.
- [MobaXterm, Versionshinweise](https://mobaxterm.mobatek.net/download-home-edition.html) beschreiben unter anderem Ausgabebedingungen und das Duplizieren von Makros. Alpine Ty hat bereits Aufnahme, Bibliothek, Parameter, Import, Pausen und Textsuche in neuer Ausgabe. Diese Funktionen sollen für mehrere Ziele zusammenarbeiten. Bestehende Makros, Sitzungen und der Tresor bleiben lesbar.

## Gemeinsame Planung

| Beitrag | Übernahme und Abwägung |
| --- | --- |
| Codex Astra 6.3 Ultra, Quellcodeprüfung | Die bisherige Auswahl merkt sich zunächst nur den Tab. Die Eingabe kann Zeilenumbrüche verlieren. Für den Mehrfachversand den vorhandenen quittierten und abbrechbaren Schreibweg der Makros nutzen. |
| Google Gemini 4 Neon XHigh, Prüfung des Bedienkonzepts | Sichtbare Ziele von Hintergrund-Tabs unterscheiden. Veraltete Ziele melden, pro Terminal zeigen, worauf der Ablauf wartet. Die laufende Wiedergabe unter den Terminals anzeigen. Die Auswahl und die Prüfung bleiben in einem Dialog, damit normale Eingaben nicht versehentlich Teil eines Befehls werden. |
| Claude Opus 5.5 High, Gegenprüfung der beiden Vorschläge | Fortschritt und Fehler je Ziel trennen, niemals selbsttätig wiederholen. Opus schlägt vor, nach einem Teilausfall mit den übrigen Zielen weiterzulaufen. Für die erste Umsetzung gilt die strengere Gruppenregel. Wer allen denselben Ablauf erteilt, soll vor einer Abweichung neu entscheiden. |

Die externe Gegenprüfung beruhte auf einer Funktionsbeschreibung und den strittigen Entwurfsentscheidungen. Der lokale Codeabgleich, die Umsetzung und die Abnahme erfolgen in diesem Projekt.

## Umsetzung und Abnahme

| Priorität | Arbeitsbereich | Muss vor der Übergabe funktionieren |
| --- | --- | --- |
| 1 | Ziele und Eingaben | Ein gemeinsamer Wähler für Einzelbefehl und Makro zeigt Titel, Adresse und Sprungserver. Er bindet jede Auswahl an Tab und laufende Verbindung. Alle, sichtbare und keine lassen sich schnell wählen. Offline-Tabs, SFTP, RDP und VNC sind ausgeschlossen. Nach Verbindungswechsel ist eine bewusste Neuauswahl nötig. |
| 2 | Gemeinsamer Befehl | Einzeilige Eingabe mit optionalem Enter, Vorschau vor dem Senden, keine still zusammengezogenen Zeilen. Quittierte Übertragung und Abbruch. Nach einem Fehler sind bestätigte, unklare und noch nicht angesprochene Ziele unterscheidbar. Für einen weiteren Befehl bleibt die Gruppe nur auf ausdrücklichen Wunsch erhalten. |
| 3 | Makros | Einmal Parameter einsetzen und das Ergebnis vor dem Start lesen. Schrittweise Freigabe als Standard. Zeitsteuerung als Option. Pro Schritt erhalten die gewählten Terminals parallel ihre Eingabe. Erst wenn jede Übertragung und jede verlangte Textsuche abgeschlossen ist, darf es weitergehen. Ein Ziel kann kein anderes quittieren. |
| 4 | Arbeitsfläche | Die Zielterminals für das Makro nebeneinander zeigen. Das aktuelle Layout behalten, wenn es passt. Direkte Aktion zum Duplizieren in die geteilte Ansicht. Bestehende Makros als bearbeitbare Kopie öffnen. Deutsch und Englisch, Tastaturbedienung und 900 × 610 Pixel prüfen. |
| 5 | Fehler und Nachweise | Abbruch bei Esc, Fensterwechsel, geänderter Verbindung, 30 Sekunden ohne Ausgabetreffer oder Schreibfehler. Kein automatisches Wiederholen. Tests für zwei von drei Terminals, acht Bereiche, zeitversetzte Antworten, Timeout, Doppelklick und Abbruch. Echte lokale PTYs separat von simulierten Browserereignissen prüfen. |

**Grenze einer Bestätigung** · Die Übergabe an den Transport beweist keinen erfolgreichen Shell-Befehl. Auch ein Echo kann eine Textsuche erfüllen. Stopp kann bereits gesendete Zeichen nicht zurückholen. Das gilt besonders bei unklaren Teilfehlern.

## Zweite Prüfung am 21. Dezember 2026

Die [deutsche Anleitung](Anleitung.md) beschreibt die Bedienung. Der [native SSH-Test](NativeSSH.md) lässt sich mit einem temporären SSH-Agenten und einer lokalen Testgegenstelle wiederholen.

| Vergleich | Umsetzung |
| --- | --- |
| [PuTTY, Verbindungsereignisse und Kopieren des Verlaufs](https://the.earth.li/~sgtatham/putty/0.85/htmldoc/Chapter3.html) | Bis zu 100 zeitgestempelte Ereignisse pro SSH-, SFTP- oder X11-Tab. Ein laufender Aufbau kann abgebrochen, ein wartender Versuch vorgezogen werden. Das separate Kopieren des aktiven Terminalpuffers erfordert eine Bestätigung. |
| [MobaXterm, Ordner, Makros und Dateinavigation](https://mobaxterm.mobatek.net/download-home-edition.html) | Ordner mit zwei bis acht Profilen als Offline-Bereiche vorbereiten. Die Anmeldung erfolgt einzeln. Vorlagen liefern unabhängige Kopien ihrer Schritte. Die Dateilisten unterstützen Pfeile, Pos1, Ende, Enter und Rücktaste. |
| [MobaXterm, MultiExec](https://mobaxterm.mobatek.net/documentation.html) | Der Versand bleibt an geprüfte Eingaben und die konkreten aktiven Verbindungen gebunden. Interaktive Anmeldeeingaben lassen sich so weiterhin getrennt behandeln. |

**Abnahme** · Drei Läufe in der nativen macOS-Test-App bestanden. Pro Lauf öffnete die App acht echte SSH-Sitzungen an einem lokalen AsyncSSH-Server. Der SSH-Agent nutzte eine temporäre Identität. Zwei Konten erhielten den Einzelbefehl. Bei acht Konten prüfte die Gegenseite die genaue Reihenfolge von je drei weiteren Befehlen. Insgesamt kamen 26 Befehlszeilen an. Die Streams lieferten je 1 MiB Testausgabe vor dem verlangten Treffer. Ein verspäteter Treffer hielt die nächste Eingabe für alle Ziele zurück.

Der Server trennte beim nächsten Makro eine Sitzung. Kein Folgeschritt kam an. Bei einer weiteren Trennung blieb die frühere Sendeauswahl nach der automatischen Neuanmeldung ungültig. Die Gegenstelle sah den Abbruch einer verzögerten Anmeldung. Nach dem Wechsel des Hostschlüssels wurde die Verbindung vor dem ersten Anmeldeversuch blockiert. Der SFTP-Editor schrieb eine Datei mit erhaltenen CRLF-Zeilenenden, die der Server bytegenau verglich.

**Regressionsprüfung** · 159 Chromium- und 159 WebKit-Fälle bestanden mit simulierter nativer Schnittstelle. Dazu kommen 144 Rust- und 22 JavaScript-Tests. Zwei serielle Pseudoterminals empfingen denselben Befehl mit unterschiedlichen Zeilenenden. Die drei unabhängigen Bedienprüfungen führten zu zusätzlichen Tests für Doppelklick, Fokus nach Esc, lange Namen und gleichnamige Profile. Ein weiterer Test deckt einen Systemfarbwechsel beim Start ab.

**Plattformen** · Universal-App für arm64 und x86_64 gebaut und auf Apple Silicon aus der geprüften DMG-Kopie gestartet. Windows x64 mit LLVM-MinGW kompiliert und mit Laufzeit-DLLs lokal gepackt. Die Windows- und Intel-Testprogramme wurden auf dem ARM-Mac nur kompiliert. Die macOS-Signatur ist ad hoc. Die Windows-Dateien sind unsigniert. Es wurde kein Versions-Tag erstellt.

**Offen** · Physische serielle Adapter, externe Kundennetze, Langzeittests und native Läufe auf Windows und Intel-Macs bleiben getrennte Prüfungen. Eigenständige Fenster, echte Tastenwiederholung an alle Ziele, fortsetzbare Dateiübertragungen und weitere Protokolle sind in dieser Änderung nicht enthalten. Siehe [Roadmap](../MASTERPLAN.md).

## Lokale Abnahme am 20. Dezember 2026

Der lokale Build trägt weiterhin die Versionsnummer 0.7.0. Am 20. Dezember wurde keine neue Version veröffentlicht. Die macOS-App für Apple Silicon ist lokal ad hoc signiert. Es gab keine Developer-ID-Signierung oder Notarisierung.

| Prüfung | Ergebnis | Aussage |
| --- | --- | --- |
| JavaScript | 22 von 22 bestanden | Zielbindung, Makroformat, Beispielimport, Parameter, Schrittfolge und Abbruch |
| Rust | 143 von 143 bestanden | Unter anderem drei echte lokale PTYs. Zwei getrennt adressierte Shells lasen dieselben Zeilen, die dritte ausschließlich ihre eigenen Kontrollzeilen. |
| Chromium | 139 von 139 bestanden | Gesamte Browser-Suite mit simulierten nativen Ereignissen. Einschließlich acht Terminals, Teilausfall, Zeitüberschreitung, Neuverbindung, Upload und Editorentwurf |
| WebKit 2388 | 46 von 46 ausgewählten Fällen bestanden | Tastatur, Gruppenausführung und Tab-Aktionen mit simulierter nativer Schnittstelle. Die WebKit-Prüfung verwendete die lokal verfügbare Revision. |
| Native Test-App auf macOS | Dreimal sechs von sechs Kontrollzeilen in der erwarteten Reihenfolge | Eigene Testkennung, temporäres Benutzerverzeichnis, gebaute Oberfläche, Tauri und zwei lokale Shells. Ein gemeinsamer Befehl und zwei Makroschritte, dazwischen eine Ausgabeprüfung je Shell. |
| Paket | Build, ZIP-Prüfsumme, Signaturprüfung nach Entpacken und Start bestanden | Das entpackte Programm legte im leeren Testprofil seinen Datenordner an. Der vollständige Ablauf mit echten Shells lief in der separaten Test-App. |
| Statische Prüfungen | Bestanden | TypeScript, Prettier für die geänderten Dateien, Rustfmt, Clippy mit Warnungen als Fehler und Git-Diff-Prüfung |

Drei unabhängige UX- und UI-Prüfungen an der Umsetzung führten unter anderem zu einer eindeutigen Nummerierung der Terminals, dem Schutz vor versehentlicher Bestätigung durch Doppelklick und der Korrektur des Tastaturfokus bei gehaltenem Enter. Die normale Aufteilung mit einem zusätzlichen lokalen Terminal lässt den SFTP-Browser geöffnet. Das gezielte Duplizieren einer SSH-Sitzung macht in schmalen Bereichen beide Terminals sichtbar und behält laufende Übertragungen bei.

**Grenzen** · Keine Prüfung an echten externen SSH-Servern, seriellen Geräten, Windows oder Intel-Macs. Die zwei [Beispielmakros](examples/Group-check.macros.json) wurden auf Import und Format geprüft. Die PowerShell-Variante wurde nicht unter Windows ausgeführt. Ein Klick außerhalb der Wiedergabeleiste beendet den Lauf. Ein Doppelklick auf den Startknopf wurde in beiden Wiedergabemodi geprüft. Der zweite Klick beendet die laufende Wiedergabe nicht.

### Prüfungen wiederholen

Die folgenden Befehle setzen Node.js 22, Rust und den zur Playwright-Version passenden Chromium-Browser voraus. Für diese Abnahme liefen Node.js 22.23.1 und Rust 1.99.0. Die Browserfälle verwenden Testdaten.

```sh
cd apps/desktop
npm ci
npm test
npm run build
npx playwright test --workers=4
cd src-tauri
cargo test --locked
cargo clippy --all-targets --locked -- -D warnings
cargo fmt --all -- --check
```
