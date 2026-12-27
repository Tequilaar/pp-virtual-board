# PP Virtual Board

### ▶ [https://tequilaar.github.io/pp-virtual-board/](https://tequilaar.github.io/pp-virtual-board/)

**Deutsch** · [English](#english) · [中文](#zhongwen)

<a id="deutsch"></a>
## Deutsch

Ein inoffizielles ATmega1284P-Laborboard im Browser: Steckbrett verdrahten, das selbst mit avr-gcc übersetzte Programm (`.elf` / `.hex`) laden und wie auf dem echten Board laufen lassen. Keine Installation nötig — einfach **https://tequilaar.github.io/pp-virtual-board/** öffnen.

### Anleitung

**1. Öffnen:** https://tequilaar.github.io/pp-virtual-board/ in Chrome, Edge, Firefox oder Safari am Computer. Die Oberfläche ist auf Deutsch, oben rechts lassen sich Englisch und Chinesisch wählen.

**2. Schaltung aufbauen.** Links ein Werkzeug wählen, dann Löcher anklicken:
- Zweibeinige Bauteile (Draht, Widerstand, LED, Taster, Kondensator, Quarz): erstes Loch, dann zweites Loch. Bei der LED zuerst die Anode (langes Bein).
- Prozessor: Loch in Reihe E oder F anklicken (er sitzt über der Mittelrille) oder in Reihe J/A (er überbrückt ein Schienenpaar, wie auf dem Laborboard). **R** dreht ihn (vor dem Platzieren oder wenn er ausgewählt ist).
- Versorgungsplatine: „Laborplatine“ (Standard) ist die große Platine wie im Labor — sie versorgt die beiden oberen Schienenpaare und bedeckt die Spalten 1–11 des ersten Blocks; „klein“ steckt nur auf dem oberen Schienenpaar.
- Der JTAG-Adapter mit 8-poligem Stecker sitzt wie im Labor in einer Reihe. Am angeklickten Loch beginnt die Folge GND, VCC, zwei isolierte Leerstellen, TDI, TDO, TMS, TCK. Die einzelne RST-Leitung kommt in ein freies Loch am RESET-Pin oder auf einem damit per Draht verbundenen Streifen. Sind alle diese Löcher belegt oder berührt ein Steckerkontakt dieses Netz, wird der Stecker nicht eingesetzt. Ohne Prozessor liegt RST zunächst neben dem Stecker. Das Ende lässt sich umstecken. Alternativ gibt es die 10-polige Stiftleiste über der Mittelrille.
- Beim Drehgeber liegt A in Reihe C–H. C und B folgen rechts. Die Tasterpins liegen drei Reihen entfernt auf der anderen Seite der Mittelrille. Für den Servo drei freie Löcher nebeneinander auf getrennten Kontaktstreifen im Steckfeld wählen, von links nach rechts GND, +5 V und Signal.
- Die 3D-Ansicht wird beim ersten Aufruf geladen. Ein zweiter Klick während des Ladens lässt die Ansicht in 2D, ein dritter öffnet 3D. Bei einem Ladefehler bleibt die Verdrahtung erhalten. Sie können 3D erneut öffnen.
- Beim ersten Öffnen erscheint eine kurze Anleitung (Deutsch, Englisch, Chinesisch); „? Anleitung“ zeigt sie jederzeit wieder.
- Beim Überfahren eines Lochs zeigt die Fußzeile Loch, Prozessor-Pin und Spannung; alle Löcher desselben Kontaktstreifens leuchten auf.
- Verschieben: mit „Auswählen“ ziehen; ein Beinende ziehen steckt nur dieses Bein um. Rückgängig/Wiederholen: ⌘/Strg+Z, ⌘/Strg+Y oder die Knöpfe oben.
- Für den **Referenzaufbau** VCC, AVCC und beide GND-Pins an die Versorgungsplatine anschließen. Den 20-MHz-Quarz zwischen XTAL1 und XTAL2 stecken und beide Seiten mit je 33 pF an Masse legen. Die Simulation lässt einige unvollständige Aufbauten laufen.

**3. Programm laden.** Am eigenen Rechner übersetzen: `avr-gcc -mmcu=atmega1284p -DF_CPU=20000000UL -Os -o p.elf p.c`, dann „Programm laden“ anklicken oder `p.elf` auf die Seite ziehen. Nach einer Code-Änderung einfach die neue `p.elf` erneut laden — die Verdrahtung bleibt.

**4. Lokal speichern (wichtig).** Exportieren Sie Ihre Arbeit regelmäßig. Der Browser hält einen **Entwurf** in den Website-Daten vor. Beim Löschen dieser Daten oder Schließen eines privaten Fensters kann er verloren gehen. Bei nicht exportierten Änderungen kann der Browser vor dem Verlassen warnen.
- Speichern: „Verdrahtung exportieren“ lädt `verdrahtung.ppboard.json` herunter (meist in „Downloads“). Mit „Programm mitspeichern“ wird das aktuelle Programm mitgesichert.
- Die Datei in den Code-Ordner neben `p.c` verschieben und sinnvoll benennen, z. B. `led-blinken.ppboard.json`.
- Weitermachen: „Verdrahtung importieren“ oder die Datei auf die Seite ziehen.
- „Programm im Browser-Entwurf speichern“ rechts gilt unabhängig vom Export und ist anfangs aktiv. Auf gemeinsam genutzten Rechnern vor dem Laden eines Programms abwählen.
- Beim automatischen Speichern eines anderen Programms bleibt die vorherige Version mit ihrer Verdrahtung im Entwurf. Ein Wechsel zwischen kompatiblen ELF- und HEX-Dateien mit identischen Flash-Bytes ersetzt diese Sicherung nicht. Über „Vorheriges Programm mit Verdrahtung herunterladen“ erhalten Sie eine Datei zum erneuten Import. Normale Exporte enthalten nur den aktuellen Stand. Bei Platzmangel bleibt der letzte gespeicherte Entwurf erhalten. Exportieren Sie die aktuellen Änderungen vor dem Schließen.
- Während der Wiederherstellung pausiert das automatische Speichern. Bei gesperrtem Speicher erneut versuchen. Das Öffnen eines Entwurfs allein ändert ihn nicht. Enthält er ein Programm, dessen Speicherung ausgeschaltet ist, bleibt das Original geschützt, bis Sie die Speicherung aktivieren oder den Entwurf ausdrücklich ersetzen oder verwerfen.
- Wurde das Programm im Entwurf abgelehnt, können Sie die JTAG-Verbindung reparieren und „Programm auf aktuelles Board laden“ wählen. „Original komplett neu laden“ setzt auch die Verdrahtung zurück. Das Original können Sie vorher herunterladen.
- Eine reine Verdrahtungsdatei behält das aktuelle Programm bei. Wird ein mitgespeichertes Programm abgelehnt, bleiben Board und Programm unverändert. Bei mehreren Ladevorgängen zählt die letzte Dateiauswahl. Ändern Sie das Board während des Lesens, wählen Sie die Datei bei Bedarf erneut.
- Tabs derselben Website teilen sich einen Entwurf. Nach einem Schreibfehler versucht die Seite es erneut. Wenn verfügbar, koordiniert Web Locks das normale Speichern. Beim Verlassen der Seite und ohne Web Locks sind Versionsprüfung und Schreiben getrennte Schritte. Zwei fast gleichzeitige Schreibvorgänge können sich überschneiden. Vor dem Schließen oder dem Prüfen eines Konflikts die Arbeit in jedem Tab separat exportieren.
- Wartet die Verdrahtung auf eine Schreibsperre, wird sie auch bei einer Änderung der Programmeinstellung in diesem Tab gespeichert. Schaltet ein anderer Tab die Programmspeicherung aus, wird die Verdrahtung ebenfalls nachgespeichert. Enthält der Entwurf bereits ein Programm, bleibt er in diesem Fall bis zur Entscheidung geschützt.
- Rückgängig und Wiederholen stellen nach einem Import oder einer Wiederherstellung auch das zugehörige Programm wieder her.
- Wenn Sie eine Wiederherstellung, einen erfolgreichen Programm-Nachladeversuch oder den Schritt zum ersten gespeicherten Programm rückgängig machen, bleiben beide Entwurfsversionen geschützt. Neue Bearbeitungen und deren Rücknahme lassen die Pause bestehen. Kehren Sie über den Verlauf zum gespeicherten Stand zurück, stellen Sie den Entwurf erneut her oder ersetzen bzw. verwerfen Sie ihn ausdrücklich. Exportieren Sie Änderungen vor dem Schließen.

**5. Updates und Browser-Cache.** Nach einer Aktualisierung zeigt der Browser eventuell noch die alte Version. Mit **Strg+F5** (oder Strg+Umschalt+R) unter Windows/Linux oder **⌘+Umschalt+R** am Mac laden Sie die Seite neu. Das leert auch das Board — **vorher exportieren**. Ältere v1-Dateien für den 20-MHz-Aufbau bleiben lesbar.

**6. Häufige Probleme.** Prozessor läuft nicht: unter „Status“ Versorgung, Takt (Quarz), RESET und Programm prüfen; er startet etwa 66 ms nach dem Einschalten. Programm abgelehnt: mit `-mmcu=atmega1284p` übersetzen. 3D-Ansicht nicht verfügbar: der Browser braucht WebGL 2; die 2D-Ansicht funktioniert weiter. Die Anwendung verarbeitet Verdrahtung, Programm und Simulation lokal im Browser und lädt diese Inhalte nicht hoch.

### Grenzen der Simulation

- **Dateien und Zielchip.** Bei ELF-Dateien und eingebetteten Programmen muss eine vorhandene Modellangabe zum ATmega1284P passen. Groß- und Kleinschreibung spielen keine Rolle. Bei HEX-Dateien und fehlender Angabe ist der Zielchip unbekannt. Das Modell lädt den Flash-Inhalt. In Verdrahtungsdateien gelten die exakten Lochbezeichnungen, etwa `1A1` und `R0+12`, mit Spalten 1–60 ohne führende Null.
- **Firmware prüfen.** Intel HEX braucht vollständige Datensätze mit korrekter Länge und Prüfsumme. Genau ein Enddatensatz schließt die Datei ab. Jede Flash-Adresse darf nur einmal beschrieben werden, auch bei identischen Daten. Beschädigte ELF-Tabellen oder Geräteangaben führen zur Ablehnung. Bei einem abgelehnten Import bleiben Verdrahtung, Programm, Entwurf und der Verlauf für Rückgängig und Wiederholen erhalten. Mit Abschnittstabelle müssen belegte Programmabschnitte und die Anfangswerte für das SRAM vollständig in die passenden Ladesegmente passen. Ohne Abschnittstabelle fehlt diese Gegenprüfung.
- **Zeitauflösung.** Timerereignisse innerhalb eines Befehls können dasselbe Flag mehrfach setzen. Solange es gesetzt ist, zählt es keine weiteren Treffer. Der Simulator berücksichtigt weder den expliziten Vorteiler-Reset über GTCCR noch den analogen Komparatorpfad oder die Synchronisationsverzögerung am ICP-Eingang.
- **CTC.** Timer0–3 verarbeiten jeden Vergleich, auch mehrere innerhalb eines Befehls. Bei TOP = 0 kann der Ausgang bei jedem Timertakt umschalten. Auch innerhalb eines Befehls behält jede Timerflanke ihren Takt. Die Interruptauswahl erfolgt an der Befehlsgrenze. Ereignisse während des Interrupt-Eintritts werden ebenfalls verarbeitet.
- **Strom und Ladezeiten.** Das Modell nimmt 0,2 Ω Innenwiderstand der Versorgung und 35 kΩ für einen internen Pull-up an. Beim Umschalten wird zuerst die verstrichene Zeit mit dem bisherigen Signal berechnet. Netze, die nur die ideale Masse gemeinsam haben, werden getrennt betrachtet. Bei einer einzigen angeregten linearen RC-Zeitkonstante gilt der exponentielle Verlauf auch nach dem Ende der regelmäßigen Berechnung. Für gekoppelte oder nichtlineare Netze werden Schritte von höchstens 10 µs adaptiv unterteilt. Auch Kondensatoren in Reihe mit einem schwebenden Zwischenknoten können sich aufladen. Beim direkten Verbinden geladener Platten verteilt sich die Ladung entsprechend den Kapazitäten. Sehr kurze Spitzen sind nur näherungsweise erfasst. Eine Anzeige-LED fällt im Modell oberhalb von 30 mA aus. Die Schwellwerte sind Modellannahmen. In Reihe geschaltete LEDs können auch ohne weiteren Anschluss am Zwischenknoten leiten. Bei einem Ausfall bleibt der auslösende Spitzenstrom in der Anzeige berücksichtigt.
- **Gleichzeitige Signale.** Das Modell erfasst fällige vierte Filterproben gemeinsam. Erst wenn Zähler und Ausgänge desselben Takts feststehen, wird die Schaltung ausgewertet. Für RC-Eingänge wird der Schwellendurchgang aus dem exponentiellen Verlauf oder aus adaptiven Teilschritten geschätzt. Der erste E/A-Takt ab diesem Zeitpunkt bestimmt den Pegel. Getrennte Takte innerhalb einer Instruktion bleiben getrennt. Das ist eine Modellannahme ohne Abgleich am realen Board.
- **Externe Takte.** An T0, T1 und T3 zählt jede gewählte Flanke einmal. Löst dieselbe Flanke eine Zählung und eine ungefilterte Eingangserfassung aus, übernimmt das Modell den neuen Zählerstand. Erst danach wirken die Vergleichausgänge zurück. Bei kapazitiver Kopplung berücksichtigt das Modell die gespeicherte Ladung und das Bezugspotential.
- **Kurze Impulse.** RESET unter 1,5 V oder VCC bis einschließlich 4,5 V hält den Controller an. Das Modell prüft diese Grenzen sowie Überstrom auf dem 20-MHz-Zeitraster, unabhängig von CLKPR. Bei Freigabe beginnt die Startverzögerung erneut. Kürzere Impulse können entgehen. Die Helligkeit ergibt sich aus dem integrierten LED-Strom. Diese Regeln sind keine gemessenen Mindestimpulszeiten.
- **Restladung.** Solange eine Platte ein Bezugspotential hat, zeigt das Messgerät auch nach dem Abziehen der Zuleitung die Spannung der anderen Platte. Ohne Bezug bleibt nur die Spannungsdifferenz bestimmt. Bleibt ein Eingang auf denselben Kontaktstreifen, bleiben Hysterese und Warnzeit beim Umbau erhalten.
- **GPIO-Spitzenstrom.** Übersteigt der Strom am Pin in einer Richtung 40 mA, zeigt die Warnung den höchsten Betrag der letzten 250 ms Simulationszeit. Dauerhafte Überlast hält die Warnung aktiv. Änderungen der Verdrahtung, Reset und erneutes Programmieren löschen die Messhistorie. Der Simulator modelliert keine thermische Schädigung der Pins.
- **Drehzahl messen.** Im [Beispiel](tests/firmware/motor_speed.c) geht PB3/OC0A an EN12 (Pin 1) des L293D. 1A liegt an 5 V, 2A an Masse, der Motor zwischen 1Y und 2Y. Beide Versorgungen brauchen 5 V, die vier Massepins sind intern verbunden. EN auf Low lässt den Motor auslaufen, gleiche aktive Ausgänge bremsen ihn. Die modellierten 3000 U/min bei 5 V ohne Last sind ein Richtwert. Das Modell lässt Gegen-EMK, Last und Erwärmung weg.
- **Lichtschranke.** Motor und Marken pro Umdrehung (1–60, voreingestellt 8) sind wählbar. GND, +5 V und OUT haben flexible Leitungen. Im Auswahlmodus lässt sich jedes Ende auf einen eigenen Kontaktstreifen ziehen. Das Modul folgt der +5-V-Leitung. OUT braucht einen externen oder internen Pull-up. Der Simulator prüft den Pull-up bei offenen Kollektoren einschließlich der LED-Last.
- **Steuereingänge.** Für EN und A zählt die Spannung unter Last. Bis 1,5 V gilt Low, ab 2,3 V High. Bei undefiniertem Pegel bleibt der betroffene Ausgang hochohmig. Die Simulation prüft die LED-Zustände und die Schaltzustände von Kollektoren und Treiberausgängen in jeweils höchstens zwölf Durchläufen. Bleibt der Arbeitspunkt instabil, warnt sie und schaltet Y hochohmig. Bei Bedarf öffnet sie auch die Kollektoren. Die Werte sind dann nur eine Näherung.
- **Zähler.** Die Anzeige zählt mechanische Marken beim Wechsel von dunkel nach hell und getrennt davon fallende OUT-Impulse. Zwischen 3,0 V (High) und 1,5 V (Low) bleibt der letzte sichere Pegel erhalten. Die Firmware zählt ihre eigenen Erfassungen auf PD6/ICP1 oder PB5/ICP3. Bei langsamen Flanken können die typischen MCU-Schwellen (2,6 V und 2,2 V) andere Werte ergeben. Die Simulation tastet die Drehung spätestens alle 10 µs zuzüglich einer Instruktion ab.
- **Timer.** Timer1 und Timer3 behalten die Teilerphase beim Umschalten von ICES oder ICNC. Die synchronen Teiler laufen ab Reset weiter, auch bei gestopptem Zähler. Die [Testfirmware](tests/firmware/pwm_capture.c) misst Pulsbreite und Periode über einen Überlauf hinweg. Wenn ICR den TOP-Wert vorgibt, ist der ICP-Eingang getrennt. ICF wird beim Verlassen von TOP gesetzt, in WGM 8 und 10 auf dem Schritt zu TOP − 1, in WGM 12 und 14 beim Wechsel auf 0. In WGM 14 wird dabei auch TOV gesetzt (Atmel-42719C, Abb. 17-13 und 17-14). In Normalbetrieb, CTC und PWM wird OCF einen Timertakt nach Gleichheit gesetzt, auch beim Abwärtszählen. In Fast PWM gilt dies auch für OCR = TOP. Ein Schreibzugriff auf TCNT sperrt den nächsten Vergleich. Die Firmware sieht Ereignisse an Instruktionsgrenzen. Der Eingangsfilter erfasst den Zähler beim vierten Abtasttakt. Sinkt ICR in Modus 14 unter TCNT, läuft der Zähler bis 65535 und beginnt dann wieder bei 0.
- **16-Bit-Zugriffe.** Timer1 und Timer3 haben je ein eigenes TEMP-Register für das obere Byte. Zuerst das untere Byte von TCNT oder ICR lesen, beim Schreiben zuerst das obere Byte schreiben. Ein Interrupt kann TEMP zwischen diesen Zugriffen verändern. Lesen von OCR verändert TEMP nicht. Siehe [Testfirmware](tests/firmware/timer_temp.c).
- **Eingangspegel.** Ein offener Kontakt oder ein statischer Zwischenpegel wird auch beim Laden eines anderen Kondensators gemeldet. Bei wechselnden Signalen warnt das Modell nach 1 ms durchgehend im undefinierten Bereich.
- **Start und Versorgung.** Zum Start braucht der Prozessor ein Programm, mehr als 4,5 V an VCC, mindestens einen GND-Pin an Masse, einen gültigen Takt und einen inaktiven RESET. Bei nur einem GND-Pin oder fehlendem AVCC erscheint ein Hinweis. Ohne AVCC erfassen die Eingänge von Port A keine externen Pegel.
- **Pinströme.** Ausgänge treiben über 40 Ω gegen VCC oder Masse. Bei mehr als 40 mA in einer der beiden Richtungen erscheint eine Warnung. Ohne externe Versorgung oder während RESET sind die Ausgänge hochohmig. Eine Rückspeisung über GPIO ist nicht modelliert. Eine angenommene Grundlast von 10 kΩ zwischen VCC und Masse entlädt die Stützkondensatoren.
- **Sicherung.** Eine Drahtbrücke zwischen den Versorgungsschienen löst die Sicherung sofort aus. Sonst muss der Strom mindestens 100 µs lang durchgehend über 0,5 A liegen. Ein kurzer Ladestrom bei 100 nF oder 1 µF reicht allein dafür nicht aus. Fehler beseitigen und dann die Sicherung tauschen. Beim Import mit eingebettetem Programm und JTAG-Prüfung wartet das Modell diese 100 µs vor der Prüfung ab. Die Verzögerung ist eine Modellannahme ohne gemessene Auslösekennlinie.
- **Takt.** Der Quarz läuft mit 20 MHz. Andere Quarzfrequenzen werden beim Import abgelehnt. Ein direkter Kurzschluss zwischen den XTAL-Pins oder zur Versorgung verhindert den Start. Das Modell nimmt eine Anlaufzeit von rund 66 ms an. Es prüft die Lastkondensatoren nicht und berechnet das Anschwingen des Quarzes nicht. Der [Taktteiler CLKPR](tests/firmware/clock_pwm.c) wirkt ab dem gültigen Schreibzugriff auf CPU und synchrone Timer. LCD, Servo, Motor und Zeitfenster beziehen sich auf den Quarztakt.
- **JTAG.** Die optionale Prüfung kontrolliert Zielspannung, Masse und Signalverbindungen einschließlich direkter Kurzschlüsse. Für JTAG und Quarz zählen Verbindungen über Drähte und Kontaktstreifen. Die Prüfung umfasst weder das JTAG-Protokoll noch Widerstände oder geschaltete Kontakte als mögliche Kurzschlüsse.
- **PC2–PC5.** Beim Start belegt JTAG diese Pins. Zweimaliges Schreiben von 1 in `MCUCR.JTD` innerhalb von vier CPU-Takten gibt sie für GPIO frei. Zweimaliges Schreiben von 0 aktiviert JTAG wieder. Beim Wechsel gelten sofort die gespeicherten Werte von DDRC und PORTC.
- **Bedienung und Anzeige.** In der Pause schalten Taster und Drehgebertaste sofort ohne Prellen. Das Servo braucht eine Spannung zwischen den Versorgungsleitungen und gültige Signalpegel. Es folgt der Pulsbreite ohne mechanische Last. Beim LCD ist der Neustart der 4-Bit-Folge bei einem Wechsel von R/W eine Annahme. Einige Zeitverletzungen erzeugen nur Hinweise.

In der Fußzeile stehen App-Version, Git-Stand, UTC-Baudatum und der Link zu den Lizenzen. Bei einer Fehlermeldung bitte diese Angaben mitgeben. Die Versionsdaten werden auch im Export gespeichert.

### Entwicklung

```bash
npm ci
npm run dev        # http://localhost:5174
npm run check      # Typprüfung, Unit-Tests, Build und beide Browser-Testreihen in Chrome und WebKit
```

Inoffizielles Projekt, ohne Verbindung zu einer Hochschule oder Lehrveranstaltung. Einige Modellparameter (Treiberwiderstand der Pins, Kontaktprellen, Details des 4-Bit-Modus des Displays) sind typische Werte oder Annahmen und im Quelltext dokumentiert.

---

<a id="english"></a>
## English

An unofficial ATmega1284P lab board that runs in the browser: wire a breadboard, load the program you compiled with avr-gcc (`.elf` / `.hex`), and run it as on the real board. Nothing to install — open **https://tequilaar.github.io/pp-virtual-board/** .

### Tutorial

**1. Open** https://tequilaar.github.io/pp-virtual-board/ in desktop Chrome, Edge, Firefox or Safari. The UI is German by default; switch to English or Chinese at the top right.

**2. Build the circuit.** Pick a tool on the left, then click holes:
- Two-leg parts (wire, resistor, LED, push button, capacitor, crystal): first hole, then second hole. For an LED, click the anode (long leg) first.
- Chip: click a hole in row E or F (it straddles the centre gap) or in row J/A (it spans a rail pair, as on the lab board). Press **R** before placing it, or with it selected, to turn it.
- Power board: “Lab board” (default) is the large board as in the lab — it feeds the two top rail pairs and covers columns 1–11 of the first block; “small” sits on the top rail pair only.
- The default JTAG adapter has an 8-pin plug in one row. Starting at the clicked hole, the positions are GND, VCC, two insulated gaps, TDI, TDO, TMS and TCK. The separate RST lead uses a free hole on the processor’s RESET strip or a strip wired to it. Placement stops if all those holes are taken or a plug contact touches that network. Without a chip, RST starts next to the plug. You can move its tip. A 10-pin header across the centre gap is also available.
- Place encoder pin A in rows C–H. C and B go to its right. The switch pins sit three rows away across the centre gap. For a servo choose three adjacent free terminal holes on separate strips, with GND, +5 V and signal from left to right.
- The 3D view loads on first use. While it loads, a second click keeps the editor in 2D and a third opens 3D. If loading fails, your wiring stays in place and you can try opening 3D again.
- A short guide (German, English, Chinese) opens on first visit; “? Anleitung” shows it again at any time.
- Hovering a hole shows hole, chip pin and voltage; all holes of the same strip light up.
- Move parts by dragging them with “Auswählen”; dragging a leg end re-plugs just that leg. Undo/redo: ⌘/Ctrl+Z, ⌘/Ctrl+Y, or the buttons at the top.
- For the **reference circuit**, connect VCC, AVCC and both GND pins to the power board. Fit a 20 MHz crystal between XTAL1 and XTAL2 with 33 pF from each side to ground. The simulation also runs with some of these connections missing.

**3. Load your program.** Compile on your computer: `avr-gcc -mmcu=atmega1284p -DF_CPU=20000000UL -Os -o p.elf p.c`, then click “Programm laden” or drop `p.elf` onto the page. After changing the code, just load the new `p.elf` again — the wiring stays.

**4. Save to your computer (important).** Export your work regularly. The browser keeps one **draft** in site data. Clearing site data or closing a private window can remove it. Your browser may prompt before leaving with unexported changes.
- Save: “Verdrahtung exportieren” downloads `verdrahtung.ppboard.json` (usually to Downloads). With “Programm mitspeichern” the current program is included.
- Move the file into your code folder next to `p.c` and give it a clear name, e.g. `led-blink.ppboard.json`.
- Continue later: “Verdrahtung importieren”, or drop the file onto the page.
- “Save program in browser draft” on the right is on by default and independent of the export checkbox. On a shared computer, turn it off before loading a program.
- When autosave stores a different program, the draft keeps one previous program with its own wiring. Switching between compatible ELF and HEX files with identical flash bytes preserves that backup. Choose “Download previous program and wiring” to get a file you can import. Ordinary exports contain only the current state. If storage fills up, the last saved draft stays intact. Export pending edits before closing the page.
- Autosave pauses while the recovery prompt is open. Retry if storage is unavailable. Restoring a draft alone leaves it unchanged. If it contains a program and program saving is off, the original stays protected until you turn saving on or explicitly replace or discard the draft.
- If a draft program is refused, repair JTAG and choose “Load program onto current board” to keep your repairs. “Reload entire original draft” also resets the wiring. You can download the original before deciding.
- A wiring-only file keeps the current program. If a file's embedded program is refused, the whole import is cancelled. Only the most recent file selection or drop can finish. Edits during a read take priority. Select the file again if you still want to import it.
- Tabs on the same origin share one draft. Failed writes retry automatically. Ordinary saves use Web Locks when available. On page exit and in browsers without Web Locks, checking the revision and writing are separate operations. Nearly simultaneous writes can overlap. Export each tab’s work before closing it or reviewing a conflict.
- A wiring-only edit waiting for a lock still saves if you change the program storage setting in this tab. If another tab turns off program storage, pending wiring also saves automatically unless the draft already includes a program. In that case the draft stays protected until you decide what to keep.
- Undo and redo restore both the wiring and the corresponding program after imports and draft recovery.
- Undoing a restore, a successful program retry or the first saved program protects both draft versions. Further edits and undo on a new branch leave autosave paused. Return to the exact saved entry through history, restore the draft again, or explicitly replace or discard it. Export pending edits before closing the page.

**5. Updates and browser cache.** After an update your browser may still show the old version. Use **Ctrl+F5** (or Ctrl+Shift+R) on Windows/Linux or **⌘+Shift+R** on Mac to refresh. This clears the board — **export first**. Older v1 files for the 20 MHz board remain readable.

**6. Troubleshooting.** Chip not running: check Versorgung (supply), Takt (crystal), RESET and Programm in “Status”; the chip starts about 66 ms after power-on. Program refused: compile with `-mmcu=atmega1284p`. 3D view unavailable: the browser needs WebGL 2; the 2D view is unaffected. The app processes wiring, firmware and simulation locally in your browser and does not upload those contents.

### What the simulation checks

- **Files and target device.** A device label in an ELF or embedded program must match ATmega1284P, ignoring case. HEX files and programs without a label have an unknown target. The loader imports flash contents. Wiring files require exact hole IDs such as `1A1` and `R0+12`, with columns 1–60 and no leading zeros.
- **Firmware checks.** Intel HEX records must have the declared length and a valid checksum. The file must end with exactly one EOF record. Each flash address may be written only once, even for identical data. The loader rejects damaged ELF tables or device notes. A rejected import leaves wiring, program, draft and undo/redo history intact. If a section table is present, allocated program bytes and SRAM initializers must fit their matching load segments. A stripped ELF without that table lacks this cross-check.
- **Timing limits.** Several matches can occur within one instruction. A flag that is already set does not count additional matches. The simulator omits explicit prescaler resets through GTCCR, the analogue comparator path and the ICP pin synchronizer delay.
- **CTC.** Timers 0–3 process every compare, including multiple matches within one instruction. With TOP = 0 the output can toggle every timer clock. Each timer edge keeps its own clock within an instruction. Interrupt selection occurs at the instruction boundary. Events during interrupt entry are also processed.
- **Currents and transients.** The model uses a 0.2 Ω supply resistance and a 35 kΩ internal pull-up. Each switching event first accounts for elapsed time under the old drive. Networks sharing only ideal ground are handled independently. A single excited linear RC mode follows its exponential curve even after regular updates stop. Coupled or nonlinear networks use adaptive steps of at most 10 µs. Series capacitors can charge through a floating midpoint. Joining plates directly redistributes charge according to their capacitances. Very short peaks are approximate. An indicator LED fails in the simulation above 30 mA. These thresholds are teaching assumptions. Series LEDs can conduct with no other connection at their common node. The peak display includes the current that caused an LED to fail.
- **Simultaneous signals.** The model samples all due fourth filter readings together and evaluates the circuit after the counters and outputs for that clock have settled. It estimates RC threshold crossings from an exponential response or adaptive substeps and samples on the first I/O clock at or after the crossing. Separate clocks within one instruction remain distinct. This timing model has not been checked against a physical board.
- **External clocks.** Each selected edge on T0, T1 or T3 counts once. When the same edge triggers both a count and an unfiltered input capture, the model latches the new count before applying compare output feedback. Capacitive coupling accounts for stored charge and the reference potential.
- **Short pulses.** RESET below 1.5 V or VCC at or below 4.5 V stops the controller. The model checks these thresholds and overcurrent on the 20 MHz oscillator grid independently of CLKPR. Release restarts the startup delay. Shorter pulses can be missed. Brightness uses integrated LED current. Physical minimum pulse widths remain unverified.
- **Stored charge.** After removing a feed, the meter can still read a charged plate if the other terminal has a reference. If both float, only the voltage difference is defined. Edits preserve input hysteresis and warning time on unchanged strips.
- **GPIO peak current.** When a pin sources or sinks more than 40 mA, its warning shows the largest absolute current over the last 250 ms of simulated time. Sustained overload keeps the warning active. Rewiring, reset and reflashing clear this history. The simulator does not model thermal damage to GPIO pins.
- **Drive.** In the [speed example](tests/firmware/motor_speed.c), PB3/OC0A supplies 50% PWM to L293D pin 1 (EN12). Connect 1A to +5 V, 2A to ground and the motor across 1Y and 2Y. Both supplies need 5 V. Pins 4, 5, 12 and 13 share ground. EN low releases the outputs. Equal active outputs brake the motor. The two channel pairs are independent.
- **Control inputs.** EN and A use the loaded voltage. At or below 1.5 V the input is low, at or above 2.3 V it is high. An undefined input releases the affected output. The solver allows up to 12 passes for the LED states at each load and up to 12 passes for the collectors and bridge outputs to settle. If the operating point remains unstable, it warns and releases Y, then opens the collectors if necessary. Treat the fallback readings as approximate.
- **Model assumptions.** The model assumes 7 Ω sourcing, 5 Ω sinking and a 47 Ω winding. A first-order no-load motor tends to 3000 rpm at 5 V across its terminals, with a 100 ms time constant for drive or coast and 25 ms for braking. It omits back EMF, inductance, load torque and heating. Treat these numbers as illustrative.
- **Optical feedback.** Choose the motor and 1–60 marks per revolution (default 8). The model uses equal light and dark intervals. Click GND to place the three flexible leads. In Select mode drag each end to a separate strip. The module follows +5 V. The active-low open collector on OUT needs an external or MCU pull-up. The solver checks the pull-up with collectors open and LED loads connected. Select the sensor to change its pairing. Removing a motor releases OUT until the pairing is restored.
- **Reading the counts.** Marks count dark-to-light transitions sampled within 10 µs plus one instruction. OUT pulses count confirmed falls from at least 3.0 V to at most 1.5 V during pull-down. The panel holds its last confirmed state between those limits. Firmware counts captures separately. Typical MCU switching thresholds (2.6 V rising, 2.2 V falling) and the input filter can make the counts differ on slow signals.
- **Input capture.** Use PD6/ICP1 or PB5/ICP3. The selected edge latches TCNT and sets ICF, with a four-clock filter when ICNC is enabled. Firmware sees events at instruction boundaries. Timer1 and Timer3 keep their prescaler phase across ICES and ICNC writes. A clock selection change settles the old clock and selects the new source. Synchronous divider taps run from reset even while stopped. The [capture firmware](tests/firmware/pwm_capture.c) measures high time, period and duty cycle across a counter wrap.
- **TOP and compare events.** Modes 8, 10, 12 and 14 use ICR as TOP and disconnect ICP. ICF is set on the timer tick leaving TOP. The count steps to TOP − 1 in modes 8 and 10 and to zero in modes 12 and 14. Mode 14 sets TOV on the same tick (Atmel-42719C, Figures 17-13 and 17-14). In normal, CTC and PWM modes, OCF is set one timer clock after equality, including during down-counting. Writing TCNT blocks the next comparison. In Fast PWM, OCF is set even at TOP with a constant pin level. Non-inverting Fast PWM high time is OCR + 1 ticks. For compatibility the simulator retains a TOP preload written with the timer stopped. Set the waveform mode before writing TOP in new code. The input filter latches the counter at the fourth sample. In mode 14, lowering ICR below TCNT lets the counter reach 65535 before wrapping to zero.
- **16-bit access.** Timer1 and Timer3 each share a separate high-byte TEMP register across their own channels. Read TCNT and ICR low byte first and write register pairs high byte first. An interrupt can change TEMP between accesses. Reading OCR leaves TEMP untouched. See the [test firmware](tests/firmware/timer_temp.c).
- **Input levels.** An open contact or static mid-band input still generates a warning when a different capacitor charges. For a varying signal, the model warns after 1 ms continuously in the undefined band.
- **Startup and power.** The chip starts with a program, VCC above 4.5 V, at least one grounded GND pin, a valid clock and RESET inactive. A single ground connection or missing AVCC produces a warning. Without AVCC, Port A inputs stop sampling external levels.
- **Pin current.** Each output connects to VCC or ground through 40 Ω. The board warns above 40 mA in either direction. Outputs go high impedance on power loss or reset. GPIO backfeeding is outside the model. An assumed 10 kΩ load from VCC to ground lets local decoupling capacitors discharge.
- **Fuse.** A wire shorting the supply rails trips the fuse immediately. Other loads must draw more than 0.5 A continuously for at least 100 µs. A 100 nF or 1 µF capacitor charging on its own produces only a brief surge. Repair the fault before replacing the fuse. With JTAG checks enabled, an imported board with an embedded program gets this 100 µs power-up interval before the check. The delay is a teaching assumption without a measured fuse curve.
- **Clock.** The crystal runs at 20 MHz. Imports specifying another crystal frequency are rejected. A direct short between XTAL pins or from either pin to a supply rail stops the clock. The model assumes about 66 ms of startup delay. It skips load capacitor checks and the analogue behaviour of the oscillator. A valid [CLKPR write](tests/firmware/clock_pwm.c) changes the CPU and synchronous timer rates at the write. LCD, servo, motor and warning intervals stay on oscillator time.
- **JTAG.** The optional programming check verifies target power, ground and signal continuity, including direct shorts. Both JTAG and crystal checks identify shorts through wires and breadboard strips. They omit paths through resistors and switches. The simulator does not exchange JTAG protocol messages.
- **PC2–PC5.** JTAG owns these pins at startup. Write 1 to `MCUCR.JTD` twice within four CPU clocks to enable GPIO. Write 0 twice within the same interval to restore JTAG. Ownership changes immediately, preserving the DDRC and PORTC latches.
- **Controls and display.** While paused, the push button and encoder switch settle immediately without bounce. The servo requires voltage across its supply leads and a driven signal. It follows pulse width without modelling mechanical load. The LCD assumes a change of R/W restarts the 4-bit sequence. Some timing violations only trigger warnings.

The footer shows the app version, Git revision, UTC build date and a license link. Include these details in bug reports. Browser exports and drafts also carry this information in `metadata`. The suffix `-dirty` identifies local changes to the displayed revision.

### Development

```bash
npm ci
npm run dev        # http://localhost:5174
npm run check      # type check, unit tests, build, then both browser suites in Chrome and WebKit
```

Use Node 22.12+ or 24, avr-gcc, avr-libc, AVR binutils and Chrome. Install the matching Playwright engines with `npx playwright install firefox webkit`. For individual steps use `npm run typecheck`, `npm test`, `npm run build`, `npm run test:e2e` and `npm run test:prod`. The browser commands include Firefox and add Edge on Windows. The production suite serves the existing `dist/` at `http://localhost:4174/pp-virtual-board/` and checks files and visible behaviour. Use `npm run preview` to inspect the same build manually after testing.

CI builds once and passes the files to every browser job. After all checks pass it records the accepted digest for that main CI attempt. The manual Pages workflow checks the current main commit, latest eligible run and exact file contents. A missing or expired artifact requires another CI run. The site includes `version.json` and `LICENSES.txt`.

Unofficial project, not affiliated with any university or course. Some model parameters (pin driver resistance, contact bounce, details of the LCD's 4-bit mode) are typical values or assumptions, documented in the source.

### Wiring file compatibility

`pp-virtual-board/wiring` uses a positive integer schema version independent of the application version. The current reader accepts exactly `1`. The app validates the whole board on edit, save and import. It rejects malformed files and unknown part fields. A crystal's `hz` must be the number `20000000`. Previous readers silently ran other values at 20 MHz. Keep descriptive extensions in top-level `metadata`, which readers may ignore and exports need not preserve.

The [frozen v1 examples](tests/wiring-v1/) cover the original centre-gap MCU, small power board and 10-pin JTAG header (10 November 2026), the optional MCU `bridge` (13 November), and the `large` power board and JTAG plug with paired `row` and `rst` (14 November). Omitted options retain the original layout. An embedded program may omit its device name.

Future changes to an existing part's footprint, behavior or program interpretation require a new schema version, a reader for old versions and round-trip tests. A new part kind can stay in the current version if older readers reject it explicitly.

The new kinds `l293d`, `motor` and `photogate` use v1. Existing layouts and embedded programs keep their meaning. Older readers reject these new kinds. The [example wiring](tests/motor-fixture.ts) shows the electrical connections and the sensor's motor ID and slot count. Exports save that setup. Motion, instantaneous speed and pulse counts restart on import.

---

<a id="zhongwen"></a>
## 中文

一个在浏览器里运行的 ATmega1284P 虚拟实验板（非官方）：在面包板上插线，载入你自己用 avr-gcc 编译的程序（`.elf` / `.hex`），像在真实的板子上一样运行和调试。无需安装，点开上面的网址即可使用。

### 使用教程

**1. 打开**
用电脑上的 Chrome、Edge、Firefox 或 Safari 打开 **https://tequilaar.github.io/pp-virtual-board/** 。界面默认德语，右上角可切换为英语或中文。

**2. 搭电路**
左侧选工具，然后在面包板上点孔：
- **两脚元件**（导线、电阻、LED、按钮、电容、晶振）：先点第一个孔，再点第二个孔。LED 先点正极（长脚）。
- **芯片**：在 E 或 F 行点一下，芯片跨在中间槽上；在 J/A 行点一下，芯片跨过一对电源轨（和实验室的板子一样）。放置前或选中后按 **R** 旋转。
- **电源板**：默认“实验室电源板”，和实验室的大电源板一样，同时给上面两对电源轨供电，并盖住第 1 块的 1–11 列；选“小电源板”则只插在最上方一对电源轨上。
- **JTAG 编程接口。** 默认的 8 针插头和实验室一样，插在同一行。从点击的孔起依次是 GND、VCC、两个绝缘空位、TDI、TDO、TMS、TCK。单独的 RST 线优先插在处理器 RESET 脚所在的导通条，满了再沿跳线找相连的空孔。所有这些孔都占满或插头触点会接到 RESET 时，放置会停止。未放处理器时，RST 暂放在插头旁。可以拖动线头改插，也可以选用跨中间槽的 10 针排针。
- 编码器的 A 脚放在 C–H 行，C、B 依次向右排列。按键脚在中缝另一侧，相隔三行。舵机需要插接区内分属不同导通条的三个相邻空孔，从左到右依次为 GND、+5 V 和信号。
- 首次打开 3D 时需要加载模块。加载期间再点一次会留在 2D，点第三次会进入 3D。加载失败时接线保留，可以再次点击 3D 重试。
- 第一次打开时会弹出简短的使用说明（德 / 英 / 中三语）；点“? Anleitung”可随时再看。
- 鼠标悬停在孔上，底栏会显示孔位、芯片引脚和电压；同一导通条的孔会高亮。
- **移动**：用“Auswählen”拖动元件；拖元件的脚端只换这一只脚。**撤销 / 重做**：⌘/Ctrl+Z、⌘/Ctrl+Y，或顶栏按钮。
- 搭建**参考电路**时，把 VCC、AVCC 和两个 GND 都接到电源板，在 XTAL1 和 XTAL2 之间接 20 MHz 晶振，两端各接一个 33 pF 电容到地。仿真允许部分接线不完整的电路运行。

**3. 载入程序**
1. 在自己电脑上编译：`avr-gcc -mmcu=atmega1284p -DF_CPU=20000000UL -Os -o p.elf p.c`
2. 点“Programm laden”选择 `p.elf`，或直接把文件拖进页面。改了代码重新编译后，再载入一次即可，接线不用重搭。

**4. 保存到本地（重要）**
请定期导出文件。浏览器会在网站数据中保留一份**草稿**，清除网站数据或关闭无痕窗口可能会丢失草稿。若接线有未导出的改动，离开页面前浏览器可能会提醒。
- **保存**：点“Verdrahtung exportieren”，浏览器会下载 `verdrahtung.ppboard.json`（通常在“下载”文件夹）。勾选“Programm mitspeichern”会把当前程序一起存进去。
- 建议把这个文件挪到你的代码文件夹里，放在 `p.c` 旁边，并改个好认的名字，例如 `led-blinken.ppboard.json`。
- **继续**：点“Verdrahtung importieren”选择文件，或直接把文件拖进页面。
- 右侧“在浏览器草稿中保存程序”默认开启，与导出时的“一并保存程序”分别控制。使用共用电脑时，建议在载入程序前关闭草稿中的程序保存。
- 自动保存不同的程序时，草稿会保留上一版程序及其当时的接线。在目标兼容、Flash 字节完全相同的 ELF 和 HEX 文件之间切换时，这份备份会保留。点“下载上一版程序及接线”即可取得能重新导入的文件。普通导出只含当前版本。存储空间不足时保留上次保存的草稿，关闭页面前请先导出尚未保存的改动。
- 恢复提示条打开时，自动保存暂停。存储暂时不可用时可点“重试”。单纯恢复不会改写原稿。若原稿含程序且草稿程序保存已关闭，原稿会保留到你重新开启保存、明确替换或丢弃它为止。
- 若草稿程序被拒绝，修好 JTAG 后点“将原稿程序载入当前电路”可保留修好的接线。“重新载入整份原稿”会一并还原接线。也可以先下载原稿。
- 仅含接线的文件沿用当前程序。若文件中的程序被拒绝，整次导入取消，当前接线和程序保持不变。连续选择或拖入文件时，以最后一次为准。读取期间编辑电路会取消待处理的导入，仍需导入时请重新选择文件。
- 同一浏览器中同源的标签页共用一份草稿。写入失败时，页面会提示并自动重试。浏览器支持 Web Locks 时，常规保存会排队执行。页面退出或不支持 Web Locks 时，检查版本和写入是两个独立步骤，几乎同时保存仍可能发生冲突。关闭页面或查看冲突前，请分别导出各标签页的工作。
- 仅有接线的草稿在排队保存时，即使在当前标签页切换程序保存选项，接线仍会自动补存。若另一个标签页关闭程序保存，接线也会自动补存。此时若原稿已有程序，自动保存会暂停，等待你选择如何处理。
- 撤销或重做导入、草稿恢复操作时，接线和对应的程序会一起切换。
- 撤销草稿恢复、成功的程序重试，或退回首次保存程序之前时，两版草稿都受保护。在新分支上编辑、撤销或重做，自动保存仍会暂停。可沿原历史回到对应的已保存位置，再次恢复原稿，或明确选择替换或丢弃。关闭页面前请先导出尚未保存的改动。

**5. 更新与浏览器缓存**
- 网页更新后，浏览器可能还在用旧版本。强制刷新即可拿到最新版：Windows / Linux 按 **Ctrl+F5**（或 Ctrl+Shift+R），Mac 按 **⌘+Shift+R**。
- 强制刷新同样会清空当前接线，**刷新前先导出**。使用 20 MHz 参考配置的旧版 v1 接线文件仍可导入。

**6. 常见问题**
- **芯片不运行**：看右侧“Status”：Versorgung（供电）、Takt（晶振）、RESET、Programm 是否都正常；上电后芯片约 66 ms 才开始运行。
- **程序被拒绝**：编译时要用 `-mmcu=atmega1284p`。
- **3D 视图打不开**：需要浏览器支持 WebGL 2（检查显卡驱动或开启硬件加速），2D 视图不受影响。
- 接线、固件和仿真计算均在本地浏览器中处理，应用不会将这些内容上传到服务器。

### 仿真检查范围

- **文件与目标芯片。** ELF 或内嵌程序中的型号标记须与 ATmega1284P 一致，忽略大小写。HEX 文件和缺少型号标记的程序无法核实目标芯片。加载器读取 Flash 内容。接线文件中的孔位须使用 `1A1`、`R0+12` 这样的标准编号，列号为 1–60，不加前导零。
- **固件检查。** Intel HEX 每条记录的长度和校验和必须正确，文件末尾必须有且仅有一条结束记录。每个 Flash 地址只能写一次，内容相同也不能重复。ELF 表结构或设备标记损坏时会拒绝导入。拒绝导入不会改变接线、程序、草稿或撤销与重做历史。 如果 ELF 有节表，还会核对程序和 SRAM 初始化数据是否完整落在对应的加载段内。没有节表的 ELF 缺少这道交叉检查。
- **时序精度。** 一条指令内可能发生多次比较匹配。标志位已置位时，后续匹配不会累加次数。模型未模拟通过 GTCCR 显式复位预分频器、模拟比较器捕获路径和 ICP 引脚同步延迟。
- **CTC。** Timer0–3 会逐次处理每个比较事件，一条指令内可以发生多次匹配。TOP 为 0 时，每个计时器时钟都能翻转输出。一条指令内的各次翻转保留各自的计时拍。模拟器在指令边界按优先级选择中断，进入中断期间发生的事件也会处理。
- **电流与瞬态。** 模型假设电源内阻为 0.2 Ω、内部上拉为 35 kΩ。信号切换时先按原信号计算已过去的充放电时间。仅共用理想地的支路分别计算。线性 RC 支路仅有一个被激发的时间常数时按指数曲线计算，停止定期更新后仍会在读表、换线或信号切换时补算剩余变化。耦合或非线性网络采用自适应积分，单步最长 10 µs。中点悬空的串联电容也能充放电，导线直接连通极板时按电容量重新分配电荷。极短的尖峰只能近似反映。模型中的指示灯电流超过 30 mA 即判为损坏。这些阈值是教学假设。
- **同拍信号。** 模型先一起读取到期的第四次滤波样本，等同一拍的计数和输出都确定后再求解电路。RC 输入根据指数响应或自适应积分的子步估算越过阈值的时间，在到达该时刻的首个 I/O 时钟采样。一条指令内的不同时钟仍分别处理。这些时序假设尚未与实物板对照。
- **外部计数。** T0、T1、T3 对选定方向的每个边沿计数一次。同一边沿同时触发计数和未滤波的输入捕获时，模型先计数，再锁存新计数值，最后将比较输出反馈到电路。电容耦合输入会考虑已储存的电荷和参考电位。
- **短脉冲。** RESET 低于 1.5 V 或 VCC 不高于 4.5 V 时，芯片停止运行。模型按 20 MHz 晶振时基检查这些阈值及过流事件，不受 CLKPR 分频影响。条件恢复后重新等待启动。比采样间隔更短的脉冲可能被遗漏。LED 亮度按电流积分计算。实物所需的最小脉宽尚未验证。
- **剩余电荷。** 断开充电线路后，只要一端仍有参考电位，万用表就能读出另一端的电压。两端都悬空时只能确定压差。改线时，连接的导通条没有变化的输入保留迟滞电平与告警计时。
- **GPIO 峰值电流。** 引脚输出或吸收电流超过 40 mA 时，警告显示最近 250 ms 仿真时间内的最大电流绝对值。持续过流会保持警告。改线、复位或重新烧录会清除记录。模拟器未模拟 GPIO 引脚的热损坏。 串联 LED 即使中间节点没有其他接线也能导通。导致 LED 损坏的瞬时电流会计入峰值。
- **电机驱动。** [测速示例](tests/firmware/motor_speed.c)用 PB3/OC0A 的 50% PWM 驱动 L293D 的 EN12（1 脚）。1A 接 5 V，2A 接地，电机接 1Y 和 2Y。两路电源都接 5 V，四个地脚内部相连。EN 为低时电机滑行，两个输出使能且同电平时制动。模型假定电机端电压 5 V 时空载转速为 3000 rpm，驱动和滑行时间常数为 100 ms，制动为 25 ms。未模拟反电动势、负载和发热。
- **光电测速。** 选择电机和每转标记数（1–60，默认 8），点击 GND 孔放置模块。GND、+5 V、OUT 是三根独立引线，在选择模式下可分别拖到不同导通条，模块跟随 +5 V 端。选中光电门可重新配对。低电平有效的开集电极输出需要外部或芯片内部上拉。检查上拉时，仿真断开光电门的集电极，保留 LED 负载。
- **控制输入。** L293D 的 EN 和 A 按带载电压判断，≤1.5 V 为低，≥2.3 V 为高，电平不确定时相应输出进入高阻态。每种负载下，LED 导通状态最多迭代 12 轮。光电门集电极和驱动输出也最多迭代 12 轮。工作点仍不稳定时，仿真会警告并将 Y 置为高阻态，必要时再断开集电极，此时读数仅供参考。
- **读数。** 反射式标记和槽盘统一简化为等宽明暗区。机械标记数统计由暗到明的次数，采样间隔最多约 10 µs 加一条指令。OUT 脉冲数统计光电门下拉时从 ≥3.0 V 到 ≤1.5 V 的有效下降沿，中间区域保持上一次确认的电平。固件独立统计捕获次数。芯片输入使用典型阈值（上升 2.6 V、下降 2.2 V），慢边沿或滤波可能让三个读数不同。
- **输入捕获。** 示例使用 PD6/ICP1，也可使用 PB5/ICP3。Timer1、Timer3 切换捕获边沿或四拍滤波时保留预分频相位。改变时钟选择位时先结算旧时钟，再切换来源。同步分频器从复位起连续计时，计数器停表时仍保持相位。[测试固件](tests/firmware/pwm_capture.c)交替捕获两个边沿，跨计数器回绕测量高电平时间、周期和占空比。固件在指令边界响应中断。
- **TOP 与比较事件。** ICR 作 TOP 时禁用引脚捕获。ICF 在离开 TOP 的计时拍置位。模式 8、10 在这一拍减到 TOP − 1，模式 12、14 回到 0。模式 14 同拍置位 TOV（Atmel-42719C 图 17-13 和 17-14）。普通模式、CTC 和 PWM 都在计数值等于 OCR 后的下一拍置位 OCF，向下计数时也一样。写入 TCNT 会阻止下一拍的比较。Fast PWM 在 OCR 等于 TOP、引脚保持恒定时仍会置位 OCF，非反相输出的高电平宽度为 OCR + 1 拍。为兼容旧程序，停表时可预装 TOP。新程序应先配置波形模式再写 TOP。开启滤波时按第四次采样时刻锁存计数值。模式 14 下若把 ICR 调到当前 TCNT 以下，计数器会先数到 65535，再从零开始。
- **16 位寄存器访问。** Timer1 和 Timer3 各有独立的 TEMP，同一定时器内共享这个高字节暂存器。读取 TCNT、ICR 时先读低字节，写入寄存器对时先写高字节。中断可能在两次访问之间改写 TEMP。读取 OCR 不会改变 TEMP，详见[测试固件](tests/firmware/timer_temp.c)。
- **输入电平。** 其他电容充放电时，开路触点和静态分压造成的不确定输入仍会告警。对于变化中的信号，模型在该引脚连续处于不确定电压区间 1 ms 后提示。
- **启动与供电。** 已载入程序、VCC 高于 4.5 V、至少一个 GND 接地、时钟有效且 RESET 未拉低时，芯片就能启动。只接一个 GND 或缺少 AVCC 会显示警告。缺少 AVCC 时，端口 A 的输入不再采样外部电平。
- **引脚电流。** 输出脚通过 40 Ω 接至实际 VCC 或地，流入或流出引脚的电流超过 40 mA 都会告警。供电中断或复位时输出进入高阻态。模型不支持 GPIO 反向供电，假定 VCC 和地之间有 10 kΩ 的常驻负载，为去耦电容提供放电通路。
- **保险丝。** 导线直接短接电源正负轨时立即熔断。其他负载连续超过 0.5 A 达 100 µs 才会熔断。单独接入 100 nF 或 1 µF 电容产生的短暂充电峰值不会触发熔断。请先排除故障，再更换保险丝。开启 JTAG 检查后，导入带程序的接线时会先让待导入电路上电 100 µs 再检查。这个延时是教学模型的假设，未按实物保险丝曲线标定。
- **时钟。** 晶振固定为 20 MHz，导入时会拒绝其他晶振频率。XTAL 两脚直接短接，或任一脚直接接到电源正极或地，都会让时钟停振。模型假定启动延迟约为 66 ms，未检查负载电容，也未计算晶振的模拟起振过程。 [CLKPR 分频](tests/firmware/clock_pwm.c)在有效写入时改变 CPU 和同步计时器的速率。LCD、舵机、电机和警告时间窗仍按晶振时基计时。
- **JTAG。** 开启烧录检查后，模拟器会核对目标板供电、接地和信号连通性，并检查直接短接。JTAG 和晶振的短接检查只看导线和面包板导通条，不考虑经过电阻或开关触点的路径。模拟器不执行 JTAG 协议通信。
- **PC2–PC5。** 启动时由 JTAG 占用。四个 CPU 周期内向 `MCUCR.JTD` 两次写入 1 即可切换到 GPIO，同样在四个周期内两次写入 0 可重新启用 JTAG。切换立即生效，DDRC 和 PORTC 中的值保留。
- **操作与显示。** 暂停期间，按钮和编码器按键立即切换，不产生触点抖动。舵机需要两根电源线之间有电压且信号电平有效，转角由脉宽决定，未模拟机械负载。LCD 的 4 位传输假设切换 R/W 会重新开始一个字节，部分时序违规只会产生警告。

页脚显示应用版本、Git 提交号、UTC 构建日期和许可证链接。反馈问题时请附上这些信息。浏览器导出文件和草稿的 `metadata` 也会保存版本信息。提交号后的 `-dirty` 表示构建时有未提交的本地修改。

### 开发

```bash
npm ci
npm run dev        # http://localhost:5174
npm run check      # 类型检查、单元测试、构建，以及 Chrome 和 WebKit 的开发版与生产版验收
```

单独检查生产版时，先运行 `npm run build`，再运行 `npm run test:prod`。后者在本机的 `/pp-virtual-board/` 路径测试已有的 `dist/`，不会重新构建。工具链和更多命令见 [Development](#development)。

非官方项目，与任何学校或课程无关。部分模型参数（如引脚内阻、触点抖动、LCD 4 位模式的细节）为典型值或假设，见源码注释。

---

## License / 许可 / Lizenz

MIT © 2026 Yuzhe Yan. Third-party: [avr8js](https://github.com/wokwi/avr8js) (MIT), [three.js](https://threejs.org) (MIT), HD44780 A00 font table from [wokwi-elements](https://github.com/wokwi/wokwi-elements) (MIT, © Uri Shaked). Datasheets are linked, not included: [ATmega1284P](https://www.microchip.com/en-us/product/ATmega1284P).
