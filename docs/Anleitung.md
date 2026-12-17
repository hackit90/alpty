# Alpine Ty 0.4.0 im Alltag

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
| Geteilte Ansicht anordnen | ⌘⇧S | Strg+Umschalt+S |
| SFTP-Browser ein- oder ausblenden | ⌘⇧E | Strg+Umschalt+E |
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
- Prüfe die ursprüngliche Route auch bei Einträgen ohne Warnung. Ein aus MobaXterm importiertes Profil spricht den Zielhost direkt an. Richte einen vorgeschriebenen SSH Jump Host vor der ersten Verbindung von Hand ein. Lass Einträge abgewählt, wenn du die benötigte Route nicht nachbilden kannst. [Vergleich und Umstieg](Migration.md)
- Unter **Sitzungen → Exportieren** erstellst du eine JSON-Sicherung ohne Tresorverweise und ohne automatische Wiederverbindung. Der Import fügt neue Profile mit eigenen IDs hinzu. Exakte Duplikate werden übersprungen.
- Im **Tresor** kannst du Passwörter hinterlegen, Schlüssel aus OpenSSH-, PEM- oder PPK-Dateien übernehmen und Ed25519-Schlüssel erzeugen. Im Profil wählst du danach die Anmeldeart „Tresor“. Einmalig eingegebene Passwörter und der Pfad einer separat gewählten privaten Schlüsseldatei werden nicht im Profil gespeichert. Die interaktive Anmeldung verarbeitet mehrere Serverabfragen. Eine kombinierte Anmeldung mit Schlüssel und anschließender zweiter Methode fehlt.
- Der **SFTP-Browser** öffnet sich auf Wunsch neben SSH. Das Ordnersymbol blendet ihn aus und ein. Ein Klick auf eine Datei öffnet die Download-Auswahl. Uploads ersetzen keine vorhandenen Dateien. Meldet die Shell ein Arbeitsverzeichnis über OSC 7, führt ein Terminalsymbol zum entsprechenden Remote-Pfad.
- **Snippets** fügen Text in das aktive Terminal ein. Für eine gemeinsame Eingabe wählst du über das Funksymbol die Zielterminals aus. Die Auswahl gilt für eine einzelne Sendung.
- Der Kreis im Terminal startet eine Ausgabeaufnahme. Das Stoppsymbol öffnet den Speicherdialog. Unter **Aufnahmen** kannst du lokale .cast-Dateien abspielen. Sichtbare Ausgaben können sensible Inhalte enthalten. Nicht gespeicherte Aufnahmen gehen beim Beenden verloren.
- **Netzwerk** bietet TCP-Ping für einen Zielport, DNS, Traceroute, Whois und lokale TCP-Verbindungen. **⌘,** öffnet die Einstellungen. **⌘B** blendet die Seitenleiste aus.

## SSH Jump Host und Tunnel

Aktiviere für SSH, SFTP oder X11 bei Bedarf **SSH Jump Host verwenden**. Alpine Ty unterstützt einen Zwischenserver. Gib dessen Adresse, Port und Benutzernamen ein und wähle für ihn ein eigenes Passwort, den SSH-Agenten oder einen Tresoreintrag. Prüfe die Fingerabdrücke von Zwischenserver und Ziel getrennt.

Wähle unter **SSH-Tunnel → Neuer Tunnel** eine offene SSH-, SFTP- oder X11-Verbindung und die gewünschte Weiterleitung.

- **Lokal** öffnet einen Port auf deinem Gerät an `127.0.0.1` oder `::1`. Der Zielhost `localhost` bezeichnet hier den SSH-Server.
- **Entfernt** leitet einen Loopback-Port des Servers an einen Loopback-Port deines Geräts weiter. Mit Port `0` lässt du den Server den Port wählen. Auch andere Benutzer auf dem Server können ihn erreichen.
- **Dynamisch** startet einen lokalen SOCKS5-Proxy für TCP. Verwende im Client den Benutzernamen `alpty` und das für den Tunnel gewählte Passwort mit 12 bis 255 UTF-8-Bytes.

Alle Tunnel enden mit der Verbindung. Richte sie nach einem Verbindungsabbruch erneut ein.

## Grafische Anwendungen und Desktops

**X11** startet in jedem Tab einen eigenen, isolierten X-Server in WebAssembly. Der SSH-Server muss X11-Weiterleitung erlauben und `xauth` bereitstellen. Du brauchst kein XQuartz. Alpine Ty öffnet keinen lokalen X11-Port. Starte im SSH-Terminal etwa `xclock &`, sofern es installiert ist. Nutze nur vertrauenswürdige Anwendungen, da alle Fenster im Tab dieselbe Anzeige verwenden.

**RDP** und **VNC** öffnen sich in einem Tab. Über **Im externen Client öffnen** kannst du eine installierte Anwendung verwenden.

- **RDP** benötigt TLS und Authentifizierung auf Netzwerkebene (NLA) mit NTLM. Gib deinen Benutzernamen oder `DOMAIN\user` und dein Passwort ein. Bei einem nicht vertrauenswürdigen Zertifikat vergleichst du den SHA-256-Fingerabdruck mit der Angabe der Administration. Wähle **Einmal vertrauen** nur bei Übereinstimmung. Der integrierte Client unterstützt weder RD Gateway noch reine Kerberos-Anmeldung, Audio, Zwischenablage oder Laufwerksumleitung.
- **VNC** überträgt den Desktop im klassischen Verfahren unverschlüsselt. Läuft VNC auf dem SSH-Server an Port `5900`, richte etwa eine lokale Weiterleitung von `127.0.0.1:15900` an `localhost:5900` ein. Wähle sie im VNC-Dialog unter **Aktiven SSH-Tunnel verwenden**. Bestätige jede direkte Verbindung, auch über Loopback. Profile speichern nur die Adresse. Wähle den aktiven Tunnel beim nächsten Verbinden erneut aus. Die Zwischenablage wird nicht geteilt. Verbinde dich nach einem Abbruch manuell neu.

## Automatisch neu verbinden

Aktiviere **Automatisch neu verbinden** im Verbindungsdialog. Nach einem Verbindungsabbruch wartet Alpine Ty vor den drei Versuchen jeweils 2, 4 und 8 Sekunden. Bei Anmeldefehlern oder geänderter Serveridentität stoppt Alpine Ty.

- Für SSH, SFTP und X11 brauchst du am Ziel und gegebenenfalls am Jump Host einen SSH-Agenten oder einen entsperrten Tresor ohne zusätzliche Passphrase. Die neue Sitzung wiederholt keine Befehle.
- Bei integriertem RDP bleibt mit dieser Option das Passwort bis zum Sitzungsende im Arbeitsspeicher von Alpine Ty. Die automatische Verbindung setzt exakt dasselbe Serverzertifikat voraus.

## Farbschema wechseln

Über das Palettensymbol in der oberen Leiste änderst du die Farben auch bei geöffnetem Terminal oder während der Wiedergabe einer Aufnahme. Die Sitzung bleibt verbunden und die Wiedergabe behält ihre Position. Alpine Ty speichert deine Auswahl für den nächsten Start.

Unter **Einstellungen → Farbschema** siehst du eine Vorschau aller sieben Varianten. Beim ersten Start ist **Neon** aktiv. Zur Auswahl stehen außerdem **Graphit**, **Polar**, **Violett**, **Amber**, **Hell** und **Papier**. Mit **System** wechselt Alpine Ty automatisch zwischen **Hell** im hellen und **Graphit** im dunklen Modus deines Betriebssystems.

## Daten und Datenschutz

Alpine Ty speichert den Tresor, Sitzungen, Snippets und bekannte SSH-Hosts im Datenordner mit der Kennung `io.github.hackit90.alpty`. Auf macOS liegt er unter `~/Library/Application Support/io.github.hackit90.alpty/`, auf Windows unter `%APPDATA%\io.github.hackit90.alpty\`. Favoriten, Einstellungen und der abschaltbare Verlauf befinden sich im lokalen WebView-Speicher.

Der Tresor verwendet Argon2id und AES-256-GCM. Ohne das Master-Passwort gibt es keine Wiederherstellung. Die anderen Dateien sind nicht verschlüsselt. Lege keine Passwörter in Snippets ab. Die automatische Sperre ist konfigurierbar.

Die öffentliche Ausgabe von Alpine Ty verwendet einen eigenen Datenordner. Wer die frühere Entwicklungsversion OpenRemote Workstation verwendet hat, kann dort über **Sitzungen → Exportieren** eine JSON-Sicherung erstellen und sie in Alpine Ty importieren. Tresorverweise werden bewusst ausgelassen. Der bisherige Datenordner bleibt erhalten.

## Weitere Protokolle

- Für Mosh müssen auf beiden Seiten die nötigen Programme installiert sein.
- Telnet überträgt Zugangsdaten im Klartext. Für vertrauliche Verbindungen steht SSH zur Verfügung.
