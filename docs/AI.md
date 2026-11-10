# KI-Funktionen (Phase 3 und Copilot)

Phase 3 ergänzt den ServiceDesk um drei Bausteine, der Copilot um einen vierten:

1. **KI-Gateway** (`src/modules/ai`): der einzige Weg zu einem KI-Anbieter – mit Hauptschalter, Datenschutzregel je Kunde, Monatsbudget, Protokoll jedes Aufrufs und Kostenübersicht. Das Sprachmodell ist wahlweise Claude über **Amazon Bedrock in der EU** oder die **Anthropic API (USA)** oder ein GPT-Modell über **Azure OpenAI in der EU-Datenzone**, Embeddings kommen über **Azure OpenAI in einer EU-Region**.
2. **Ticket-Analyse**: Für neue Tickets (und auf Knopfdruck) erstellt das Sprachmodell eine Ersteinschätzung – Zusammenfassung, Kategorie, Priorität, Dringlichkeit, erkannte Angaben, Rückfragen an den Kunden, mögliche Ursachen –, jeweils mit Begründung und Quellen.
3. **Wissenssuche**: Wissensartikel, ein KI-Suchindex (pgvector) und eine hybride Suche aus Volltext und inhaltlicher Ähnlichkeit – in der Ticketansicht („Ähnliche Tickets & Wissen“) und in der globalen Suche („Semantisch“).
4. **Copilot** im Antwort-Editor: „Entwurf mit KI“ schreibt einen Antwortentwurf (Ton, Sprache, optionaler Wunsch) mit Angabe der Grundlage; „Umschreiben“ formuliert markierten Text um (Abschnitt 3.3).

**Die KI macht ausschließlich Vorschläge.** Sie sendet keine E-Mails, bucht keine Zeiten, schließt keine Tickets, erstellt keine Rechnungen und ändert nichts an Kundensystemen. Wirksam wird nur, was ein Mitarbeiter ausdrücklich übernimmt – über dieselben Funktionen wie bei einer Änderung von Hand, mit Eintrag im Audit-Log. Alles, was die KI liefert, ist in der Oberfläche als „KI-Vorschlag“ gekennzeichnet und intern, bis ein Mitarbeiter es verwendet.

## 1. Anbieter und Ort der Verarbeitung

| Zweck | Anbieter | Ort der Verarbeitung | Was übermittelt wird |
|---|---|---|---|
| Sprachmodell (Analyse, Copilot, Wissensentwurf) – Variante A | **Amazon Bedrock**, Claude über ein **EU-Inferenzprofil** (Region z. B. `eu-central-1`, Frankfurt) | EU (das Inferenzprofil verteilt Anfragen auf EU-Regionen) | siehe Abschnitt 4 |
| Sprachmodell – Variante B | **Anthropic API** (`api.anthropic.com`) | **USA** | siehe Abschnitt 4 |
| Sprachmodell – Variante C | **Azure OpenAI**, Chat-Deployment eines GPT-Modells vom Typ **„Data Zone Standard“ (EU)** in einer Ressource in einer EU-Region (z. B. Sweden Central oder Germany West Central) | **EU-Datenzone** (Microsoft verteilt Anfragen auf Rechenzentren in EU-Mitgliedstaaten) | siehe Abschnitt 4 |
| Embeddings (Suchindex, semantische Suche) | **Azure OpenAI**, Bereitstellung von `text-embedding-3-small` in derselben Ressource | EU – Bereitstellungstyp „Data Zone Standard“ (EU) oder „Standard“ (regional) | siehe Abschnitt 4 |

Welcher Anbieter das Sprachmodell stellt, wählen Administratoren unter „Verwaltung“ → „KI“; die Oberfläche nennt dabei den Ort der Verarbeitung. Für personenbezogene Kundendaten sind Variante A und C (EU) die vorgesehenen Wege; Variante B nur mit entsprechender Rechtsgrundlage für den Drittlandtransfer (Abschnitt 8). Variante C hat den Vorteil, dass Sprachmodell und Embeddings bei **einem** Anbieter mit **einem** Vertrag und **einer** Ressource liegen.

## 2. Einrichtung

### 2.1 Voraussetzung auf dem Server

`SETTINGS_ENCRYPTION_KEY` muss gesetzt sein – derselbe Schlüssel, mit dem schon der API-Schlüssel für Lexware Office verschlüsselt wird. Die Host-Installation (`infra/host/install.sh`) erzeugt ihn selbst; bei Docker Compose `openssl rand -base64 32` in `.env` ([LEXWARE.md](LEXWARE.md), Abschnitt 1.1). Ohne ihn lassen sich keine Zugangsdaten speichern.

Die Datenbank braucht die Erweiterung **pgvector**. Das Image von Docker Compose enthält sie; die Host-Installation installiert das Paket `postgresql-16-pgvector` (Ubuntu 24.04, Bereich „universe“) und legt die Erweiterung vor jedem Migrationslauf an; die Container-Apps-Variante lässt sie über den Serverparameter `azure.extensions` zu. Mehr ist nicht zu tun.

### 2.2 Variante A: Claude über Amazon Bedrock (EU)

1. **AWS-Konto** anlegen bzw. ein vorhandenes verwenden (Rechnungsadresse und Steuerangaben der xperteer GmbH).
2. In der **Bedrock-Konsole** die Region **Europe (Frankfurt) – `eu-central-1`** wählen und unter „Model access“ den Zugriff auf das gewünschte Claude-Modell anfordern (für Anthropic-Modelle ist ein kurzer Anwendungsfall-Fragebogen nötig). Ohne diese Freischaltung antwortet Bedrock mit 403.
3. Unter „Cross-region inference“ das **EU-Inferenzprofil** des Modells heraussuchen. Seine Kennung beginnt mit `eu.anthropic.` – genau diese Kennung ist später die „Modellkennung“. (Die konkreten Kennungen ändern sich mit neuen Modellversionen; die Anwendung gibt deshalb keine vor.)
4. In **IAM** einen eigenen Benutzer nur für den ServiceDesk anlegen (kein Konsolenzugang) und ihm eine Richtlinie geben, die **ausschließlich** `bedrock:InvokeModel` auf dieses Inferenzprofil erlaubt. Für Inferenzprofile verlangt AWS die Berechtigung auf das Profil **und** auf das zugrunde liegende Modell in den Regionen, in die das Profil verteilt; Muster:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Action": "bedrock:InvokeModel",
         "Resource": [
           "arn:aws:bedrock:eu-central-1:<KONTO-ID>:inference-profile/<PROFIL-KENNUNG>",
           "arn:aws:bedrock:eu-*::foundation-model/<MODELL-KENNUNG-OHNE-eu.>"
         ]
       }
     ]
   }
   ```

   Die genaue Form der ARNs steht in der AWS-Dokumentation („Cross-region inference“ → „Prerequisites“); bitte dort gegenprüfen. Streaming (`InvokeModelWithResponseStream`) und alle übrigen Bedrock-Aktionen braucht der ServiceDesk nicht.
5. Für den Benutzer einen **Zugriffsschlüssel** erzeugen (Typ „Application running outside AWS“). Zugriffsschlüssel-ID und geheimen Zugriffsschlüssel sofort kopieren – AWS zeigt den geheimen Teil nur einmal.
6. Im ServiceDesk unter „Verwaltung“ → „KI“ → „Sprachmodell“: **Amazon Bedrock (EU)** wählen, Region `eu-central-1`, Inferenzprofil, beide Schlüssel eintragen, „Sprachmodell speichern“, dann **„Verbindung testen“**.

### 2.3 Variante B: Claude über die Anthropic API (USA)

1. In der **Anthropic Console** (console.anthropic.com) einen Arbeitsbereich für den ServiceDesk anlegen, dort einen **API-Schlüssel** erzeugen und ggf. ein Ausgabenlimit setzen.
2. Im ServiceDesk **Anthropic API (USA)** wählen. Die Modellkennung ist mit `claude-sonnet-5-5` vorbelegt; ebenso möglich sind z. B. `claude-haiku-5-5` (günstiger, schneller) oder `claude-opus-5-5`. Schlüssel eintragen, speichern, **„Verbindung testen“**.

### 2.4 Azure OpenAI: Embeddings und – Variante C – das Sprachmodell (EU)

Eine Azure-OpenAI-Ressource mit **zwei Bereitstellungen** (Deployments) ist der vorgesehene Aufbau: eine für die Embeddings (immer nötig, sobald die Wissenssuche genutzt wird) und – für Variante C – eine für das Chat-Modell. Endpunkt und Schlüssel gelten für beide; im ServiceDesk gibt es dafür **einen** Abschnitt „Azure OpenAI“.

1. Im Azure-Portal (oder per Azure CLI, siehe unten) eine Ressource **„Azure OpenAI“** anlegen – Region in der EU, z. B. **Sweden Central** oder **Germany West Central**. Vorher in der Modellliste der Region prüfen, welche Modelle dort als „Data Zone Standard“ angeboten werden; das Angebot unterscheidet sich je Region und ändert sich laufend.
2. In Azure AI Foundry zwei **Bereitstellungen** anlegen, beide vom Bereitstellungstyp **„Data Zone Standard“ (EU)** – **nicht** „Global Standard“, der Anfragen weltweit verarbeiten kann:
   - **Embeddings:** Modell **`text-embedding-3-small`** (Name der Bereitstellung, Vorgabe im ServiceDesk: `text-embedding-3-small`). Wo „Data Zone Standard“ für dieses Modell nicht angeboten wird, ist „Standard“ (regional, Verarbeitung nur in der Region der Ressource) ebenso geeignet.
   - **Chat (nur Variante C):** ein aktuelles **GPT-Chatmodell**, das Funktionsaufrufe („function calling“/„tools“) unterstützt – das tun die aktuellen GPT-Chatmodelle. Welche Modellfamilien und Versionen in der Region als „Data Zone Standard“ verfügbar sind, steht in der Modellliste der Region (Portal bzw. `az cognitiveservices model list -l <region>`); der ServiceDesk gibt bewusst keines vor. Den Namen der Bereitstellung merken, z. B. `gpt-chat-eu`. Hinweise zur Wahl: Reasoning-Modelle denken vor der Antwort (mehr Token, längere Antwortzeit – ggf. `AI_TIMEOUT_SECONDS` erhöhen); für Analyse und Entwürfe genügt in der Regel ein schnelles Chatmodell ohne Reasoning.
   - Die **Kapazität** (Token je Minute) der Bereitstellungen so wählen, dass Analyse-Spitzen (z. B. viele E-Mails auf einmal) nicht dauerhaft gedrosselt werden; Drosselung (429) wiederholt der ServiceDesk nach `Retry-After`.
3. Unter „Schlüssel und Endpunkt“ den **Endpunkt** (`https://<ressource>.openai.azure.com`) und einen **Schlüssel** kopieren. Der ServiceDesk nimmt nur `https://<ressource>.openai.azure.com` und `https://<ressource>.cognitiveservices.azure.com` an; aus dem Portal kopierte Varianten mit `/openai` oder `/openai/v1` am Ende kürzt er selbst. Ein regionaler Endpunkt (`https://<region>.api.cognitive.microsoft.com`) wird abgelehnt – die Ressource braucht eine eigene Subdomain (beim Anlegen im Portal automatisch, per CLI `--custom-domain`).
4. Im ServiceDesk unter „Verwaltung“ → „KI“ → **„Azure OpenAI“**: Endpunkt, API-Schlüssel, **Chat-Deployment** (nur für Variante C), **Embedding-Deployment** und API-Version (nur für die Embeddings; vorbelegt: `2024-10-21`, eine allgemein verfügbare Version der Azure-OpenAI-API) eintragen, „Azure OpenAI speichern“, dann **„Embeddings testen“** – der Test meldet „Embedding mit 1536 Dimensionen erhalten“.
5. Variante C: oben unter „Sprachmodell“ **„Azure OpenAI (EU-Datenzone)“** wählen, „Sprachmodell speichern“, **„Verbindung testen“** – der Test nennt Endpunkt und Chat-Deployment und die Antwort des Modells.

Chat- und Embedding-Deployment müssen verschiedene Bereitstellungen sein (Preise und Kostenübersicht unterscheiden Modelle nach Anbieter und Name).

**Technik.** Das Sprachmodell wird über die **v1-API** von Azure OpenAI aufgerufen (`POST <Endpunkt>/openai/v1/chat/completions`, `model` = Name des Chat-Deployments, Schlüssel im Header `api-key`, ohne `api-version`) – mit dem offiziellen `openai`-SDK, wie es für die v1-API vorgesehen ist. Die v1-API nimmt neue Modelle und Parameter ohne Wechsel der API-Version an. Die Embeddings laufen unverändert über den Pfad mit Deployment und `api-version`. Die strukturierte Antwort kommt über eine **erzwungene Funktion** (`tools` + `tool_choice` mit dem Namen der Funktion) – dasselbe Muster wie der erzwungene Werkzeugaufruf bei Claude, mit demselben JSON-Schema. Bewusst ohne strikten Modus (`strict`/Structured Outputs): Er verlangt, dass jedes Feld Pflicht ist, und kennt manche Schlüsselwörter der Schemata nicht, sodass Azure die Anfrage ablehnen würde. Maßgeblich ist ohnehin die **Zod-Prüfung** im ServiceDesk. Die Längengrenze wird als `max_completion_tokens` gesendet, mit einem Zuschlag von 4 096 Token, weil Reasoning-Modelle ihre internen Denk-Token mitzählen.

**Inhaltsfilter.** Azure OpenAI prüft Anfragen und Antworten mit einem Inhaltsfilter (Hass, sexuelle Inhalte, Gewalt, Selbstverletzung; je nach Konfiguration auch „Prompt Shields“ gegen Jailbreak-Versuche). Schlägt er an, antwortet Azure mit HTTP 400 (`content_filter`) bzw. hält die Antwort zurück (`finish_reason: content_filter`). Der ServiceDesk meldet dann z. B. „Azure OpenAI hat die Anfrage durch den Inhaltsfilter abgelehnt (Gewalt) …“ in der Analyse bzw. im Copilot; eine zurückgehaltene Antwort wird mit ihren Token protokolliert (sie ist abgerechnet). Ein Ticket mit einem Prompt-Injection-Versuch kann so am Filter scheitern – das ist gewollt; die Analyse steht dann als fehlgeschlagen im Panel. Filterstufen lassen sich in Azure AI Foundry je Bereitstellung anpassen (Abschwächen einzelner Kategorien kann eine Genehmigung von Microsoft erfordern).

**Azure CLI** – Ressource und beide Bereitstellungen auf einen Blick. Modellnamen, Versionen und Kapazitäten sind **Platzhalter**: vorher mit `az cognitiveservices model list -l <region>` prüfen, was die Region als `DataZoneStandard` anbietet.

```bash
RG=rg-servicedesk-ki
LOC=swedencentral            # oder germanywestcentral
NAME=sd-openai-eu            # ergibt den Endpunkt https://sd-openai-eu.openai.azure.com

az group create -n "$RG" -l "$LOC"
az cognitiveservices account create -g "$RG" -n "$NAME" -l "$LOC" \
  --kind OpenAI --sku S0 --custom-domain "$NAME"

# Welche Modelle/Versionen gibt es in der Region (und mit welchem SKU-Namen, hier DataZoneStandard)?
az cognitiveservices model list -l "$LOC" -o table

# Embeddings (Name der Bereitstellung = Vorgabe im ServiceDesk)
az cognitiveservices account deployment create -g "$RG" -n "$NAME" \
  --deployment-name text-embedding-3-small \
  --model-format OpenAI --model-name text-embedding-3-small --model-version "<VERSION>" \
  --sku-name DataZoneStandard --sku-capacity "<KAPAZITÄT>"

# Chat-Modell für Variante C (Modell und Version aus der Liste oben)
az cognitiveservices account deployment create -g "$RG" -n "$NAME" \
  --deployment-name gpt-chat-eu \
  --model-format OpenAI --model-name "<CHAT-MODELL>" --model-version "<VERSION>" \
  --sku-name DataZoneStandard --sku-capacity "<KAPAZITÄT>"

# Endpunkt und Schlüssel für „Verwaltung“ → „KI“ → „Azure OpenAI“
az cognitiveservices account show -g "$RG" -n "$NAME" --query properties.endpoint -o tsv
az cognitiveservices account keys list -g "$RG" -n "$NAME" --query key1 -o tsv
```

`--sku-capacity` gibt die Kapazität in Einheiten von 1 000 Token je Minute an; die zulässigen Werte hängen vom Kontingent des Abonnements ab. Den Schlüssel nicht in Skripten oder Tickets ablegen, sondern direkt in die Verwaltung übernehmen; nach einem Wechsel (`az cognitiveservices account keys regenerate`) dort ersetzen.

> **Die Dimension ist festgelegt.** Die Datenbankspalte ist `vector(1536)` – passend zu `text-embedding-3-small`. Ein Modell mit anderer Dimension (z. B. `text-embedding-3-large` mit 3072) erfordert eine neue Migration; der Verbindungstest und der Worker lehnen abweichende Embeddings mit klarer Meldung ab. Wechselt die Bereitstellung, verwirft der ServiceDesk alle Vektoren und baut den Index neu auf (Vektoren verschiedener Modelle sind nicht vergleichbar).

### 2.5 Preise, Budget, Einschalten

1. **Preise** je Modell eintragen (Abschnitt „Preise“, je 1 Mio. Eingabe- und Ausgabe-Token, Werte aus dem Vertrag bzw. der Preisliste des Anbieters). Eine eingebaute Preisliste gibt es bewusst nicht. Ohne Preis werden Aufrufe als „Kosten unbekannt“ geführt **und zählen nicht gegen das Monatsbudget** – solange für ein eingerichtetes Modell der Preis fehlt, warnt die Seite oben im Abschnitt „Schalter und Budget“ davor. Bei Azure OpenAI steht jede Bereitstellung als eigenes Modell in der Liste (Name des Deployments); der Preis richtet sich nach dem Modell **und** dem Bereitstellungstyp – „Data Zone Standard“ ist in der Azure-Preisliste in der Regel etwas teurer als „Global Standard“. Bei Reasoning-Modellen zählen die Denk-Token als Ausgabe-Token (so meldet sie Azure, so stehen sie in der Kostenübersicht).
2. Optional ein **Monatsbudget** und die Währung (EUR oder USD) festlegen.
3. **„KI einschalten“**. Ab jetzt werden neue Tickets analysiert (abschaltbar über „Automatik ausschalten“), und der Worker baut den Suchindex auf (jede Minute bis zu 128 Einträge; „Index neu aufbauen“ merkt alles erneut vor).
4. Kunden, deren Daten nicht an KI-Anbieter gehen dürfen, auf der **Kundenseite unter „KI-Verarbeitung“** ausschließen (nur Administratoren).

## 3. Funktionen

### 3.1 Ticket-Analyse

```
neues Ticket ── Outbox ticket.created ──► Worker: KI an, Automatik an, Kunde zugelassen, Budget frei?
                                            └─ ja ──► Analyse vormerken (Version 1, AUTO)
„Analyse ausführen“ / „Analyse erneut ausführen“ ──► API merkt Version n+1 vor (MANUAL)
Analyse-Schleife im Worker (alle 3 s, höchstens 2 gleichzeitig, neben der Job-Queue)
   1. Embedding des Tickets sicherstellen
   2. Kontext suchen: bis zu 3 gelöste/geschlossene Tickets DESSELBEN Kunden + bis zu 3 freigegebene
      Wissensartikel (allgemein oder dieses Kunden) – hybride Suche
   3. Prompt: Systemregeln + Kategorienliste + Kontext + Ticket, alles als JSON-Daten in Blöcken mit zufälliger Kennung
   4. Sprachmodell mit erzwungenem Werkzeugaufruf „ticket_analyse“ (JSON-Schema aus Zod; Azure OpenAI: erzwungene Funktion)
   5. Zod-Prüfung; Kategorie- und Quellenverweise gegen das Angebotene prüfen; speichern (TicketAnalysis)
```

Das Panel „KI-Analyse“ in der rechten Spalte zeigt das Ergebnis mit Begründungen und Quellen (Links auf die Tickets und Artikel). Übernehmen:

- **„Kategorie übernehmen“ / „Priorität übernehmen“** ändern das Ticket über `updateTicket` – mit allen Regeln einer Änderung von Hand (SLA-Neuberechnung bei der Priorität usw.). Im Audit-Log und im Verlauf steht die Änderung als Aktion des Mitarbeiters mit dem Vermerk „aus KI-Vorschlag übernommen“.
- **„Rückfragen in Antwort übernehmen“** fügt die Rückfragen als **Entwurf** in eine öffentliche Antwort ein. Gesendet wird nichts – der Mitarbeiter prüft, ändert und sendet selbst.
- **Rückmeldung** (hilfreich / nicht hilfreich) je Benutzer – Grundlage für die spätere Auswertung des KI-Nutzens, ebenso wie die vermerkten Übernahmen (`TicketAnalysis.appliedFields`).

Analysiert wird nicht, solange die KI ausgeschaltet ist, das Budget erreicht ist oder der Kunde ausgeschlossen ist – das Panel nennt dann den Grund. Ein Fehler des Anbieters (nicht erreichbar, Zeitüberschreitung, ungültige Antwort) ergibt eine fehlgeschlagene Analyse mit Meldung; Ticketanlage, E-Mail-Eingang und Outbox laufen davon unberührt weiter.

### 3.2 Wissen und hybride Suche

- **Wissensartikel** (Navigation „Wissen“, `G W`): Titel, Text, Schlagwörter, Status **Entwurf / Freigegeben / Veraltet**, gültig für alle Kunden oder für einen Kunden. Allgemeine Artikel anlegen oder einen Artikel allgemein machen dürfen nur Benutzer mit Zugriff auf alle Kunden. In Ähnlichkeitssuche und Analyse zählen nur freigegebene Artikel.
- **„Wissensartikel-Entwurf mit KI“** (Ticket → „Weitere Aktionen“): Das Sprachmodell schreibt aus Betreff und öffentlichen Nachrichten einen allgemein formulierten Artikel (ohne Namen, Adressen, Kennwörter). Er wird ausschließlich als **Entwurf für den Kunden des Tickets** gespeichert; freigeben und allgemein machen kann nur ein Mitarbeiter.
- **„Ähnliche Tickets & Wissen“** (Ticketansicht): bis zu 5 Treffer aus Tickets und freigegebenen Artikeln, mit Ausschnitt und Link. Grundlage ist das Ticket selbst – Volltext über Betreff und Anfrage, dazu sein gespeichertes Embedding. **Ein Seitenaufruf ruft nie einen KI-Anbieter auf.**
- **Globale Suche** (`Strg+K`): findet zusätzlich Wissensartikel; der Schalter **„Semantisch“** ergänzt die Vektorsuche. Dafür geht die **Suchanfrage selbst** an Azure OpenAI (erst nach einer kurzen Tipppause, mindestens 3 Zeichen).

Hybride Suche: Volltext-Rang und Vektor-Rang (Kosinus-Abstand, Treffer mit Abstand über 0,65 gelten als unähnlich) werden mit **Reciprocal Rank Fusion** (k = 60) zusammengeführt (`src/modules/search/hybrid.ts`). Beide Abfragen tragen denselben Berechtigungsfilter im SQL.

### 3.3 Copilot: Antwortentwurf und Umschreiben

```
„Entwurf mit KI“ (Werkzeugleiste der öffentlichen Antwort oder Panel „KI-Analyse“)
   Optionen: Ton (sachlich · freundlich · kurz), Sprache (automatisch = Sprache der jüngsten Kundennachricht · Deutsch · Englisch),
             Anweisung (optional, z. B. „Lösung über Benutzer entsperren erklären“)
   ──► POST /tickets/:id/copilot/draft (Webprozess, antwortet nach dem Aufruf)
        1. Zulässigkeit: Hauptschalter, KI-Regel des Kunden, Budget (Gateway) – sonst 409, kein Aufruf
        2. Ratenbegrenzung (20 Entwürfe je Benutzer in 10 Minuten) und je Benutzer eine Anfrage zur Zeit
        3. Kontext: öffentlicher Verlauf DIESES Tickets, die jüngste erfolgreiche Analyse (Zusammenfassung, Rückfragen,
           mögliche Ursachen), bis zu 3 gelöste Tickets DESSELBEN Kunden + 3 freigegebene Artikel (dieselbe Suche wie die Analyse)
        4. Prompt mit Daten in Blöcken mit zufälliger Kennung; die Anweisung des Mitarbeiters in einem eigenen Block
        5. Sprachmodell mit erzwungenem Werkzeugaufruf „antwort_entwurf“ → Zod → Quellen gegen das Angebotene prüfen → HTML bereinigen
   ──► Entwurf in den Editor: ein leerer Editor wird gefüllt, vorhandener Text erst nach Rückfrage ersetzt
        (sonst bleibt er stehen, und der Entwurf lässt sich unter dem Text einfügen)
```

- **Ergebnis** (`draftHtml`, `usedSources [{type, id, title}]`, `confidence`, `openQuestions`): Der Entwurf ist einfaches HTML – nur Absätze, Listen und Hervorhebungen; **Links, Bilder und Attribute entfernt** der Server (ein manipuliertes Ticket könnte sonst eine fremde Adresse in die Antwort bringen). Quellen, die nicht angeboten wurden oder nicht zur Art passen, entfallen; Titel stammen aus der Datenbank. Unter dem Editor steht **„Grundlage: Artikel „…“, Ticket #…“** mit Links, darunter **„Vor dem Senden prüfen“** (offene Punkte für den Mitarbeiter, deutsch) und die Rückmeldung **👍/👎** (`AiFeedback`, je Benutzer und Entwurf eine).
- **Nie gesendet:** Der Entwurf landet ausschließlich im Editor. Er wird nicht gespeichert – `AiDraft` hält nur fest, dass es ihn gab (Ticket, Benutzer, Ton, Sprache, ob mit Anweisung, Modell, Aufruf, Quellen, Sicherheit, Zahl der offenen Punkte), für Rückmeldung und Auswertung. Gesendet wird erst, wenn der Mitarbeiter die Antwort selbst abschickt – mit der Signatur, die der Versand anfügt (der Entwurf enthält bewusst keine Grußformel und keine Signatur).
- **Sprache:** „automatisch“ nimmt die vermutete Sprache der jüngsten Kundennachricht (ohne sie die Anfrage), sonst die Sprache des Ansprechpartners bzw. Kunden ([MAIL.md](MAIL.md), Abschnitt 6.10); die Auswahl zeigt, was „automatisch“ wählen würde.
- **„Umschreiben“** (Menü in der Werkzeugleiste): markierten Text **kürzer**, **freundlicher**, **formeller** oder **ins Englische** – `POST /tickets/:id/copilot/rewrite`, erzwungener Werkzeugaufruf „text_umschreiben“, ersetzt nur die Markierung (reiner Text). 40 Umformulierungen je Benutzer in 10 Minuten.
- **Antwortentwürfe vorab** (Verwaltung → KI, Standard **aus**): Der Worker (Job `ai.prepare-drafts`, jede Minute, höchstens 3 Entwürfe je Lauf) erstellt zu jeder neuen Kundennachricht – jüngste öffentliche Nachricht eines Tickets, das weder gelöst noch geschlossen ist, aus den letzten 3 Tagen – denselben Entwurf wie „Entwurf mit KI“ (Ton sachlich, Sprache automatisch). Je Nachricht genau ein Versuch (`AiDraft.forCommentId` eindeutig), auch bei Fehlern; ist die KI für den Kunden ausgeschlossen, wird nur vermerkt, dass nichts erstellt wurde, ohne Aufruf. Öffnet ein Mitarbeiter das Ticket, steht unter dem Editor **„KI-Entwurf liegt bereit“** mit Grundlage, offenen Punkten und **„Entwurf einfügen“** – gesendet wird weiterhin nur durch den Mitarbeiter. Antwortet jemand oder wird der Entwurf eingefügt bzw. verworfen, ist er nicht mehr bereit. Bis dahin ist sein Text in `AiDraft.draftHtml` gespeichert, danach wird er gelöscht. Kosten: ein Aufruf des Sprachmodells je Kundennachricht – auch für Nachrichten, die niemand mit dem Entwurf beantwortet.
- **Nur für öffentliche Antworten:** In internen Notizen gibt es weder Entwurf noch Umschreiben – ihr Text ginge sonst an den Anbieter.
- **Gesperrt** (Schaltfläche ausgegraut, Grund als Hinweis): KI ausgeschaltet (dann erscheint der Copilot gar nicht), Kunde ausgeschlossen, Budget erreicht, nicht eingerichtet, geschlossenes Ticket oder ohne Schreibrecht. Fehler des Anbieters erscheinen im Optionsfenster.

## 4. Was an die Anbieter geht – und was nicht

| Anlass | Ziel | Übermittelt | Nie übermittelt |
|---|---|---|---|
| Ticket-Analyse | Sprachmodell | Betreff, Eingangskanal, Anlagezeitpunkt; öffentliche Nachrichten (Anfrage, Kundennachrichten, öffentliche Antworten) – bereinigt, max. 12 000 Zeichen; Liste der Kategorien (ID, Name); Kontext: Anfrage und letzte Antwort von bis zu 3 gelösten Tickets **desselben Kunden** und Auszüge freigegebener Wissensartikel | interne Notizen, Anhänge (auch nicht ihr Inhalt), Name und Daten des Kunden und der Ansprechpartner aus den Stammdaten, Zeiten, Verträge, Inhalte anderer Kunden |
| Wissensentwurf | Sprachmodell | Betreff und öffentliche Nachrichten des Tickets (bereinigt) | wie oben |
| Copilot: Entwurf | Sprachmodell | Betreff und öffentliche Nachrichten des Tickets (bereinigt, max. 12 000 Zeichen); Zusammenfassung, Rückfragen und Ursachen der jüngsten Analyse; Kontext wie bei der Analyse (derselbe Kunde, freigegebene Artikel); die Anweisung des Mitarbeiters (max. 500 Zeichen) | wie bei der Analyse – auch keine Signatur und kein Name des Mitarbeiters |
| Copilot: Umschreiben | Sprachmodell | der markierte Text aus dem Editor (max. 8 000 Zeichen) | alles andere aus dem Ticket |
| Suchindex | Azure OpenAI | je Ticket: Betreff und öffentliche Nachrichten (bereinigt, max. 6 000 Zeichen); je Wissensartikel: Titel, Schlagwörter, Text | interne Notizen, Anhänge, Tickets im Papierkorb, alles von Kunden mit „KI-Verarbeitung ausgeschaltet“ |
| Semantische Suche | Azure OpenAI | der eingegebene Suchtext | – |
| Verbindungstest | Sprachmodell bzw. Azure OpenAI (Embeddings) | feste Testzeichenkette („Antworte nur mit dem Wort OK.“ bzw. „Verbindungstest“) | Kundendaten |

**Bereinigung** (`src/modules/ai/minimize.ts`): Zitierte Vorgänger-E-Mails (Outlook-, Gmail- und Apple-Mail-Kopfzeilen, „-----Ursprüngliche Nachricht-----“, Zeilen mit „>“) und Signaturen nach „-- “ werden entfernt; Werte hinter „Passwort:“, „Kennwort:“, „PIN“, „API-Key“, „Token“ u. Ä. werden durch „[entfernt]“ ersetzt; Steuerzeichen entfallen; die Länge ist begrenzt. Das ist eine Heuristik – sie ersetzt nicht die KI-Regel je Kunde.

**Interne Notizen** werden bewusst nie übermittelt: Dort stehen erfahrungsgemäß Zugangswege und Kennwörter. Der Preis: Steht die Lösung eines Tickets nur in einer internen Notiz, kennt der Kontext der Analyse sie nicht – die Lösung gehört dann in eine öffentliche Antwort oder einen Wissensartikel.

### 4.1 Kundentrennung

| Verwendung | Regel |
|---|---|
| Kontext an das Sprachmodell (Analyse) | **nur Tickets desselben Kunden** (gelöst/geschlossen) und **freigegebene Artikel**, die allgemein oder diesem Kunden zugeordnet sind – unabhängig davon, wer die Analyse auslöst. Doppelt abgesichert: im SQL-Filter der Suche und beim Laden der Inhalte |
| „Ähnliche Tickets & Wissen“, globale Suche | alle Tickets und Artikel **im Kundenumfang des Benutzers** (Benutzer mit eingeschränktem Kundenumfang sehen nie Tickets oder kundenbezogene Artikel anderer Kunden; Treffer anderer Kunden sind mit „anderer Kunde: …“ gekennzeichnet) |
| Quellen einer Analyse | nur Tickets desselben Kunden und Artikel, die für dessen Tickets sichtbar sind – wer das Ticket sehen darf, darf auch die Quellen sehen |

### 4.2 KI-Regel je Kunde

`Organization.aiProcessing`: **erlaubt** (Standard) oder **ausgeschaltet**. Ausgeschaltet heißt: **kein Inhalt dieses Kunden geht an einen KI-Anbieter** – weder an das Sprachmodell noch an Azure OpenAI. Durchgesetzt

- im Gateway vor jedem Aufruf (`assertAvailable`, `src/modules/ai/policy.ts`),
- im Worker für den Suchindex (Einträge des Kunden werden übersprungen und ihr Embedding entfernt),
- in der Datenbank: Der Trigger `SearchDocument_embedding_guard` verhindert ein Embedding für Einträge solcher Kunden; der Trigger `Organization_ai_policy` entfernt beim Umschalten auf „ausgeschaltet“ sofort alle Embeddings des Kunden und merkt beim Zurückschalten seine Einträge zur Neuberechnung vor.

Tickets solcher Kunden bleiben über die Volltextsuche auffindbar; das Analyse-Panel nennt den Grund. Ändern dürfen die Regel nur Administratoren (Kundenseite → „KI-Verarbeitung“); jede Änderung steht im Audit-Log (`organization.ai_policy`). Grenzfall: Läuft im Moment des Umschaltens gerade ein Aufruf mit Inhalten dieses Kunden, wird er noch beendet; sein Ergebnis wird für den Suchindex verworfen (der Trigger lehnt es ab).

### 4.3 Schutz gegen Prompt-Injection

Inhalte aus Tickets und E-Mails sind nicht vertrauenswürdig. Deshalb (`src/modules/ai/prompt.ts`):

- Sie stehen nie im Systemprompt, sondern ausschließlich als **JSON-Daten** in Blöcken wie `<ticket_daten_3f9a…>` mit einer **zufälligen Kennung je Aufruf**; `<` und `>` im Inhalt sind als `<`/`>` maskiert – kein Inhalt kann einen Block beenden.
- Der Systemprompt erklärt dem Modell, dass diese Blöcke Daten sind, Anweisungen darin nie befolgt werden und nur das Werkzeug geantwortet wird.
- Die Antwort kommt über einen **erzwungenen Werkzeugaufruf** (bei Azure OpenAI: erzwungene Funktion) und wird mit **Zod** geprüft; was nicht passt, ergibt eine fehlgeschlagene Analyse. Kategorien und Quellen, die dem Modell nicht angeboten wurden, werden verworfen.
- Aus der Antwort wird **nichts ausgeführt** – kein SQL, kein Code, keine Aktion. Sie ist Text und Auswahl aus vorgegebenen Werten, die ein Mensch übernimmt.

## 5. Kosten und Budget

Jeder Aufruf steht in `AiCall`: Anbieter, Modell, Zweck, Kunde, Ticket, auslösender Benutzer, Eingabe- und Ausgabe-Token, Dauer, Status, Fehlermeldung, Kosten – **ohne Prompt und Antwort**. Die Kosten ergeben sich aus den hinterlegten Preisen (Zehntausendstel der Währung je 1 Mio. Token; gespeichert in Millionstel der Währung). Ohne Preis: „unbekannt“ (nie 0).

- **Kostenübersicht** (Verwaltung → KI): je Monat Aufrufe, Token und Kosten, aufgeteilt nach Zweck (Ticket-Analyse, Wissensartikel-Entwurf, „Copilot: Antwortentwurf“, „Copilot: Umschreiben“, Suchindex, semantische Suche, Verbindungstest), Modell und den Kunden mit den meisten Kosten, dazu der Verlauf der letzten 12 Monate. Monate gelten in deutscher Zeit.
- **Monatsbudget** (optional): Erreichen die bekannten Kosten des laufenden Monats das Budget, **ruhen alle KI-Aufrufe** – automatische und manuelle Analysen, Wissensentwürfe, Copilot, Suchindex, semantische Suche (die Suche fällt auf Volltext zurück). Die Verwaltung zeigt einen Hinweis; das Analyse-Panel nennt den Grund. Der Aufruf, der das Budget überschreitet, wird noch zu Ende geführt. Kosten ohne Preis und Kosten in einer anderen Währung zählen nicht mit. Verbindungstests sind ausgenommen (feste Testzeichenkette, Bruchteile eines Cents).
- Die Anbieter rechnen selbst ab; maßgeblich ist deren Rechnung. Ein Ausgabenlimit beim Anbieter (AWS Budgets, Anthropic Console, Azure Cost Management) ist eine sinnvolle zweite Grenze. Bei Azure OpenAI erscheinen Sprachmodell und Embeddings auf derselben Azure-Rechnung (je Bereitstellung aufgeschlüsselt).

## 6. Betrieb

| Was | Wo | Verhalten |
|---|---|---|
| Analysen | Analyse-Schleife des Workers (alle 3 s, höchstens 2 gleichzeitig) | läuft neben der Job-Queue: ein langsamer Aufruf hält weder E-Mail-Versand noch andere Jobs auf. Analysen werden atomar übernommen (`FOR UPDATE SKIP LOCKED`) – mehrere Worker sind unkritisch |
| Suchindex | Job `ai.embeddings` (1 min, Datenbanksperre) | bis zu 8 × 16 vorgemerkte Einträge je Lauf, je Kunde ein Aufruf; unveränderter Text (SHA-256) wird nicht erneut übermittelt; bei Fehlern bleiben die Einträge vorgemerkt |
| Aufräumen | Job `housekeeping` (1 h) | Analysen, die nach einem Neustart des Workers hängen geblieben sind (übernommen und 15 Minuten nicht fertig, bzw. eine Stunde nicht übernommen), werden als fehlgeschlagen markiert |
| Zeitlimit | `AI_TIMEOUT_SECONDS` (Standard 90) | je Aufruf des Sprachmodells (alle drei Anbieter); Embeddings 30 s |
| Wiederholungen | SDKs der Anbieter | bei 408, 409, 429 und 5xx bis zu zweimal mit exponentiellem Backoff bzw. nach `Retry-After` (`retry-after-ms`, `retry-after`; bis 60 s); danach eine deutsche Fehlermeldung. Abgelehnte Anfragen (400, z. B. Inhaltsfilter von Azure) werden nicht wiederholt |

Fehlermeldungen der Anbieter erscheinen übersetzt in der Analyse, im Verbindungstest und in `AiCall.errorMessage` – z. B. „Amazon Bedrock verweigert den Zugriff (403): Fehlt dem IAM-Benutzer die Berechtigung bedrock:InvokeModel …“, „Azure OpenAI kennt das Deployment nicht (404)“ oder „Azure OpenAI hat die Anfrage durch den Inhaltsfilter abgelehnt (…)“. Im Log des Workers stehen nur Anbieter, Modell, Zweck und Meldung.

Zugangsdaten liegen verschlüsselt in `AiSettings` (AES-256-GCM, `SETTINGS_ENCRYPTION_KEY`, je Feld eigener Verwendungszweck) und werden erst unmittelbar vor einem Aufruf entschlüsselt. Die API liefert nur „hinterlegt, endet auf …“; das Audit-Log vermerkt nur „hinterlegt/ersetzt/entfernt“. Wird auf einem anderen Host wiederhergestellt, sind die Schlüssel – wie der Lexware-Schlüssel – neu einzugeben oder `SETTINGS_ENCRYPTION_KEY` mitzunehmen.

Umgebungsvariablen: `AI_TIMEOUT_SECONDS`; nur für Tests `AI_ANTHROPIC_BASE_URL` und `AI_BEDROCK_BASE_URL` (in Produktion nur `https://`). Alles Weitere stellen Administratoren in der Oberfläche ein.

## 7. Datenmodell

| Tabelle / Feld | Inhalt |
|---|---|
| `AiSettings` | genau eine Zeile: Hauptschalter, Automatik, Anbieter des Sprachmodells (`BEDROCK`, `ANTHROPIC`, `AZURE_OPENAI`), Region, Modellkennungen, verschlüsselte Zugangsdaten (mit letzten vier Zeichen), Azure-Endpunkt und -Schlüssel (für Embeddings und Chat), Embedding-Deployment, Chat-Deployment (`azureChatDeployment`), API-Version, Währung, Monatsbudget |
| `AiModelPrice` | Preise je Anbieter und Modell |
| `AiCall` | jeder Aufruf ohne Inhalte; Kunde und Ticket ohne Fremdschlüssel (die Kostenübersicht stimmt auch nach dem endgültigen Löschen eines Tickets) |
| `TicketAnalysis` | je Lauf eine Version: Status, Auslöser, Modell, geprüftes Ergebnis (JSON), Quellen, Fehler, übernommene Vorschläge |
| `AiFeedback` | Rückmeldung je Analyse **oder** Copilot-Entwurf und Benutzer (CHECK: genau eines von beiden) |
| `AiDraft` | je Copilot-Entwurf: Ticket, Benutzer, Ton, Sprache, mit Anweisung ja/nein, Anbieter, Modell, Aufruf, verwendete Quellen, Sicherheit, Zahl der offenen Punkte – **ohne den Text** |
| `KnowledgeArticle` | Wissensartikel (Nummer, Titel, bereinigtes HTML und Text, Status, Kunde oder allgemein, Schlagwörter, Autor, Ursprungsticket, KI-Entwurf ja/nein) |
| `Organization.aiProcessing` | KI-Regel je Kunde (`ALLOWED`, `DISABLED`) |
| `SearchDocument.embedding` | `vector(1536)` mit HNSW-Index (Kosinus); dazu `embeddingModel`, `embeddingHash`, `embeddedAt`, `embeddingDirty`; neuer Quelltyp `KNOWLEDGE_ARTICLE` |

Migration: `20261017090000_ai_core` (mit `CREATE EXTENSION IF NOT EXISTS vector`, HNSW-Index, CHECK-Constraints und den beiden Datenschutz-Triggern); Copilot: `20261025090000_copilot_sprachen` (`AiDraft`, `AiFeedback.draftId`, Zwecke `COPILOT_DRAFT` und `COPILOT_REWRITE`); Azure OpenAI als Sprachmodell: `20261026090000_azure_openai` (Spalte `azureChatDeployment`, CHECK `AiSettings_llm_provider` um `AZURE_OPENAI` erweitert). Beim endgültigen Löschen eines Tickets entfallen seine Analysen; Wissensartikel verlieren nur den Verweis auf das Ursprungsticket.

## 8. Datenschutz (DSGVO)

- **Auftragsverarbeitung**: Mit jedem eingesetzten Anbieter ist ein Vertrag zur Auftragsverarbeitung nötig – bei AWS das „AWS GDPR Data Processing Addendum“ (Teil der AWS-Dienstbedingungen), bei Microsoft das „Microsoft Products and Services Data Protection Addendum“, bei Anthropic das Data Processing Addendum der kommerziellen Bedingungen. Abschluss bzw. Geltung vor dem Einschalten prüfen und dokumentieren.
- **Vergleich der Varianten** (Stand der Dokumentation der Anbieter bei Erstellung; vor dem Einsatz gegen die aktuellen Bedingungen prüfen):

  | | Variante A: Amazon Bedrock (EU) | Variante B: Anthropic API (USA) | Variante C: Azure OpenAI (EU-Datenzone) |
  |---|---|---|---|
  | Modell | Claude | Claude | GPT-Chatmodell nach Wahl |
  | Ort der Verarbeitung | EU-Regionen des EU-Inferenzprofils | USA | Rechenzentren in EU-Mitgliedstaaten („Data Zone Standard“ EU); gespeicherte Daten (z. B. zur Missbrauchsüberwachung) in der Azure-Geografie der Ressource |
  | Drittlandtransfer | nein (Anbieter ist US-Konzern, siehe unten) | **ja** – Rechtsgrundlage und Transfer-Folgenabschätzung nötig | nein (Anbieter ist US-Konzern, siehe unten) |
  | Auftragsverarbeitung | AWS GDPR Data Processing Addendum | Data Processing Addendum der kommerziellen Bedingungen | Microsoft Products and Services Data Protection Addendum |
  | Training mit Eingaben | nach Angaben von AWS nein | nach Angaben von Anthropic nein (kommerzielle API) | nach Angaben von Microsoft nein |
  | Speicherung beim Anbieter | nach Angaben von AWS keine Speicherung von Prompts und Antworten | befristet nach den Bedingungen von Anthropic | befristet zur Missbrauchsüberwachung möglich (Ausnahme beantragbar) |
  | Inhaltsfilter | – (Modellrichtlinien) | – (Modellrichtlinien) | ja, konfigurierbar; kann Tickets ablehnen (Abschnitt 2.4) |
  | Ein Vertrag für Sprachmodell und Embeddings | nein (Embeddings über Azure) | nein (Embeddings über Azure) | **ja** |

- **Drittlandtransfer**: Variante B (Anthropic API) verarbeitet in den USA. Dafür braucht es eine Rechtsgrundlage (z. B. Standardvertragsklauseln bzw. EU-US Data Privacy Framework) und eine Transfer-Folgenabschätzung; im Zweifel Variante A verwenden. Auch bei AWS und Microsoft sind die Unternehmen US-Konzerne – Region und Bereitstellungstyp bestimmen den Ort der Verarbeitung, nicht den Sitz des Anbieters.
- **Speicherung beim Anbieter, Training**: Nach Angaben der Anbieter werden Eingaben und Ausgaben über Bedrock, die kommerzielle Anthropic API bzw. Azure OpenAI nicht zum Training verwendet; Azure OpenAI kann Anfragen zur Missbrauchsüberwachung vorübergehend speichern (Ausnahme beantragbar) – das gilt bei Variante C auch für die Prompts des Sprachmodells. Die aktuellen Bedingungen vor dem Einsatz prüfen – sie sind nicht Teil dieses Repositorys.
- **Kunden informieren / ausschließen**: Kunden, die einer Verarbeitung durch KI-Anbieter widersprechen oder deren Verträge sie ausschließen, auf „KI-Verarbeitung ausgeschaltet“ stellen. Das Verzeichnis der Verarbeitungstätigkeiten um „KI-gestützte Ersteinschätzung und Wissenssuche“ ergänzen (Zweck, Datenkategorien aus Abschnitt 4, Empfänger aus Abschnitt 1).
- **Datensparsamkeit**: Abschnitt 4 – keine internen Notizen, keine Anhänge, keine Stammdaten, bereinigte Texte, nur derselbe Kunde als Kontext.
- **Löschung**: Analysen werden mit ihrem Ticket gelöscht; Embeddings mit dem Suchindex des Tickets bzw. Artikels und sofort beim Ausschließen eines Kunden. `AiCall` enthält keine Inhalte.

## 9. Stand der Prüfung

Automatisiert getestet (Vitest, Playwright) – **ausschließlich gegen Nachbildungen** der drei Anbieter (`tests/support/fake-ai.ts`), über die echten SDKs, damit das Anfrageformat mitgeprüft wird (Anthropic: `x-api-key`, `anthropic-version`; Bedrock: Pfad `/model/<Profil>/invoke`, `anthropic_version: bedrock-2023-05-31`, AWS-Signatur V4 mit Zugriffsschlüssel und Region im Credential-Scope; Azure-Embeddings: Pfad mit Deployment, `api-version`, `api-key`, Base64-Embeddings; Azure-Sprachmodell: v1-Pfad `/openai/v1/chat/completions`, `api-key` ohne `Authorization`, ohne `api-version`, `model` = Chat-Deployment, erzwungene Funktion). Für Azure OpenAI als Sprachmodell zusätzlich: Analyse, Copilot-Entwurf, Umschreiben und Wissensentwurf über Azure, Token und Kosten in `AiCall`, Inhaltsfilter (400 `content_filter` und `finish_reason: content_filter`), 429 mit `Retry-After`, 404, 401, ungültiges JSON in den Funktionsargumenten, abgeschnittene Antwort und – im Browser – Umstellen in der Verwaltung mit Entwurf über Azure (`tests/integration/ai-azure-openai.test.ts`, `tests/e2e/copilot.spec.ts`). Geprüft sind u. a.: Analyse bei neuen Tickets, Zod-Prüfung, Prompt-Injection, Übernehmen mit Audit, Rückmeldungen, Wiederholung bei 429, Fehler des Anbieters, Hauptschalter, Budget, Kunde ausgeschlossen (null Aufrufe, Datenbank-Trigger), Kundentrennung im Kontext und in der Suche, Aufbau und Aktualisierung des Suchindex, Kostenübersicht, Zugangsdaten nie in Antworten oder im Audit-Log; für den Copilot: Datenblöcke im Prompt, keine internen Notizen und keine fremden Kunden im Kontext, Sperren (aus, Budget, Kunde ausgeschlossen – null Aufrufe), Zod-Prüfung und Bereinigung des Entwurfs, nur angebotene Quellen, Ratenbegrenzung, Rückmeldung, Umschreiben und – im Browser – Entwurf mit Grundlage im Editor (`tests/integration/copilot.test.ts`, `tests/e2e/copilot.spec.ts`). Nicht geprüft ist die **Qualität der Entwürfe** mit einem echten Modell.

**Nicht geprüft** – in der Entwicklungsumgebung gab es keinen Internetzugang und keine Zugangsdaten:

- Aufrufe gegen das echte Amazon Bedrock, die echte Anthropic API und das echte Azure OpenAI – insbesondere die v1-API von Azure mit einem echten GPT-Deployment (Funktionsaufruf mit den Schemata des ServiceDesk, Verhalten des Inhaltsfilters bei echten Tickets) und die Azure-CLI-Befehle aus Abschnitt 2.4. Die Nachbildungen folgen der Dokumentation und dem Verhalten der SDKs; die AWS-Signatur selbst wird dort nicht nachgerechnet.
- Die IAM-Richtlinie aus Abschnitt 2.2 und die Verfügbarkeit von Modellen und Inferenzprofilen in den genannten Regionen.
- Die Qualität der Analysen mit einem echten Modell (Prompt und Schema sind darauf ausgelegt, aber nicht an echten Tickets erprobt).
- pgvector auf dem Produktionshost (lokal getestet mit pgvector 0.6.0 aus Ubuntu 24.04 und PostgreSQL 16) und die Zulassung über `azure.extensions` in der Container-Apps-Variante (nur im Trockenlauf).

Beim ersten Einrichten deshalb: Verbindungstests ausführen, ein Testticket analysieren lassen, die Kostenübersicht mit der Abrechnung des Anbieters vergleichen.
