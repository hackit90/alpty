# Alpine Ty 0.6.0 im Alltag

## Sprache wählen

Alpine Ty startet standardmäßig auf Englisch. Wähle oben im Sprachmenü **Deutsch** oder öffne **Settings → Language → Deutsch**. Offene Terminals und deine Eingaben bleiben erhalten. Alpine Ty merkt sich die Auswahl auf diesem Gerät. Shell-Ausgaben, Servermeldungen und selbst vergebene Namen bleiben im Original.

## Umstieg von Alpty

Ab Version 0.4.0 heißt die App **Alpine Ty**. Die vorhandenen Sitzungen, Einstellungen und der Tresor bleiben erhalten. Bei einer manuellen Installation auf dem Mac ersetzt du `Alpty.app` durch `Alpine Ty.app`. Unter Windows deinstallierst du Alpty zunächst einmalig. Lass dabei **Delete the application data** abgewählt.

## Tastenkürzel

Mit **⌘⇧H** auf dem Mac oder **Strg+Umschalt+H** auf Windows öffnest du die durchsuchbare Tastaturhilfe. Suche nach der Aktion oder einer Tastenkombination wie `Cmd+Shift+J`. **⌘K** öffnet die Befehlspalette. Wähle mit den Pfeiltasten eine Sitzung oder Aktion und bestätige mit der Eingabetaste.

| Aktion | Mac | Windows |
| --- | --- | --- |
| Neue SSH-Sitzung | ⌘⇧J | Strg+Umschalt+J |
| Nächster oder vorheriger Tab | ⌃Tab / ⌃⇧Tab | Strg+Tab / Strg+Umschalt+Tab |
| Tab umbenennen | ⌘⇧R | Strg+Umschalt+R |
| Aktiven Tab duplizieren | ⌘⇧U | Strg+Umschalt+U |
| Geteilte Ansicht anordnen | ⌘⇧S | Strg+Umschalt+S |
| SFTP-Browser ein- oder ausblenden | ⌘⇧E | Strg+Umschalt+E |
| Makros öffnen | ⌘⇧Y | Strg+Umschalt+Y |
| Makro im aktiven Terminal aufnehmen | ⌘⇧G | Strg+Umschalt+G |
| Snippet einfügen | ⌘⇧O | Strg+Umschalt+O |
| Mehrere Terminals für eine Eingabe auswählen | ⌘⇧M | Strg+Umschalt+M |
| Tresor sperren | ⌘⇧X | Strg+Umschalt+X |

Im Windows-Terminal ergänzt du bei einfachen Strg-Kürzeln die Umschalttaste. Strg+Tab wechselt weiterhin die Tabs. Dadurch bleiben Befehle wie Strg+D in der Shell verfügbar. In Remote-Desktops gehen die Eingaben an den entfernten Rechner. Über Umschalt+F10 öffnest du das Menü einer Sitzung. Pfeiltasten wechseln die Auswahl und Esc schließt das Menü.

## Erste Schritte

- Mit **⌘T** öffnest du die lokale Login-Shell im Home-Verzeichnis. **⌘D** teilt die Ansicht und startet ein weiteres Terminal. Über das Spaltensymbol kannst du auch bereits geöffnete Tabs in einem Raster anordnen. Doppelklick auf den Tab benennt ihn um.
- Mit **⌘L** springst du ins Adressfeld der **Schnellverbindung**. Unter Windows verwendest du außerhalb des Terminals **Strg+L**. Wähle SSH, gib etwa `alice@server.example.org:2222` oder `alice@[2001:db8::1]` ein und drücke die Eingabetaste. Bei einem neuen SSH-Ziel prüfst du den angezeigten Fingerabdruck gegen einen unabhängig bezogenen Wert. Geänderte Hostschlüssel blockieren die Verbindung.
- Die **Übersicht** zeigt bis zu acht Einträge. Klicke zum Sortieren auf **Name**, **Protokoll** oder **Ordner**. Mit **Alle anzeigen** öffnest du die vollständige Liste.
- Mit **⌘N** legst du Profile an. Ordner wie `Produktion/Zürich` bilden eine Hierarchie. Die Suche **⌘K** findet Namen, Zieladressen, Ordner, Tags und Befehle. Sterne fügen Profile zum Schnellzugriff hinzu.
- **Importieren** liest MobaXterm-Lesezeichen aus .mxtsessions, .moba und .ini, PuTTY-Sitzungen aus .reg sowie einfache, explizite Host-Einträge aus einer OpenSSH-Konfiguration. Wähle die gewünschten Profile in der Vorschau. Die Vorschau zeigt erkannte MobaXterm-Optionen, die Alpine Ty auslässt. Dazu zählen Gateways, Proxys, TLS-Tunnel, Startbefehle und Schlüsselpfade. Einträge mit Warnung musst du einzeln auswählen. Nicht unterstützte Protokolle sind gesperrt. Kennwörter, automatisierte Anmeldeskripte und externe Include-Dateien werden nicht übernommen.
- Prüfe die ursprüngliche Route auch bei Einträgen ohne Warnung. Ein aus MobaXterm importiertes Profil spricht den Zielhost direkt an. Richte alle erforderlichen SSH Jump Hosts vor der ersten Verbindung von Hand ein. Lass Einträge abgewählt, wenn du die benötigte Route nicht nachbilden kannst. [Vergleich und Umstieg](Migration.md)
- Unter **Sitzungen → Exportieren** erstellst du eine JSON-Sicherung ohne Tresorverweise und ohne automatische Wiederverbindung. Der Import fügt neue Profile mit eigenen IDs hinzu. Exakte Duplikate werden übersprungen.
- Im **Tresor** kannst du Passwörter hinterlegen, Schlüssel aus OpenSSH-, PEM- oder PPK-Dateien übernehmen und Ed25519-Schlüssel erzeugen. Im Profil wählst du danach die Anmeldeart „Tresor“. Einmalig eingegebene Passwörter und der Pfad einer separat gewählten privaten Schlüsseldatei werden nicht im Profil gespeichert. Die interaktive Anmeldung verarbeitet mehrere Serverabfragen. Eine kombinierte Anmeldung mit Schlüssel und anschließender zweiter Methode fehlt.
- Der Kreis im Terminal startet eine Ausgabeaufnahme. Das Stoppsymbol öffnet den Speicherdialog. Unter **Aufnahmen** kannst du lokale .cast-Dateien abspielen. Sichtbare Ausgaben können sensible Inhalte enthalten. Nicht gespeicherte Aufnahmen gehen beim Beenden verloren.
- **Netzwerk** bietet TCP-Ping für einen Zielport, DNS, Traceroute, Whois und lokale TCP-Verbindungen. **⌘,** öffnet die Einstellungen. **⌘B** blendet die Seitenleiste aus.

![SSH mit hervorgehobenen Schlüsselwörtern, Dateiübertragungen und Linux-Status. Die Ansicht zeigt Beispieldaten.](images/workspace.png)

## Linux-Status

Über das Pulssymbol im SSH- oder X11-Tab blendest du die Systemlast über 1, 5 und 15 Minuten, den Arbeitsspeicher und die Laufzeit ein. Die Anzeige ist standardmäßig aus. Solange der Tab sichtbar ist, liest Alpine Ty alle 15 Sekunden die drei Dateien `/proc/loadavg`, `/proc/meminfo` und `/proc/uptime` über SFTP. Sind sie nicht erreichbar, pausiert die Abfrage bis zum manuellen Neuversuch.

## Dateien über SFTP übertragen

Klicke im SSH-Tab auf das Ordnersymbol **SFTP-Dateien** oder starte eine eigene SFTP-Sitzung. Unter **Einstellungen → Sitzungen und Sicherheit** legst du fest, ob sich der Browser bei SSH automatisch öffnet. Mit **Dateien filtern** grenzt du die Liste im aktuellen Ordner ein.

1. **Hochladen** öffnet die Dateiauswahl. Du kannst mehrere Dateien auswählen oder sie vom Desktop in den SFTP-Bereich ziehen. Prüfe beim Ablegen den Server, den Zielordner und die Dateinamen und bestätige den Upload.
2. Für einen ganzen Ordner wählst du **Ordner hochladen** oder **Ordner herunterladen**. Ziehen und Ablegen funktioniert für Dateien. Für Ordner verwendest du die Ordnerauswahl.
3. Beim Klick auf einen Dateinamen öffnet sich die Auswahl des lokalen Zielordners. Für eine gemischte Auswahl markierst du Dateien und Ordner und klickst auf **Auswahl herunterladen**. Prüfe die angezeigten Namen und den Zielort. Ein Ordner enthält auch versteckte Dateien und leere Unterordner.
4. Unter **Übertragungen** kannst du den Fortschritt verfolgen und einzelne Einträge oder die ganze Warteschlange abbrechen. Ein vorhandener Zielordner bleibt unverändert. Alpine Ty führt Ordner nicht zusammen.

Pro Ordner gelten maximal 10 000 Einträge, 64 Ebenen, 4096 UTF-8-Bytes pro relativem Pfad und 1 TiB. Links, Sonderdateien oder ungültige Namen stoppen den betroffenen Ordner. Rechte, Zeitstempel und Zugriffslisten werden nicht übernommen. Für einzelne Dateidownloads muss das lokale Dateisystem Hardlinks unterstützen.

Ein abgebrochener Upload kann auf dem Server bereits Dateien und einen unvollständigen Ordner hinterlassen. Bei einem Download kann zum Schutz fremder Änderungen ein temporärer Ordner `.alpty-….part` zurückbleiben. Prüfe beide Seiten und wähle für einen neuen Versuch ein freies Ziel. Es gibt keine automatische Fortsetzung.

Meldet die Shell ihr Arbeitsverzeichnis über OSC 7, springst du über das Terminalsymbol einmalig dorthin. Mit dem Kettensymbol **Terminalordner folgen** kannst du den Browser bei jedem Verzeichniswechsel automatisch aktualisieren lassen. Diese Funktion ist standardmäßig ausgeschaltet. Sobald du selbst zu einem Ordner navigierst, endet die Synchronisierung. Der Browser bleibt auf dem verbundenen Server.

## Dateien auf dem Server bearbeiten

Über **Datei bearbeiten** öffnest du reguläre UTF-8-Textdateien bis 1 MiB. Symbolische Links und Binärdateien unterstützt der Editor nicht. Mit **⌘F** oder **Strg+F** suchst du im Text. Gemischte Zeilenenden werden beim Speichern in LF umgewandelt.

Mit **⌘S** oder **Strg+S** öffnest du die Rückfrage zum Ersetzen. Prüfe Server und Pfad. Hat sich die Datei inzwischen geändert, speichere deine Fassung über **Kopie speichern** unter einem neuen Namen im selben Ordner. Der Editor arbeitet anschließend an der Kopie weiter. Bei einem Verbindungsabbruch bleibt der Entwurf im offenen Editor. Sichere ihn vor dem Schließen über **Text kopieren**.

Zum Ersetzen muss der Server atomisches Umbenennen unterstützen. Alpine Ty prüft zuvor Inhalt, Eigentümer, Gruppe und Unix-Rechte. Änderungen zwischen der letzten Prüfung und dem Umbenennen können verloren gehen. Die neue Datei hat einen eigenen Inode. Andere Hardlinks zeigen weiter auf die alte Fassung. Zugriffslisten (ACLs) und erweiterte Attribute können verloren gehen. Nutze bei gemeinsam bearbeiteten Dateien oder besonderen Berechtigungen eine Kopie.

## Mehrere Terminals bedienen

- **Aktiven Tab duplizieren** öffnet eine neue Sitzung mit demselben Profil. Laufende Prozesse und Bildschirminhalte bleiben im ursprünglichen Tab. Erhält ein ausgeblendetes Terminal Daten, erscheint am Tab ein Strich für **Neue Ausgabe**. Er verschwindet, sobald du das Terminal siehst.
- **Snippets** fügen Text ins aktive Terminal ein. Bei Zeilenumbrüchen, Tabulatoren oder versteckten Steuerzeichen erscheint auch für Text aus der Zwischenablage der Dialog **Einfügen prüfen**. Kontrolliere das Ziel und die markierten Zeichen. Schon ein abschließender Zeilenumbruch kann einen Befehl ausführen. Bei gekürzter Vorschau wird trotzdem der vollständige Text gesendet.
- Über das Funksymbol **An mehrere Terminals senden** wählst du die Ziele für eine Eingabe. Gib den Text ein und aktiviere bei Bedarf **Mit Eingabetaste ausführen**. Wähle **Eingabe prüfen**, kontrolliere die Zieladressen und bestätige die Sendung. Bei einem Fehler können einzelne Terminals den Text bereits erhalten haben. Prüfe das vor einem erneuten Versuch.
- Aktiviere unter **Einstellungen → Hervorhebungen im Terminal** die Option **Schlüsselwörter hervorheben**. Trage bei **Fehler**, **Warnungen** und **Erfolge** Wörter oder Wortgruppen durch Kommas getrennt ein. Die Suche ignoriert Groß- und Kleinschreibung. Sie markiert Treffer im sichtbaren Bereich des normalen Terminalbildschirms.

## Makros aufnehmen und importieren

[Zwei Beispielmakros herunterladen](https://github.com/hackit90/alpty/releases/download/v0.6.0/Alpine-Ty-0.6.0-macros.json)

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

Alle Tunnel enden mit der Verbindung. Richte sie nach einem Verbindungsabbruch erneut ein.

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

Aktiviere **Automatisch neu verbinden** im Verbindungsdialog. Nach einem Verbindungsabbruch wartet Alpine Ty vor den drei Versuchen jeweils 2, 4 und 8 Sekunden. Bei Anmeldefehlern oder geänderter Serveridentität stoppt Alpine Ty.

- Für SSH, SFTP und X11 brauchst du am Ziel und an jedem Jump Host einen SSH-Agenten oder einen entsperrten Tresor ohne zusätzliche Passphrase. Die neue Sitzung wiederholt keine Befehle.
- Bei integriertem RDP bleibt mit dieser Option das Passwort bis zum Sitzungsende im Arbeitsspeicher von Alpine Ty. Die automatische Verbindung setzt exakt dasselbe Serverzertifikat voraus.

## Farbschema wechseln

Über das Palettensymbol in der oberen Leiste änderst du die Farben auch bei geöffnetem Terminal oder während der Wiedergabe einer Aufnahme. Die Sitzung bleibt verbunden und die Wiedergabe behält ihre Position. Alpine Ty speichert deine Auswahl für den nächsten Start.

Unter **Einstellungen → Farbschema** siehst du eine Vorschau aller sieben Varianten. Beim ersten Start ist **Neon** aktiv. Zur Auswahl stehen außerdem **Graphit**, **Polar**, **Violett**, **Amber**, **Hell** und **Papier**. Mit **System** wechselt Alpine Ty automatisch zwischen **Hell** im hellen und **Graphit** im dunklen Modus deines Betriebssystems.

## Logo in der Kopfleiste

**Ascent** ist das App-Symbol und das Standardlogo in der Kopfleiste. Unter **Einstellungen → Logo in der Kopfleiste** kannst du auch **Original** oder ein anderes Motiv wählen. Das App-Symbol bleibt dabei unverändert. [Die fünf Logos für 0.6.0 als ZIP herunterladen](https://github.com/hackit90/alpty/releases/download/v0.6.0/Alpine-Ty-0.6.0-logos.zip).

![Die fünf Motive Ascent, Glacier, Signal, Dusk und Traverse](images/marks.png)

## Daten und Datenschutz

Alpine Ty speichert den Tresor, Sitzungen, Snippets, Makros und bekannte SSH-Hosts im Datenordner mit der Kennung `io.github.hackit90.alpty`. Auf macOS liegt er unter `~/Library/Application Support/io.github.hackit90.alpty/`, auf Windows unter `%APPDATA%\io.github.hackit90.alpty\`. Favoriten, Einstellungen und der abschaltbare Verlauf befinden sich im lokalen WebView-Speicher.

Der Tresor verwendet Argon2id und AES-256-GCM. Ohne das Master-Passwort gibt es keine Wiederherstellung. Die anderen Dateien sind nicht verschlüsselt. Lege keine Passwörter in Snippets oder Makros ab. Die automatische Sperre ist konfigurierbar.

Die öffentliche Ausgabe von Alpine Ty verwendet einen eigenen Datenordner. Wer die frühere Entwicklungsversion OpenRemote Workstation verwendet hat, kann dort über **Sitzungen → Exportieren** eine JSON-Sicherung erstellen und sie in Alpine Ty importieren. Tresorverweise werden bewusst ausgelassen. Der bisherige Datenordner bleibt erhalten.

## Weitere Protokolle

- Für Mosh müssen auf beiden Seiten die nötigen Programme installiert sein.
- Telnet überträgt Zugangsdaten im Klartext. Für vertrauliche Verbindungen steht SSH zur Verfügung.
