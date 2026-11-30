# CalendaWin

Google Calendar sul desktop di Windows 11, in due forme:

- **App desktop** (`desktop/`, Electron): widget sempre visibile sul desktop, con vista completa (mese + agenda) o "solo prossimo evento". Gestisce l'accesso a Google.
- **Widget del pannello Widget** (`widget/`, C# + Windows App SDK): si aggiunge da Win+W, in tre dimensioni (piccola: prossimo evento · media: prossimo + successivi · grande: agenda).

## Installazione

Tutto è in `dist/`:

| File | Cosa |
|---|---|
| `CalendaWin-Setup-<versione>.exe` | installer dell'app desktop (consigliato) |
| `CalendaWin-Portable-<versione>.exe` | app desktop senza installazione |
| `Installa widget.cmd` + `CalendaWin-Widget.msix` + `CalendaWin.cer` | widget del pannello |

Gli eseguibili non sono firmati da un'autorità: SmartScreen può chiedere conferma (**Ulteriori informazioni → Esegui comunque**). Il widget usa un certificato self-signed: la prima installazione chiede una conferma amministratore per renderlo attendibile.

## Primo avvio

Alla fine dell'installazione CalendaWin si apre con una configurazione in due passi:

1. **Lingua** (Italiano / English), **tema**, trasparenza e visualizzazione;
2. **calendari**: accesso con Google o link iCal (si può saltare e farlo dopo).

Tutto resta modificabile da ⚙ Impostazioni. Chi aggiorna da una versione precedente con calendari già collegati non vede la configurazione. La lingua iniziale segue quella di Windows (italiano se Windows è in italiano, altrimenti inglese).

Anche il widget del pannello usa la lingua scelta nell'app desktop (o, senza app, quella di Windows).

## Collegare Google Calendar

### Opzione A – Accesso con Google (consigliata)

Tutti i calendari dell'account, con i loro nomi e colori, aggiornati subito:

1. ⚙ → **Accedi con Google** → nel browser scegli l'account e consenti la lettura del calendario.
2. Torna a CalendaWin, spunta i calendari da mostrare e premi **Salva**.

**+ Aggiungi account Google** collega altri account.

#### Credenziali OAuth proprie (facoltativo)

CalendaWin usa il proprio ID client OAuth, incluso nell'app. Chi preferisce il proprio progetto Google Cloud (o compila l'app senza `desktop/oauth-client.json`):

1. <https://console.cloud.google.com> → nuovo progetto → **API e servizi → Libreria** → **Google Calendar API** → **Abilita**.
2. **Google Auth Platform** → **Inizia**: nome app, email, pubblico **Esterno** → **Crea**; poi **Pubblico** → **Pubblica app**.
3. **Client** → **Crea client** → tipo **App desktop** → **Crea** → **Scarica JSON**.
4. In CalendaWin: ⚙ → **Usa credenziali OAuth proprie…** → scegli il file.

Cambiando credenziali bisogna accedere di nuovo agli account (i token appartengono al client che li ha emessi).

Il permesso richiesto è solo **lettura** (`calendar.readonly`). Il token è cifrato con le credenziali di Windows (DPAPI) e resta su questo PC; **Esci** lo revoca anche su Google.

### Opzione B – Link iCal

Senza Google Cloud: ⚙ → **Link iCal** → un *indirizzo segreto in formato iCal* per riga (Google Calendar sul web → Impostazioni → il calendario → Integra calendario). Gli aggiornamenti di Google su questi link arrivano con ritardo.

Le due opzioni si possono usare insieme.

## Come il widget del pannello ottiene gli eventi

L'app desktop, a ogni aggiornamento (ogni 10 minuti), scrive gli eventi in `%APPDATA%\CalendaWin\events.json` (solo eventi: niente token né link). Il widget li legge da lì, quindi vede anche i calendari Google senza un accesso suo. Se l'app desktop non gira da più di 30 minuti il widget usa i propri link iCal (da **… → Personalizza widget**), se ne ha; altrimenti mostra gli ultimi dati con un avviso.

Conviene quindi attivare **Avvia con Windows** (clic destro sull'app desktop).

## Temi dell'app desktop

⚙ Impostazioni → **Tema**:

- **Trasparente** – la finestra è davvero trasparente: si vedono le finestre e il desktop dietro, con riflessi e bordo in stile vetro. Niente sfocatura: Windows sfoca ciò che sta dietro una finestra solo mentre è attiva.
- **Smerigliato** – dietro al widget viene disegnato lo sfondo del desktop, sfocato e rifratto ai bordi. Mostra lo sfondo, non le finestre aperte.
- **Scuro** – opaco.

Con i primi due, **Trasparenza del vetro** regola quanto è velato il vetro (anteprima dal vivo; Annulla o Esc ripristinano).

## Novità in sviluppo (branch `develop`)

- **Resta sul desktop con Win+D**: quando il desktop passa in primo piano CalendaWin si rimette davanti (`desktop/desktop-keeper.js`, funzioni di Windows tramite koffi).
- **Colori chiari / scuri / come Windows** (⚙ → Colori), per tutti e tre i temi; "Scuro" ora si chiama **Opaco**.
- **Sincronizzazione più veloce**: ogni 2 minuti l'app chiede a Google se un calendario è cambiato e lo riscarica solo in quel caso (download completo comunque ogni 30 minuti e con ⟳). I link iCal restano a 10 minuti, Outlook a 5.
- **Calendari Outlook / Microsoft 365** (`desktop/microsoft.js`, Microsoft Graph, permessi `Calendars.Read` e `User.Read`). La sezione compare solo se c'è `desktop/ms-client.json` = `{"client_id": "…"}` (ID applicazione di Microsoft Entra, client pubblico, redirect `http://localhost`); il file non è nel repository.

## Uso dell'app desktop

- Trascina dall'intestazione per spostarla; la posizione viene ricordata.
- Clic su un giorno → eventi di quel giorno; clic sul numero grande → oggi.
- Clic destro → Aggiorna, Impostazioni, Solo prossimo evento, Sempre in primo piano, Avvia con Windows, Riporta nell'angolo, Esci.

## File e dati

- Configurazione app: `%APPDATA%\CalendaWin\config.json`, token Google: `google-tokens.bin` (cifrato)
- Configurazione e log del widget: `%LOCALAPPDATA%\Packages\CalendaWin.Widget_*\LocalCache\Local\CalendaWin\`

## Sviluppo

```
# app desktop
cd desktop
npm install
npm start            # sviluppo
npm run dist         # installer e portable in ..\dist
# desktop/oauth-client.json = {"client_id", "client_secret"} del client "App desktop":
# viene incluso nell'app ma non è nel repository

# widget (richiede .NET 10 SDK)
cd widget
.\build.ps1 -Version 1.0.5.0     # MSIX firmato in ..\dist
```

- `desktop/main.js` finestra, menu, impostazioni · `calendar.js` link iCal · `google.js` OAuth e API Google Calendar · `i18n.js` e `renderer/i18n.js` testi italiano/inglese · `renderer/` interfaccia
- `widget/WidgetProvider.cs` ciclo di vita dei widget · `Cards.cs` Adaptive Card · `L10n.cs` lingua · `CalendarService.cs` eventi (file dell'app desktop o iCal) · `Package/AppxManifest.xml` registrazione nel pannello
- Microsoft Store: `store\build-store.ps1 -Version 1.0.0.0` crea `dist\CalendaWin-Store-<versione>.msix`, un unico pacchetto con app desktop (`app\`) e widget (`widget\`). L'identità viene da `store\identity.json` (valori di Partner Center → Identità del prodotto). `-Sign` lo firma con un certificato di prova per installarlo su questo PC; lo Store firma da sé il pacchetto caricato. Testi e immagini della scheda in `store\listing\`.
- Diagnostica widget: `CalendaWin.Widget.exe -TestIcs <file.ics> <output.txt>`
