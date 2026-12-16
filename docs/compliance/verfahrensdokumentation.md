# Verfahrensdokumentation – Kassensystem Durby (Vorlage)

> Vorlage für jeden Betrieb (GoBD Rz. 151 ff., §146a AO). Durby liefert die Systembeschreibung (Abschnitte 2–5);
> die mit **[Betrieb]** markierten Stellen füllt der Betrieb aus und lässt sie von seiner Steuerberatung prüfen.
> Bei jeder Änderung neue Version mit Datum anlegen und die alte 10 Jahre aufbewahren.

|                      |                                                                             |
| -------------------- | --------------------------------------------------------------------------- |
| Betrieb              | **[Betrieb]** Name, Rechtsform, Anschrift                                   |
| Steuernummer         | **[Betrieb]**                                                               |
| Standorte und Kassen | siehe Durby → Einstellungen → Fiskal (TSE) → „Daten für die ELSTER-Meldung“ |
| Version / Datum      | **[Betrieb]**                                                               |
| Verantwortlich       | **[Betrieb]** Name, Funktion                                                |

## 1. Allgemeine Beschreibung

- **[Betrieb]** Art des Betriebs (Restaurant, Bar …), Öffnungszeiten, Zahl der Mitarbeitenden an der Kasse.
- Eingesetzte Hardware: **[Betrieb]** Tablets/PCs, Bondrucker (Hersteller, Modell), Kartenterminal.
- Kassensoftware: Durby (Cloud, Webbrowser), Version laut Anzeige in der Anwendung.
- TSE: fiskaly SIGN DE (Cloud-TSE, BSI-zertifiziert); je Standort eine TSE und ein Kassen-Client.

## 2. Anwenderdokumentation (Abläufe)

- **Bestellung**: Bedienung erfasst Positionen am Tisch; jeder Bon an Küche/Bar wird als Bestellung von der TSE
  signiert. Stornierte Positionen (Void) werden mit negativer Menge signiert.
- **Rechnung und Zahlung**: Gastrechnung (auch geteilt), Zahlung bar und/oder Karte, optional Trinkgeld; jeder Beleg
  wird vor dem Druck signiert und enthält die Pflichtangaben nach §6 KassenSichV mit QR-Code.
- **Digitaler Beleg**: auf Wunsch per QR-Code-Link (90 Tage gültig) statt oder zusätzlich zum Papierbeleg.
- **Storno**: ganzer Beleg mit Grund, als eigener signierter Beleg mit negativen Beträgen. **Teilerstattung**: Betrag
  je Steuersatz mit Grund, als eigener signierter Beleg.
- **Gutscheine**: nur Mehrzweckgutscheine (Speisen und Getränke). Verkauf als eigener signierter Beleg ohne
  Umsatzsteuer, Code `GS-XXXX-XXXX`, gültig bis Ende des dritten Jahres nach dem Verkaufsjahr. Einlösung als
  negativer, nicht steuerbarer Betrag auf dem Beleg; Umsatzsteuer auf die verzehrten Speisen und Getränke.
  Storno des Verkaufs nur, solange der Gutschein nicht eingelöst ist.
- **Einlage/Entnahme**: Bargeld in die Kasse oder heraus, mit Grund, signiert.
- **Trainingsbuchungen**: als solche signiert und gekennzeichnet, nicht im Umsatz.
- **Tagesabschluss (Z-Bon)**: einmal je Geschäftstag über „Tag abschließen“; nicht möglich, solange eine Buchung
  unsigniert ist. Der Abschluss wird an den DSFinV-K-Speicher von fiskaly übertragen.
- **Kassensturz**: **[Betrieb]** wer zählt wann, wie werden Differenzen dokumentiert.
- **TSE-Ausfall**: Belege werden weiter erstellt und als „TSE ausgefallen“ gedruckt, später automatisch
  nachsigniert; offene Fälle sind unter Einstellungen → Fiskal sichtbar. **[Betrieb]** Meldung an wen.

## 3. Technische Systemdokumentation

- Datenhaltung in PostgreSQL (Rechenzentrum in der EU), mandantengetrennt (Row-Level-Security).
- Belege, Zahlungen, Einlagen/Entnahmen, Beleg-Links: nur Einfügen, Ändern/Löschen durch die Datenbank verhindert.
  TSE-Transaktionen und Tagesabschlüsse werden nach Signatur/Erstellung eingefroren.
- Lückenlose Belegnummern je Betrieb (Serie `RE-JJJJ-nnnnnn`), Tagesabschlüsse je Kasse fortlaufend.
- Änderungen an Stammdaten und Buchungen stehen im Audit-Protokoll (wer, wann, was).
- Datensicherung: tägliche, verschlüsselte Sicherung der gesamten Datenbank (03:00 UTC), 7 Tage auf dem Server und
  im Hetzner Storage Box (Deutschland); die erste Sicherung jedes Monats wird zusätzlich 11 Jahre archiviert
  (10 Jahre ab Ende des Kalenderjahres, §147 AO). Wiederherstellung wird monatlich in eine Prüfdatenbank getestet.
  Ergänzend: DSFinV-K-Export und TSE-Export (fiskaly).

## 4. Betriebsdokumentation

- Zugriff nur mit persönlichem Konto; Rechte über Rollen (z. B. nur Leitung darf stornieren/erstatten).
- **[Betrieb]** Liste der Personen mit Kassenrechten und Rollen; Vorgehen bei Ein- und Austritt.
- Updates der Kassensoftware spielt Durby ein; Änderungen sind in den Versionshinweisen beschrieben.

## 5. Datenexport für die Prüfung

- DSFinV-K-Export je Standort und Zeitraum: Einstellungen → Fiskal → DSFinV-K-Export (Datei .tar).
- TSE-Export (TAR) über fiskaly. **[Betrieb]** Ansprechpartner für Prüfungen.

## 6. Internes Kontrollsystem **[Betrieb]**

- Wer prüft Stornos, Erstattungen und Entnahmen (täglich/wöchentlich)?
- Wer prüft die Z-Bons und den Kassenbestand?
- Wie wird die ELSTER-Meldung bei neuen oder außer Betrieb genommenen Kassen aktualisiert (Frist: ein Monat)?
