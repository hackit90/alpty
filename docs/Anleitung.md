# Alpine Ty im Alltag

[Alpine Ty 0.8.1 installieren](../README.md#install) · [Linux-Vorschau](Linux.md) · [Erste Schritte](#erste-schritte) · [Tastenkürzel](#tastenkürzel)

## Neu in 0.8.1

- [Einzelne Passwörter und SSH-Schlüssel übertragen](#einzelne-tresoreinträge-übertragen). Die verschlüsselte Datei erhält ein eigenes Passwort. Auch aus einer [Tresorsicherung](#tresor-sichern-und-prüfen) kannst du einzelne Einträge übernehmen.
- [Sitzungen vor dem Import prüfen](#erste-schritte). Profile mit Jump Hosts, lokalen Shells oder Namenskonflikten wählst du einzeln aus.
- Wenn du Host, Port oder Benutzernamen änderst, musst du die Zugangsdaten erneut eingeben oder auswählen.
- Bricht beim [Mehrfachversand](#einen-befehl-an-mehrere-terminals-senden) eine Verbindung ab, zeigt Alpine Ty, welche Terminals den Befehl erhalten haben könnten.
- Die [SFTP-Warteschlange](#dateien-über-sftp-übertragen) zählt erfolgreiche, fehlgeschlagene und abgebrochene Übertragungen getrennt.

## Sprache wählen

Alpine Ty startet standardmäßig auf Englisch. Wähle oben im Sprachmenü **Deutsch** oder öffne **Settings → Language → Deutsch**. Offene Terminals und deine Eingaben bleiben erhalten. Alpine Ty merkt sich die Auswahl auf diesem Gerät. Shell-Ausgaben, Servermeldungen und selbst vergebene Namen bleiben im Original.

## Umstieg von Alpty

Ab Version 0.4.0 heißt die App **Alpine Ty**. Die vorhandenen Sitzungen, Einstellungen und der Tresor bleiben erhalten. Bei einer manuellen Installation auf dem Mac ersetzt du `Alpty.app` durch `Alpine Ty.app`. Behalte Alpty unter Windows, bis der signierte Installer vorliegt. Deinstalliere Alpty erst unmittelbar vor dem Umstieg. Lass dabei **Delete the application data** abgewählt.

## Tastenkürzel

Mit **⌘⇧H** auf dem Mac oder **Strg+Umschalt+H** unter Windows und Linux öffnest du die durchsuchbare Tastaturhilfe. Suche nach der Aktion oder einer Tastenkombination wie `Cmd+Shift+J`. **⌘K** öffnet die Befehlspalette. Wähle mit den Pfeiltasten eine Sitzung oder Aktion und bestätige mit der Eingabetaste.

| Aktion | Mac | Windows und Linux |
| --- | --- | --- |
| Neue SSH-Sitzung | ⌘⇧J | Strg+Umschalt+J |
| Nächster oder vorheriger Tab | ⌃Tab / ⌃⇧Tab | Strg+Tab / Strg+Umschalt+Tab |
| Tab umbenennen | ⌘⇧R | Strg+Umschalt+R |
| Aktiven Tab duplizieren | ⌘⇧U | Strg+Umschalt+U |
| In geteilter Ansicht duplizieren | ⌘⇧P | Strg+Umschalt+P |
| Beendete Sitzung neu starten | ⌘⇧Enter | Strg+Umschalt+Enter |
| Geteilte Ansicht anordnen | ⌘⇧S | Strg+Umschalt+S |
| SFTP-Browser ein- oder ausblenden | ⌘⇧E | Strg+Umschalt+E |
| Makros öffnen | ⌘⇧Y | Strg+Umschalt+Y |
| Makro im aktiven Terminal aufnehmen | ⌘⇧G | Strg+Umschalt+G |
| Snippet einfügen | ⌘⇧O | Strg+Umschalt+O |
| Mehrere Terminals für eine Eingabe auswählen | ⌘⇧M | Strg+Umschalt+M |
| Tresor sperren | ⌘⇧X | Strg+Umschalt+X |

Unter Linux wechselst du auch mit **Strg+Umschalt+←** und **Strg+Umschalt+→** zwischen den Tabs. In Eingabefeldern markieren diese Kürzel Wörter.

Im Terminal unter Windows und Linux ergänzt du bei einfachen Strg-Kürzeln die Umschalttaste. Strg+Tab wechselt weiterhin die Tabs. Dadurch bleiben Befehle wie Strg+D in der Shell verfügbar. In Remote-Desktops gehen die Eingaben an den entfernten Rechner. Über Umschalt+F10 öffnest du das Menü einer Sitzung. Pfeiltasten wechseln die Auswahl und Esc schließt das Menü.

## Erste Schritte

- Mit **⌘T** öffnest du die lokale Login-Shell im Home-Verzeichnis. **⌘D** teilt die Ansicht und startet ein weiteres Terminal. Über das Spaltensymbol kannst du auch bereits geöffnete Tabs in einem Raster anordnen. Doppelklick auf den Tab benennt ihn um.
- Mit **⌘L** springst du ins Adressfeld der **Schnellverbindung**. Unter Windows und Linux verwendest du außerhalb des Terminals **Strg+L**. Wähle SSH, gib etwa `alice@server.example.org:2222` oder `alice@[2001:db8::1]` ein und drücke die Eingabetaste. Bei einem neuen SSH-Ziel prüfst du den angezeigten Fingerabdruck gegen einen unabhängig bezogenen Wert. Geänderte Hostschlüssel blockieren die Verbindung.
- Die **Übersicht** zeigt bis zu acht Einträge. Klicke zum Sortieren auf **Name**, **Protokoll** oder **Ordner**. Mit **Alle anzeigen** öffnest du die vollständige Liste.
- Mit **⌘N** legst du Profile an. Ordner wie `Produktion/Zürich` bilden eine Hierarchie. Die Suche **⌘K** findet Namen, Zieladressen, Ordner, Tags und Befehle. Sterne fügen Profile zum Schnellzugriff hinzu.
- **Importieren** liest MobaXterm-Lesezeichen aus .mxtsessions, .moba und .ini, PuTTY-Sitzungen aus .reg sowie einfache, explizite Host-Einträge aus einer OpenSSH-Konfiguration. Wähle die gewünschten Profile in der Vorschau. Die Vorschau zeigt erkannte MobaXterm-Optionen, die Alpine Ty auslässt. Dazu zählen Gateways, Proxys, TLS-Tunnel, Startbefehle und Schlüsselpfade. Einträge mit Warnung musst du einzeln auswählen. Nicht unterstützte Protokolle sind gesperrt. Kennwörter, automatisierte Anmeldeskripte und externe Include-Dateien werden nicht übernommen.
- Der Import unterstützt auch ein [XML-Austauschformat](Migration.md#session-xml). Bei einem Namenskonflikt im selben Ordner bestätigst du jeden Import einzeln. Das bestehende Profil bleibt erhalten.
- Prüfe die ursprüngliche Route auch bei Einträgen ohne Warnung. Ein aus MobaXterm importiertes Profil spricht den Zielhost direkt an. Richte alle erforderlichen SSH Jump Hosts vor der ersten Verbindung von Hand ein. Lass Einträge abgewählt, wenn du die benötigte Route nicht nachbilden kannst. [Vergleich und Umstieg](Migration.md)
- **Sitzungen → Exportieren** speichert Hostnamen, Benutzernamen und Jump Hosts im Klartext in einer neuen JSON-Datei. Bewahre sie vertraulich auf. Passwörter, private Schlüssel, Tresorverweise und automatische Wiederverbindungen bleiben außen vor. Pro Datei sind bis zu 4.096 Profile und 16 MiB möglich. Beim Import erhalten die Profile neue IDs. Exakte Duplikate werden übersprungen. Prüfe die Anmeldung für jedes Ziel und jede Station.
- Im **Tresor** kannst du Passwörter hinterlegen, Schlüssel aus OpenSSH-, PEM- oder PPK-Dateien übernehmen und Ed25519-, ECDSA- (P-256, P-384, P-521) oder RSA-Schlüssel (3072, 4096 Bit) erzeugen. **Passwort ändern** prüft dein bisheriges Master-Passwort und verschlüsselt den Tresor neu. Die automatische Sperre arbeitet auch bei inaktiver Oberfläche. Im Profil wählst du danach die Anmeldeart „Tresor“. Einmalig eingegebene Passwörter und der Pfad einer separat gewählten privaten Schlüsseldatei werden nicht im Profil gespeichert. Die interaktive Anmeldung verarbeitet mehrere Serverabfragen. Eine kombinierte Anmeldung mit Schlüssel und anschließender zweiter Methode fehlt.
- Der Kreis im Terminal startet eine Ausgabeaufnahme. Das Stoppsymbol öffnet den Speicherdialog. Unter **Aufnahmen** kannst du lokale .cast-Dateien abspielen. Sichtbare Ausgaben können sensible Inhalte enthalten. Nicht gespeicherte Aufnahmen gehen beim Beenden verloren.
- **Netzwerk** bietet TCP-Ping für einen Zielport, DNS, Traceroute, Whois und lokale TCP-Verbindungen. **⌘,** öffnet die Einstellungen. **⌘B** blendet die Seitenleiste aus.

![SSH mit hervorgehobenen Schlüsselwörtern, Dateiübertragungen und Linux-Status. Die Ansicht zeigt Beispieldaten.](images/workspace.png)

## Linux-Status

Über das Pulssymbol im SSH- oder X11-Tab blendest du die Systemlast über 1, 5 und 15 Minuten, den Arbeitsspeicher und die Laufzeit ein. Die Anzeige ist standardmäßig aus. Solange der Tab sichtbar ist, liest Alpine Ty alle 15 Sekunden die drei Dateien `/proc/loadavg`, `/proc/meminfo` und `/proc/uptime` über SFTP. Sind sie nicht erreichbar, pausiert die Abfrage bis zum manuellen Neuversuch.

## Dateien über SFTP übertragen

Steht der Fokus auf einem Datei- oder Ordnernamen, bewegst du ihn mit **↑**, **↓**, **Pos1** und **Ende**. **Enter** öffnet einen Ordner. Bei einer Datei startet es lokal den Upload-Dialog und auf der Gegenseite den Download-Dialog. Mit der **Rücktaste** gehst du eine Ebene zurück. Der Fokus kehrt zum verlassenen Ordner zurück, falls dieser noch angezeigt wird.

**Lokalen Ordner wählen** öffnet die zweite Dateiansicht für diese Sitzung. Ziehe Dateien oder Ordner zwischen den Ansichten und bestätige das Ziel. Bei aktiver **SHA-256**-Prüfung liest Alpine Ty jede temporäre Zieldatei vor der endgültigen Umbenennung erneut. Beim Hochladen brauchst du dafür Leserechte auf dem Server und etwa doppelt so viel Datenverkehr.

![Lokale und entfernte SFTP-Ansicht mit Beispieldaten](images/sftp.png)

Mit **⌘A** oder **Strg+A** markierst du gefilterte Einträge. **Esc** hebt die Auswahl auf. **F2** benennt um, **Alt+Enter** öffnet die Rechte und **Entf** fordert eine Löschbestätigung an. **Rechte der Auswahl** ändert nur die markierten Einträge. Entziehst du dir Lese- oder Ordnerzugriffsrechte, musst du diese eventuell außerhalb der App wiederherstellen.

Klicke im SSH-Tab auf das Ordnersymbol **SFTP-Dateien** oder starte eine eigene SFTP-Sitzung. Unter **Einstellungen → Sitzungen und Sicherheit** legst du fest, ob sich der Browser bei SSH automatisch öffnet. Mit **Dateien filtern** grenzt du die Liste im aktuellen Ordner ein.

1. **Hochladen** öffnet die Dateiauswahl. Du kannst mehrere Dateien auswählen oder sie vom Desktop in den SFTP-Bereich ziehen. Prüfe beim Ablegen den Server, den Zielordner und die Dateinamen und bestätige den Upload.
2. Für einen ganzen Ordner wählst du **Ordner hochladen** oder **Ordner herunterladen**. Ziehen und Ablegen funktioniert für Dateien. Für Ordner verwendest du die Ordnerauswahl.
3. Beim Klick auf einen Dateinamen öffnet sich die Auswahl des lokalen Zielordners. Für eine gemischte Auswahl markierst du Dateien und Ordner und klickst auf **Auswahl herunterladen**. Prüfe die angezeigten Namen und den Zielort. Ein Ordner enthält auch versteckte Dateien und leere Unterordner.
4. Unter **Übertragungen** kannst du den Fortschritt verfolgen und einzelne Einträge oder die ganze Warteschlange abbrechen. Ein vorhandener Zielordner bleibt unverändert. Alpine Ty führt Ordner nicht zusammen.

Pro Ordner gelten maximal 10 000 Einträge, 64 Ebenen, 4096 UTF-8-Bytes pro relativem Pfad und 1 TiB. Links, Sonderdateien oder ungültige Namen stoppen den betroffenen Ordner. Rechte, Zeitstempel und Zugriffslisten werden nicht übernommen. Unter macOS und Windows erfordern einzelne Downloads Hardlinks. Unter [Linux](Linux.md#desktop-integration) muss das Dateisystem Erstellungszeiten und atomisches Umbenennen ohne Überschreiben unterstützen.

Ein abgebrochener Upload kann auf dem Server bereits Dateien und einen unvollständigen Ordner hinterlassen. Bei einem Download kann zum Schutz fremder Änderungen ein temporärer Ordner `.alpty-….part` zurückbleiben. Prüfe beide Seiten und wähle für einen neuen Versuch ein freies Ziel. Es gibt keine automatische Fortsetzung.

Meldet die Shell ihr Arbeitsverzeichnis über OSC 7, springst du über das Terminalsymbol einmalig dorthin. Mit dem Kettensymbol **Terminalordner folgen** kannst du den Browser bei jedem Verzeichniswechsel automatisch aktualisieren lassen. Diese Funktion ist standardmäßig ausgeschaltet. Sobald du selbst zu einem Ordner navigierst, endet die Synchronisierung. Der Browser bleibt auf dem verbundenen Server.

## Dateien auf dem Server bearbeiten

Über **Datei bearbeiten** öffnest du reguläre UTF-8-Textdateien bis 1 MiB. Symbolische Links und Binärdateien unterstützt der Editor nicht. Mit **⌘F** oder **Strg+F** suchst du im Text. Gemischte Zeilenenden werden beim Speichern in LF umgewandelt.

Mit **⌘S** oder **Strg+S** öffnest du die Rückfrage zum Ersetzen. Prüfe Server und Pfad. Hat sich die Datei inzwischen geändert, speichere deine Fassung über **Kopie speichern** unter einem neuen Namen im selben Ordner. Der Editor arbeitet anschließend an der Kopie weiter. Bei einem Verbindungsabbruch bleibt der Entwurf im offenen Editor. Sichere ihn vor dem Schließen über **Text kopieren**.

Zum Ersetzen muss der Server atomisches Umbenennen unterstützen. Alpine Ty prüft zuvor Inhalt, Eigentümer, Gruppe und Unix-Rechte. Änderungen zwischen der letzten Prüfung und dem Umbenennen können verloren gehen. Die neue Datei hat einen eigenen Inode. Andere Hardlinks zeigen weiter auf die alte Fassung. Zugriffslisten (ACLs) und erweiterte Attribute können verloren gehen. Nutze bei gemeinsam bearbeiteten Dateien oder besonderen Berechtigungen eine Kopie.

## Mehrere Terminals bedienen

**Tabs** lassen sich per Rechtsklick oder mit **Umschalt+F10** verschieben, benennen, markieren und duplizieren. Aktiviere unter **Einstellungen → Sitzungen und Sicherheit** die Wiederherstellung. Beim nächsten Start öffnet Alpine Ty bis zu 128 lokale Tabs und gespeicherte Profile offline. Jeder Tab benötigt eine neue Verbindung. Reihenfolge, Namen und Aufteilung bleiben gespeichert. Bildschirminhalte und Prozesse werden verworfen.

Unter **Sitzungen** wählst du am Ordner **In geteilter Ansicht öffnen**. Die Auswahl umfasst auch passende Einträge in Unterordnern. Bei mehr als acht Treffern markierst du selbst zwei bis acht Profile. Mit **Offline öffnen** legst du die Bereiche an. Starte anschließend jede gewünschte Sitzung mit **Verbinden**. Beim Öffnen des Ordners werden weder Anmeldungen noch lokale Prozesse gestartet.

Mit **Gesamte Ausgabe kopieren** im Tabmenü oder in der Befehlspalette kopierst du nach Rückfrage den aktiven Terminalpuffer samt Verlauf. Ein Vollbildprogramm kann einen eigenen Puffer verwenden. Prüfe den Inhalt vor der Weitergabe auf vertrauliche Angaben. Die aktuelle Textmarkierung bleibt erhalten.

- **Aktiven Tab duplizieren** öffnet eine neue Sitzung mit demselben Profil. Laufende Prozesse und Bildschirminhalte bleiben im ursprünglichen Tab. Erhält ein ausgeblendetes Terminal Daten, erscheint am Tab ein Strich für **Neue Ausgabe**. Er verschwindet, sobald du das Terminal siehst.
- **Snippets** fügen Text ins aktive Terminal ein. Bei Zeilenumbrüchen, Tabulatoren oder versteckten Steuerzeichen erscheint auch für Text aus der Zwischenablage der Dialog **Einfügen prüfen**. Kontrolliere das Ziel und die markierten Zeichen. Schon ein abschließender Zeilenumbruch kann einen Befehl ausführen. Bei gekürzter Vorschau wird trotzdem der vollständige Text gesendet.
- **In geteilter Ansicht duplizieren** öffnet ein zweites Terminal mit demselben Profil. Für SSH erscheint der Verbindungsdialog erneut. Mit **Sitzung neu starten** verbindest du einen beendeten Tab neu. Serielle Anschlüsse lassen sich nicht duplizieren.
- Aktiviere unter **Einstellungen → Hervorhebungen im Terminal** die Option **Schlüsselwörter hervorheben**. Trage bei **Fehler**, **Warnungen** und **Erfolge** Wörter oder Wortgruppen durch Kommas getrennt ein. Die Suche ignoriert Groß- und Kleinschreibung. Sie markiert Treffer im sichtbaren Bereich des normalen Terminalbildschirms.

### Einen Befehl an mehrere Terminals senden

1. Öffne mit **⌘⇧M** oder **Strg+Umschalt+M** den Mehrfachversand. **Sichtbare** wählt die verbundenen Terminals deiner aktuellen Anordnung. **Alle** schließt auch Terminals im Hintergrund ein. Du kannst die Ziele einzeln ändern.
2. Gib eine Zeile ein oder wähle ein einzeiliges Snippet ohne Parameter. **Mit Eingabetaste ausführen** ist zunächst ausgeschaltet. Prüfe vor dem Ausführen, dass an jedem Ziel eine leere Befehlszeile bereitsteht.
3. Mit **Ziele für nächsten Befehl behalten** bleibt der Dialog nach erfolgreichem Versand offen. Befehl und Enter-Option werden geleert. Wähle **Eingabe prüfen**, kontrolliere Text, Ziele und gegebenenfalls Sprungserver. Bestätige erst dann.
4. Der Versand läuft der Reihe nach. Mit **Esc** stoppst du noch ausstehende Eingaben. Bei einem Verbindungswechsel hält der Versand automatisch an. Prüfe besonders das als **Unbestätigt** markierte Ziel. Es kann bereits Zeichen erhalten haben. Nur noch nicht angesprochene Ziele bleiben für eine erneute Prüfung ausgewählt.

### Dasselbe Makro auf mehreren Terminals ausführen

Du kannst es mit den [Beispielmakros für POSIX-Shells und PowerShell](examples/Group-check.macros.json) ausprobieren. Importiere die Datei und wähle das Beispiel, das zur Shell auf **allen** Zielen passt. Beide Beispiele zeigen Rechnername und Arbeitsordner an.

1. Öffne **Makros** und klicke beim gewünschten Eintrag auf **Auf mehreren Terminals starten**. Wähle zwei bis acht laufende Terminals und fülle gemeinsame Parameter einmal aus. Über **Makro duplizieren** bearbeitest du bei Bedarf eine eigene Kopie.
2. Prüfe alle Schritte. Mit **Schrittweise starten** entscheidest du bei jedem Schritt über das Senden. Für automatischen Ablauf mit den gespeicherten Pausen deaktiviere **Jeden Schritt bestätigen**.
3. Gleiche die Nummern in den Terminalköpfen mit der Liste unter den Terminals ab. Der nächste Schritt wartet auf alle Übertragungen und auf alle eingestellten Ausgabetreffer. Ein Treffer in einem Terminal zählt nur dort.
4. Bei Verbindungswechsel, Fehler, Stopp oder 30 Sekunden ohne angeforderten Treffer hält die ganze Gruppe an. Der Bericht zeigt den letzten Schritt je Ziel. **Versand unklar** kann auch eine teilweise Übertragung bedeuten. Es gibt keinen automatischen Neuversand. Klicke im Ergebnis auf ein verbundenes Ziel, um seine Ausgabe zu prüfen.

**Gesendet** bestätigt die Übertragung. Den Erfolg eines Befehls prüfst du in der jeweiligen Shell. Schon ein Befehlsecho kann die Ausgabebedingung erfüllen. Auch bei einem Abbruch können bereits gesendete Befehle weiterlaufen.

## Makros aufnehmen und importieren

Mit **Makroschritte einfügen** kopierst du ein anderes gespeichertes Makro in deinen Entwurf. Die Schritte behalten ihre Pausen, Parameter, Enter-Einstellungen und Ausgabebedingungen. Sie lassen sich einzeln bearbeiten. Spätere Änderungen der Vorlage wirken sich auf die Kopie nicht aus.

Mit `%projekt%` fragst du vor dem Einfügen eines Snippets oder Abspielen eines Makros einen Wert ab. Prüfe den vollständigen Befehl. Verwende keine Geheimnisse. Mit **Snippet einfügen** übernimmst du einen einzeiligen Baustein ohne Enter in den Makroeditor.

Über das Uhrsymbol wählst du **Auf Ausgabe warten**. Der Schritt wartet bis zu 30 Sekunden auf einen genauen Texttreffer in neuer Ausgabe. Auch ein Befehlsecho kann den Treffer auslösen. Bleibt der Treffer aus, stoppt die Wiedergabe.

[Zwei Beispielmakros herunterladen](https://github.com/hackit90/alpty/releases/download/v0.8.1/Alpine-Ty-0.8.1-macros.json)

1. Öffne das gewünschte Terminal. Wähle **Makros**, kontrolliere die Auswahl unter **Terminal** und klicke auf **Makro aufnehmen**. Mit **⌘⇧G** bzw. **Strg+Umschalt+G** startest du direkt im aktiven Terminal.
2. Gib im Feld **Makrobefehl** eine Zeile ein. **Senden und aufnehmen** sendet sie sofort mit Enter an das Terminal. Nur Eingaben über dieses Feld werden aufgenommen. Verwende **Pause** für Eingaben direkt im Terminal. Gib im Makrofeld keine Zugangsdaten ein.
3. Mit **Aufnahme beenden** öffnest du den Entwurf. Prüfe Text, Reihenfolge, Enter und Pausen in Millisekunden. Vergib einen Namen und wähle **Makro speichern**. Über **Neues Makro** kannst du Schritte auch ohne Ausführung anlegen.
4. Über **Makros importieren** oder durch Ablegen einer Datei im Bereich **Makros** lädst du eine Alpine-Ty-JSON-Datei oder eine MobaXterm-Datei mit der Endung `.mxtmacros` oder `.ini`. Aus `[Macros]` wird eine Teilmenge mit druckbaren Zeichen, Enter und Wartezeiten unterstützt. Klappe die Einträge auf und prüfe alle Schritte. **Auswahl importieren** speichert die Auswahl ohne Ausführung. [Formate und Beispiele](Macros.md)
5. Prüfe vor **Starten** das Zielterminal. Mit **Jeden Schritt bestätigen** sendest du die Schritte einzeln ohne Wartezeiten. **Zeitgesteuert starten** beachtet die Pausen, wartet aber nicht auf eine Eingabeaufforderung. Mit **Esc** stoppst du weitere Schritte. Ein Wechsel des Tabs oder Fensters und ein Verbindungsabbruch stoppen die Wiedergabe ebenfalls. Bereits gesendete Befehle können weiterlaufen.

Unter **Aufnahmen** spielst du eine aufgezeichnete Terminalausgabe ab. Ein Makro dagegen sendet echte Eingaben. Die Makrobibliothek und exportierte JSON-Dateien liegen außerhalb des verschlüsselten Tresors.

## SSH Jump Hosts und Tunnel

Aktiviere in SSH-, SFTP- oder X11-Profilen **SSH Jump Host verwenden**. Trage als erste Station den Server ein, den du von diesem Computer aus erreichst. Über **Jump Host hinzufügen** richtest du weitere Stationen ein, insgesamt höchstens fünf. Die Pfeile ändern die Reihenfolge. Wähle für jede Station Adresse, Port, Benutzernamen und die Anmeldung per Passwort, SSH-Agent oder Tresor. Prüfe den Fingerabdruck jeder Station und des Zielservers getrennt.

Ältere Profile mit einem Jump Host bleiben verwendbar. Die JSON-Sicherung von Alpine Ty behält die Route. Prüfe nach dem Import die Anmeldung an jeder Station erneut. Die Sicherung enthält keine Passwörter oder Tresorverweise.

Wähle unter **SSH-Tunnel → Neuer Tunnel** eine offene SSH-, SFTP- oder X11-Verbindung und die gewünschte Weiterleitung.

- **Lokal** öffnet einen Port auf deinem Gerät an `127.0.0.1` oder `::1`. Der Zielhost `localhost` bezeichnet hier den SSH-Server.
- **Entfernt** leitet einen Loopback-Port des Servers an einen Loopback-Port deines Geräts weiter. Mit Port `0` lässt du den Server den Port wählen. Auch andere Benutzer auf dem Server können ihn erreichen.
- **Dynamisch** startet einen lokalen SOCKS5-Proxy für TCP. Verwende im Client den Benutzernamen `alpty` und das für den Tunnel gewählte Passwort mit 12 bis 255 UTF-8-Bytes.

Wähle bei einer Verbindung mit gespeichertem Profil **Tunnel speichern**. Für lokale und entfernte Weiterleitungen kannst du die Wiederherstellung nach automatischer SSH-Wiederverbindung im selben Tab aktivieren. Das setzt dieselbe geprüfte Route voraus. In neuen Tabs öffnest du gespeicherte Tunnel von Hand. SOCKS5 verlangt bei jedem Start ein Passwort. Die Zähler zeigen die Nutzdaten seit dem Öffnen an.

## Grafische Anwendungen und Desktops

**X11** startet in jedem Tab einen eigenen, isolierten X-Server in WebAssembly. Der SSH-Server muss X11-Weiterleitung erlauben und `xauth` bereitstellen. Du brauchst kein XQuartz. Alpine Ty öffnet keinen lokalen X11-Port. Starte im SSH-Terminal etwa `xclock &`, sofern es installiert ist. Nutze nur vertrauenswürdige Anwendungen, da alle Fenster im Tab dieselbe Anzeige verwenden.

**RDP** und **VNC** öffnen sich in einem Tab. Über **Im externen Client öffnen** kannst du eine installierte Anwendung verwenden.

### RDP

RDP benötigt TLS und Authentifizierung auf Netzwerkebene (NLA) mit NTLM. Gib deinen Benutzernamen oder `DOMAIN\user` und dein Passwort ein. Bei einem nicht vertrauenswürdigen Zertifikat vergleichst du den SHA-256-Fingerabdruck mit der Angabe der Administration. Wähle **Einmal vertrauen** nur bei Übereinstimmung. Unter **Remote-Tastaturlayout** wählst du pro Verbindung die Servervorgabe, Deutsch oder Französisch für die Schweiz, Deutsch für Deutschland oder Englisch für die USA oder Großbritannien.

- **Tastenkürzel senden** übermittelt Kombinationen wie Strg+Alt+Entf an den Remote-Desktop.
- Über **Remote-Auflösung** kannst du mit **Aktuelle Fenstergröße** oder einer festen Auflösung und **Desktop-Skalierung** die Größe auf dem Server anfordern. Wähle **Auflösung übernehmen**. Das erfordert den Display-Control-Kanal. **An Fenster anpassen** skaliert nur die lokale Ansicht.
- **RDP-Zwischenablage** setzt die Freigabe durch den Server voraus. Kopiere den Text auf dem Remote-Desktop, wähle **Text abrufen**, prüfe die Vorschau und klicke auf **Text kopieren**. Für die Gegenrichtung gibst du Unicode-Text bis 64 KiB ein und wählst **Text freigeben**. Der Server kann den Text innerhalb von 60 Sekunden einmal abrufen. Der Abruf kann unmittelbar nach der Freigabe erfolgen. Mit **Widerrufen** ziehst du eine noch ungenutzte Freigabe zurück. Eine automatische Synchronisierung findet nicht statt.

Im Modus **Nur ansehen** sind diese Werkzeuge deaktiviert. Der Server kann Funktionen einschränken. Der integrierte Client unterstützt weder RD Gateway noch reine Kerberos-Anmeldung, Audio, Laufwerksumleitung oder den Austausch von Bildern und Dateien über die Zwischenablage.

### VNC

VNC überträgt den Desktop im klassischen Verfahren unverschlüsselt. Läuft VNC auf dem SSH-Server an Port `5900`, richte etwa eine lokale Weiterleitung von `127.0.0.1:15900` an `localhost:5900` ein. Wähle sie im VNC-Dialog unter **Aktiven SSH-Tunnel verwenden**. Bestätige jede direkte Verbindung, auch über Loopback. Profile speichern nur die Adresse. Wähle den aktiven Tunnel beim nächsten Verbinden erneut aus. Verbinde dich nach einem Abbruch manuell neu.

Über **VNC-Zwischenablage** sendest und kopierst du Text von Hand. Deine lokale Zwischenablage wird nie automatisch synchronisiert. Pro Nachricht sind 16 KiB möglich, beim Senden nur Latin-1. Im Ansichtsmodus ist der Austausch deaktiviert. Bei direkter Verbindung kann auch der Text unverschlüsselt übertragen werden.

## Automatisch neu verbinden

**Aufbau abbrechen** beendet einen laufenden SSH-Verbindungsversuch. Während der Wartezeit startet **Jetzt neu verbinden** den nächsten Versuch sofort. Das **Verbindungsprotokoll** im Kopf eines SSH-, SFTP- oder X11-Bereichs zeigt die letzten 100 Ereignisse mit UTC-Uhrzeit. Für die Fehlersuche kannst du diese Liste gesondert kopieren. Sie enthält keine Terminalausgaben, Passwörter oder Adressen. Beim Schließen des Tabs wird die Liste verworfen.

Aktiviere **Automatisch neu verbinden** im Verbindungsdialog. Nach einem Verbindungsabbruch wartet Alpine Ty vor den drei Versuchen standardmäßig 2, 4 und 8 Sekunden. Unter **SSH-Zeitintervalle** stellst du die erste Wartezeit (1–60 Sekunden) und Keepalive (0–300 Sekunden, 0 deaktiviert) ein. Die Wartezeit verdoppelt sich bei jedem Versuch. Bei Anmeldefehlern oder geänderter Serveridentität stoppt Alpine Ty.

- Für SSH, SFTP und X11 brauchst du am Ziel und an jedem Jump Host einen SSH-Agenten oder einen entsperrten Tresor ohne zusätzliche Passphrase. Die neue Sitzung wiederholt keine Befehle.
- Bei integriertem RDP bleibt mit dieser Option ein manuell eingegebenes Passwort bis zum Sitzungsende im Arbeitsspeicher. Bei der Anmeldung über **Tresor** muss der Tresor bei jedem Versuch entsperrt sein. Die automatische Verbindung setzt exakt dasselbe Serverzertifikat voraus.

## Farbschema wechseln

Über das Palettensymbol in der oberen Leiste änderst du die Farben auch bei geöffnetem Terminal oder während der Wiedergabe einer Aufnahme. Die Sitzung bleibt verbunden und die Wiedergabe behält ihre Position. Alpine Ty speichert deine Auswahl für den nächsten Start.

Unter **Einstellungen → Farbschema** siehst du eine Vorschau aller elf Varianten. Beim ersten Start ist **System** aktiv. Zur Auswahl stehen **Neon**, **Graphit**, **Polar**, **Violett**, **Amber**, **Fjord**, **Rose**, **Kontrast**, **Eis**, **Hell** und **Papier**. Mit **System** wechselt Alpine Ty automatisch zwischen **Hell** im hellen und **Graphit** im dunklen Modus deines Betriebssystems.

Unter **Einstellungen → Terminal → Farben anpassen** kannst du eine eigene Palette erstellen oder Windows-Terminal-JSON und RGB-Dateien im Format `.itermcolors` importieren. Maximalgröße ist 256 KiB. Die Palette gilt für das Terminal und die Wiedergabe von Aufnahmen. Den Zeilenabstand stellst du separat ein.

## Logo in der Kopfleiste

**Ascent** ist das App-Symbol und das Standardlogo in der Kopfleiste. Unter **Einstellungen → Logo in der Kopfleiste** kannst du auch **Original** oder ein anderes Motiv wählen. Das App-Symbol bleibt dabei unverändert. [Die fünf Bergmotive als SVG](../apps/desktop/ui/public/marks).

![Die fünf Motive Ascent, Glacier, Signal, Dusk und Traverse](images/marks.png)

## Einzelne Tresoreinträge übertragen

Mit **Import / Export** übernimmst du ausgewählte Passwörter und SSH-Schlüssel in einen bestehenden Tresor. Für den Umzug des gesamten Tresors auf ein neues Gerät nutze die [Tresorsicherung](#tresor-sichern-und-prüfen).

1. Entsperre den **Tresor** und öffne **Import / Export → Einträge exportieren**. Wähle die Einträge aus. Ein Filter blendet Zeilen aus, behält aber deine Auswahl bei. Kontrolliere die Liste unter **Auswahl prüfen**.
2. Gib dein Master-Passwort erneut ein. Wähle ein anderes Dateipasswort mit mindestens zwölf Zeichen und bestätige es. Speichere die verschlüsselte Datei als neue `.alptytransfer` außerhalb des App-Datenordners. Gib das Passwort getrennt von der Datei weiter.
3. Entsperre am Ziel den **Tresor**. Öffne **Import / Export → Einträge importieren**. Gib das Dateipasswort ein und klicke auf **Datei wählen und prüfen**. Für eine `.alptyvault`-Sicherung im Format v2 gilt das Master-Passwort vom Tag der Sicherung.
4. Markiere die gewünschten Einträge und wähle **Auswahl importieren**. Prüfe danach die Zuordnung in den Sitzungen. Neue Einträge erhalten neue IDs. Bestehende Verknüpfungen bleiben unverändert.

Die Vorschau sperrt Einträge mit gleicher ID oder derselben Kombination aus Typ, Name und Benutzername, auch wenn sich das Passwort unterscheidet. Pro Datei sind bis zu 1.000 Einträge und 32 MiB möglich. Wenn du den Tresor sperrst, verfällt die Auswahl.

Für neue oder geänderte Master-Passwörter gelten mindestens zwölf Zeichen. Ein einzelnes wiederholtes Zeichen reicht nicht. Vorhandene Passwörter funktionieren weiter. Um einen verknüpften Eintrag zu löschen, ändere zuerst die Anmeldung in den betroffenen Sitzungen und Jump Hosts.

## Tresor sichern und prüfen

1. Entsperre den Tresor und wähle **Sicherungen → Tresor sichern**. Speichere die verschlüsselte Datei mit der Endung `.alptyvault` unter einem neuen Namen außerhalb des App-Datenordners. Das Dateisystem muss Hardlinks unterstützen.
2. Gib unter **Sicherung prüfen** das Master-Passwort ein, das beim Sichern galt. Klicke auf **Auswählen und prüfen** und wähle die Datei. Alpine Ty meldet die Anzahl der Einträge. Du kannst eine Sicherung auch bei gesperrtem Tresor prüfen.
3. Wähle auf einem neuen Gerät **Tresor → Sicherung wiederherstellen**, bevor du einen Tresor anlegst. Gib das Passwort der Sicherung ein und wähle die Datei. Entsperre den wiederhergestellten Tresor mit diesem Passwort.

Ein vorhandener Tresor bleibt erhalten. Wenn eine zweite Instanz den Tresor geändert hat, sperre ihn und öffne ihn erneut. Frühere Sicherungen behalten ihr ursprüngliches Passwort. Das verschlüsselte Dateiformat v2 unterstützt hier bis zu 32 MiB. Ein älterer Tresor wechselt beim nächsten Speichern zu v2.

## Lokale Git-Repositorys

Wähle **Git → Repository wählen** und öffne den Projektordner mit `.git`. Du siehst den Branch, geänderte Pfade im Index und im Arbeitsverzeichnis sowie die letzten Commits. Ein Klick auf die gekürzte Commit-ID kopiert die vollständige ID. **Aktualisieren** liest den lokalen Stand erneut. Der Vergleich mit dem Upstream bezieht sich auf den letzten Abruf.

Die Ansicht zeigt bis zu 250 Pfade und 20 Commits. Neue Verzeichnisse erscheinen als ein Eintrag. Ignorierte Pfade und Inhalte von Submodulen bleiben außen vor. Alpine Ty schreibt keine Änderungen ins Repository. Die Ordnerauswahl gilt bis zum Schließen des Repositorys oder der App.

## Daten und Datenschutz

Alpine Ty speichert den Tresor, Sitzungen, Snippets, Makros und bekannte SSH-Hosts im Datenordner mit der Kennung `io.github.hackit90.alpty`. Auf macOS liegt er unter `~/Library/Application Support/io.github.hackit90.alpty/`, auf Windows unter `%APPDATA%\io.github.hackit90.alpty\`. Unter Linux ist der Standardordner `~/.local/share/io.github.hackit90.alpty/`. Favoriten, Einstellungen und der abschaltbare Verlauf befinden sich im lokalen WebView-Speicher.

Der Tresor verwendet Argon2id und AES-256-GCM. Ohne das Master-Passwort gibt es keine Wiederherstellung. Die anderen Dateien sind nicht verschlüsselt. Lege keine Passwörter in Snippets oder Makros ab. Die automatische Sperre ist konfigurierbar.

Die öffentliche Ausgabe von Alpine Ty verwendet einen eigenen Datenordner. Wer die frühere Entwicklungsversion OpenRemote Workstation verwendet hat, kann dort über **Sitzungen → Exportieren** eine JSON-Sicherung erstellen und sie in Alpine Ty importieren. Tresorverweise werden bewusst ausgelassen. Der bisherige Datenordner bleibt erhalten.

## Weitere Protokolle

- Unter **Seriell** kannst du die Geräteliste aktualisieren. Wähle CR, LF oder CR+LF als Zeilenende für Enter. **Break senden** fragt vor dem 250-ms-Signal nach.
- Für Mosh müssen auf beiden Seiten die nötigen Programme installiert sein.
- Telnet überträgt Zugangsdaten im Klartext. Für vertrauliche Verbindungen steht SSH zur Verfügung.
