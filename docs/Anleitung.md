# Alpty im Alltag

## Sprache wählen

Alpty startet standardmäßig auf Englisch. Wähle oben im Sprachmenü **Deutsch** oder öffne **Settings → Language → Deutsch**. Offene Terminals und deine Eingaben bleiben erhalten. Alpty merkt sich die Auswahl auf diesem Gerät. Shell-Ausgaben, Servermeldungen und selbst vergebene Namen bleiben im Original.

## Erste Schritte

- Mit **⌘T** öffnest du die lokale Login-Shell im Home-Verzeichnis. **⌘D** teilt die Ansicht und startet ein weiteres Terminal. Über das Spaltensymbol kannst du auch bereits geöffnete Tabs in einem Raster anordnen. Doppelklick auf den Tab benennt ihn um.
- Mit **⌘L** springst du ins Adressfeld der **Schnellverbindung**. Unter Windows verwendest du außerhalb des Terminals **Strg+L**. Wähle SSH, gib etwa `alice@server.example.org:2222` oder `alice@[2001:db8::1]` ein und drücke die Eingabetaste. Bei einem neuen SSH-Ziel prüfst du den angezeigten Fingerabdruck gegen einen unabhängig bezogenen Wert. Geänderte Hostschlüssel blockieren die Verbindung.
- Die **Übersicht** zeigt bis zu acht Einträge. Klicke zum Sortieren auf **Name**, **Protokoll** oder **Ordner**. Mit **Alle anzeigen** öffnest du die vollständige Liste.
- Mit **⌘N** legst du Profile an. Ordner wie `Produktion/Zürich` bilden eine Hierarchie. Die Suche **⌘K** findet Namen, Zieladressen, Ordner, Tags und Befehle. Sterne fügen Profile zum Schnellzugriff hinzu.
- **Importieren** liest MobaXterm-Lesezeichen aus .mxtsessions, .moba und .ini, PuTTY-Sitzungen aus .reg sowie einfache, explizite Host-Einträge aus einer OpenSSH-Konfiguration. Wähle die gewünschten Profile in der Vorschau. Die Vorschau zeigt erkannte MobaXterm-Optionen, die Alpty auslässt. Dazu zählen Gateways, Proxys, TLS-Tunnel, Startbefehle und Schlüsselpfade. Einträge mit Warnung musst du einzeln auswählen. Nicht unterstützte Protokolle sind gesperrt. Kennwörter, automatisierte Anmeldeskripte und externe Include-Dateien werden nicht übernommen.
- Prüfe vor dem Verbinden, ob ein Gateway vorgeschrieben ist. Ein importiertes Profil ohne Gateway würde den Zielhost direkt ansprechen. Lass den Eintrag in diesem Fall abgewählt. Die Erkennung ist je nach Exportformat unvollständig. [Vergleich und Umstieg](Migration.md)
- Unter **Sitzungen → Exportieren** erstellst du eine JSON-Sicherung ohne Tresorverweise. Der Import fügt neue Profile mit eigenen IDs hinzu. Exakte Duplikate werden übersprungen.
- Im **Tresor** kannst du Passwörter hinterlegen, Schlüssel aus OpenSSH-, PEM- oder PPK-Dateien übernehmen und Ed25519-Schlüssel erzeugen. Im Profil wählst du danach die Anmeldeart „Tresor“. Einmalig eingegebene Passwörter und der Pfad einer separat gewählten privaten Schlüsseldatei werden nicht im Profil gespeichert. Die interaktive Anmeldung verarbeitet mehrere Serverabfragen. Eine kombinierte Anmeldung mit Schlüssel und anschließender zweiter Methode fehlt.
- Der **SFTP-Browser** öffnet sich auf Wunsch neben SSH. Das Ordnersymbol blendet ihn aus und ein. Ein Klick auf eine Datei öffnet die Download-Auswahl. Uploads ersetzen keine vorhandenen Dateien. Meldet die Shell ein Arbeitsverzeichnis über OSC 7, führt ein Terminalsymbol zum entsprechenden Remote-Pfad.
- Unter **SSH-Tunnel** kannst du lokale Ports über eine offene SSH- oder SFTP-Verbindung weiterleiten. Die Weiterleitung endet mit der Sitzung und bindet nur an Loopback.
- **Snippets** fügen Text in das aktive Terminal ein. Für eine gemeinsame Eingabe wählst du über das Funksymbol die Zielterminals aus. Die Auswahl gilt für eine einzelne Sendung.
- Der Kreis im Terminal startet eine Ausgabeaufnahme. Das Stoppsymbol öffnet den Speicherdialog. Unter **Aufnahmen** kannst du lokale .cast-Dateien abspielen. Sichtbare Ausgaben können sensible Inhalte enthalten. Nicht gespeicherte Aufnahmen gehen beim Beenden verloren.
- **Netzwerk** bietet TCP-Ping für einen Zielport, DNS, Traceroute, Whois und lokale TCP-Verbindungen. **⌘,** öffnet die Einstellungen. **⌘B** blendet die Seitenleiste aus.

## Farbschema wechseln

Über das Palettensymbol in der oberen Leiste änderst du die Farben auch bei geöffnetem Terminal oder während der Wiedergabe einer Aufnahme. Die Sitzung bleibt verbunden und die Wiedergabe behält ihre Position. Alpty speichert deine Auswahl für den nächsten Start.

Unter **Einstellungen → Farbschema** siehst du eine Vorschau aller sieben Varianten. Beim ersten Start ist **Neon** aktiv. Zur Auswahl stehen außerdem **Graphit**, **Polar**, **Violett**, **Amber**, **Hell** und **Papier**. Mit **System** wechselt Alpty automatisch zwischen **Hell** im hellen und **Graphit** im dunklen Modus deines Betriebssystems.

## Daten und Datenschutz

Alpty speichert den Tresor, Sitzungen, Snippets und bekannte SSH-Hosts im Datenordner mit der Kennung `io.github.hackit90.alpty`. Auf macOS liegt er unter `~/Library/Application Support/io.github.hackit90.alpty/`, auf Windows unter `%APPDATA%\io.github.hackit90.alpty\`. Favoriten, Einstellungen und der abschaltbare Verlauf befinden sich im lokalen WebView-Speicher.

Der Tresor verwendet Argon2id und AES-256-GCM. Ohne das Master-Passwort gibt es keine Wiederherstellung. Die anderen Dateien sind nicht verschlüsselt. Lege keine Passwörter in Snippets ab. Die automatische Sperre ist konfigurierbar.

Die öffentliche Ausgabe von Alpty verwendet einen eigenen Datenordner. Wer die frühere Entwicklungsversion OpenRemote Workstation verwendet hat, kann dort über **Sitzungen → Exportieren** eine JSON-Sicherung erstellen und sie in Alpty importieren. Tresorverweise werden bewusst ausgelassen. Der bisherige Datenordner bleibt erhalten.

## Weitere Protokolle

- Für RDP und VNC wird ein installierter Client benötigt. Die Anmeldung erfolgt dort.
- Für Mosh müssen auf beiden Seiten die nötigen Programme installiert sein.
- X11 verwendet OpenSSH mit Weiterleitung und benötigt ein laufendes X11-Display, etwa XQuartz auf macOS.
- Telnet überträgt Zugangsdaten im Klartext. Für vertrauliche Verbindungen steht SSH zur Verfügung.
