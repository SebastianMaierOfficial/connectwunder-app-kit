# Website-Sitzungen mit ConnectWunder Bridge prüfen

Ein Aufruf für alle Anwendungen. Eine Bereichskennung steht für eine vorab festgelegte, geschützte HTTPS-Seite. Bestellungen, Auszahlungsberichte und die Kontoverwaltung können auf derselben Website verschiedene Zugänge voraussetzen. Ein öffentlich sichtbares Dokument, ein erfolgreich gelesener öffentlicher Beitrag und ein erreichbarer Mac belegen keine Anmeldung.

## Einrichten

Der Server prüft die aktuelle ConnectWunder-Sitzung, die Workspace-Rechte und die Zuordnung des Geräts bei jedem Auftrag und Statusabruf. Verwende den vorhandenen [Node-Adapter](bridge.md) oder den [Web-Adapter](bridge-d1.md). Beide brauchen zusätzlich die benachbarte Datei `src/bridge-session.mjs`. Der gerätespezifische Endpunkt und seine Rechteprüfung bleiben unverändert.

```js
const sessionSites = [
  { site: 'reports', url: 'https://portal.example.org/reports' },
  { site: 'orders', url: 'https://portal.example.org/orders' },
  { site: 'account', url: 'https://service.example.org/account' }
];
// Node
const bridge = createBridge({ ...config, sessionSites });
// D1 als reiner Sitzungsdienst
const sessions = createSessionBridge({ ...workerConfig, sessionSites });
```

`createSessionBridge` ist ein Export von `src/bridge-d1.js`. Der vorhandene D1-Adapter `createReelBridge` akzeptiert dieselbe Option für bestehende Installationen. Seine bisherige Kopplung bleibt auf den ursprünglichen Ursprung beschränkt. Der reine D1-Sitzungsdienst gibt eine Kopplung mit `outputs: ['session']` und den registrierten Ursprüngen aus. Bei Node die aktive Kopplung beibehalten oder bei neuer Einrichtung die zugelassenen Ursprünge und mindestens `outputs: ['session']` in der Verbindungsdatei festlegen. Nur benötigte Ursprünge freigeben. Bei zusätzlicher Login-Domain muss diese ebenfalls Bestandteil der autorisierten Kopplung sein. Die bloße Kopplung aktiviert keine Sitzungsprüfung.

## Lokale Regeln

Auf dem Mac im gekoppelten App-Profil einmal „Pausieren → Sitzungsprüfungen → Prüfregeln laden“ wählen. Eine vertrauenswürdige JSON-Liste für alle freizugebenden Bereiche auswählen, Ziele prüfen und bestätigen. Die Liste ersetzt die bisherige Auswahl für diese Kopplung. „Aufträge starten“ setzt die Verarbeitung fort. „Alle deaktivieren“ entfernt die Freigaben. Keine Zugangsdaten, Benutzernamen, persönlichen URLs oder Geheimnisse in den Regeln. Die separate Accounting-Erweiterung behält ihre eigenen lokalen Regeln.

```json
[
  {
    "version": 1,
    "site": "reports",
    "url": "https://portal.example.org/reports",
    "loginPages": ["https://portal.example.org/login"],
    "resources": [],
    "signedIn": [["main [data-report-list]", "button[data-action=logout]"]],
    "signedOut": [["form input[autocomplete=username]", "form input[type=password]"]]
  }
]
```

Ersetze die Beispielwerte durch die tatsächlichen Merkmale der Website. Eine neue Website benötigt keinen neuen Mac-Build. Wähle eine stabile, nur lesend aufrufbare Seite ohne Seiteneffekt. Die genaue URL inklusive abschließendem Schrägstrich zählt. HTTPS, keine Benutzerdaten, Query oder Fragmente in der Konfiguration. Verwende kurze Bereichskennungen wie `billing` oder `partner_reports`. Pro Kopplung sind bis zu 20 Regeln möglich.

- Jede innere Gruppe verlangt alle angegebenen sichtbaren CSS-Merkmale. Die äußere Liste enthält alternative Gruppen. Für eine positive Aussage ausschließlich Merkmale wählen, die nur nach erfolgreicher Anmeldung sichtbar sind. Für eine negative Aussage auch passwortlose Loginformulare oder eine eindeutige SSO-Schaltfläche berücksichtigen. Keine Abfragen auf konkrete Feldwerte oder persönliche Daten.
- Für `signed_in` müssen die konfigurierte geschützte URL, HTTP 200 und stabile positive Merkmale übereinstimmen. Ein sichtbares Passwortfeld, ein Einmalcode oder widersprüchliche Merkmale verhindern ein positives Ergebnis. Ein Loginformular darf auch auf dem Prüfpfad selbst erscheinen. Eine unbekannte Weiterleitung allein reicht für keine Aussage.
- `loginPages` führt zugelassene Anmeldeseiten auf. `resources` erlaubt bei Bedarf zusätzliche HTTPS-Ursprünge für Bilder, Skripte, Schriften und Stylesheets. Die Prüfung gibt keine Formulare ab, wählt keine Konten aus und führt keine vom Auftrag vorgegebenen Skripte aus. Bei nur über POST aufgebauten Oberflächen, eingebetteten Frames, veränderten Layouts oder fehlender Evidenz kann der Status offenbleiben. Der Browser lädt reguläre Website-Ressourcen. Diese Prüfung ist kein Sicherheitsnachweis über eine Website.
- Die Regeln bleiben im geschützten Speicher des Mac. Es wird kein KI-Modell aufgerufen. Der Prüf-Tab wird nicht als Live-Vorschau übertragen. Ein erneuter Aufruf prüft den aktuellen Zustand im selben App-Profil.

## Aufruf und Anzeige

```js
import { sessionState } from './src/bridge-session.mjs';

// In einer authentifizierten POST-Route, nach CSRF- und Eigentümerprüfung.
// Bei Verlust der Antwort dieselbe requestId verwenden.
const id = await bridge.submitSession(accessToken, device, {
  requestId, site: 'reports'
});
// Beim Statusabruf die Berechtigung mit einer aktuellen Sitzung erneut prüfen.
const response = await bridge.status(accessToken, device, id);
const state = sessionState(response, 'reports');
```

Als Eingabe sind nur `requestId` und `site` vorgesehen. Der Anwendungsserver bestimmt Gerät und zulässige Bereiche. Erlaubte Kennungen bei jedem Aufruf prüfen. Keine eigenen URLs oder Selektoren aus einem Formular weiterreichen. Aufträge laufen spätestens nach zwei Minuten ab. Bestehende Berechtigungsfenster des Hosts auch während dieser Prüfung auffrischen. Nur bei `checking` mit derselben ID weiter den Status abrufen. Beim Wechsel von Nutzer, Gerät oder Bereich die Anzeige sofort leeren und verspätete Antworten ignorieren.

| Zustand | Anzeige und Verhalten |
| --- | --- |
| `checking` | Prüfung läuft. Vorherigen Erfolg ausblenden. |
| `signed_in` | Angemeldet. Prüfzeit aus `response.result.data.observed` anzeigen. |
| `signed_out` | Anmeldeseite erkannt. Regulären Anmeldeweg der App anbieten. |
| `verification_required` | Persönliche Bestätigung erforderlich. Keine automatische Wiederholung. |
| `permission_required` | Lokale Regel fehlt oder stimmt nicht mit dem Auftrag überein. |
| `rate_limited` | Anfragelimit erreicht. Keinen erneuten Auftrag auslösen. |
| `unknown` | Unklar, etwa bei abgelaufener Antwort, einem älteren Mac-Client oder uneindeutiger Seite. |

Bei Netzwerkfehler, offline gegangenem Mac oder Widerruf niemals eine Abmeldung behaupten. Status mit Text, Prüfzeit und einem Bereich mit `role="status"` und `aria-live="polite"` darstellen. Einen erneuten Test per Tastatur ermöglichen. Eine bestätigte Sitzung sagt weder, welches Konto aktiv ist, noch welche Dokumente freigegeben sind. Bestehende Kontoprüfungen bleiben erforderlich.

## Abnahme

Mit Testidentitäten die Freigabe zunächst weglassen, dann lokal bestätigen. Den öffentlichen Bereich und den geschützten Bericht einzeln prüfen. Abgemeldet, nach Anmeldung, nach Neustart und nach Ablauf erneut testen. Falscher Eigentümer, Widerruf, doppelte Anfrage-ID, fehlende oder widersprüchliche Merkmale und unzulässige Antworten müssen sicher enden. Tests der Web-Adapter laufen mit SQLite als D1-Ersatz. Das lokale Chrome-Beispiel verwendet eine künstliche HTTPS-Website. Eine Live-Abnahme pro Zielseite und eine Mac-Version mit dieser Funktion sind vor produktiver Verwendung erforderlich.

For multiple accounts on one site, see [separate browser profiles](bridge-profiles.md). Bind the approved profile to the account before dispatch.
