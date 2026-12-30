# Translating Paperboard

Paperboard is written in English, Latin American Spanish (`es-419`) and
Canadian French (`fr-CA`). Each package keeps its words in `lang/en.jsonc`,
with a `lang/es-419.jsonc` and a `lang/fr-CA.jsonc` beside it.

When you change English, change both translations in the same commit, then
run `bun run strings:stamp`. The strings check in the gate fails on a string
that is missing, or whose English changed since it was translated.

## Rules

- Keep every key, and every `{gap}` exactly as English names it. Move a gap
  wherever the sentence needs it.
- A group of plural forms (`one`, `other`) gets the forms its language uses:
  both Spanish and French use `one`, `many` and `other`. `many` is for large
  round numbers ("1 000 000 de fichiers", "1 000 000 de archivos"), so it
  reads like `other` with "de". A form may leave out `{count}` ("un fichier").
- Read the comment above a string and its key path: they say where it shows
  and what fills its gaps.
- Translate the meaning, not the words. Paperboard's English is plain, short
  and friendly; keep that. A button stays a short verb.
- Spanish speaks to the person as **tú**; French as **vous**.
- Spanish is Latin American, not Spain's: "haz clic en", not "pulsa";
  "agregar", not "añadir"; a decimal point, not a comma ("2.5 segundos").
  French writes a decimal comma ("2,5 secondes").
- A block's name quoted in another string ("Add a "When Run is clicked"
  block") is spelled exactly as that block's label in the same language,
  including Blockly's own blocks.
- Keep sentence case. Titles aren't capitalized word by word.
- Spanish opens questions and exclamations with ¿ and ¡.
- French follows Quebec typography: a non-breaking space before `:` and
  inside « guillemets », none before `;`, `!` or `?`.
- Leave alone: brand and product names, code, file names, commands, keys
  of a keyboard, URLs, and units such as GHz. French writes byte units its
  own way: o, Ko, Mo, Go, To.
- When a gap holds a noun ("{noun} version"), write the sentence so it works
  for each noun that fills it, as the comment lists them.

## Names that stay in English

Paperboard, Paperboard Cloud, PaperUI, PaperAPI, Drive (the panel),
Terminal (the panel), Scripts (the tab in Settings), and every game, service and company name: Minecraft,
Factorio, Discord, Telegram, Modrinth, Steam, Google Drive, Dropbox and so on.

## Panel names

A panel's name is translated where its manifest's `languages` gives one, and
every string that names the panel uses that name. Drive and Terminal stay as
they are.

| English | Español (es-419) | Français (fr-CA) |
| --- | --- | --- |
| Blocks | Bloques | Blocs |
| Bot Creator | Creador de bots | Créateur de bots |
| Game Server | Servidor de juego | Serveur de jeu |

- English writes names in title case; Spanish and French capitalize only the
  first word of a name, so "Creador de bots" and "Serveur de jeu", never
  "Creador de Bots" or "Serveur de Jeu".
- Keep the capital, so it reads as the panel's name: "Bloques", not
  "bloques", which are the blocks in the editor.
- Bloques and Blocs go without an article, like an app's name: "Abre
  Bloques", "Blocs n’a pas reçu {event}".
- Creador de bots, Servidor de juego and their French names take one: "en el
  Creador de bots", "del Servidor de juego", "dans le Créateur de bots", "du
  Serveur de jeu".
- Where "the Game Server" could read as a game server in general, say "el
  panel Servidor de juego", "le panneau Serveur de jeu".

## Words

| English | Español (es-419) | Français (fr-CA) |
| --- | --- | --- |
| panel | panel | panneau |
| computer | computadora | ordinateur |
| server | servidor | serveur |
| game server | servidor de juego | serveur de jeu |
| world | mundo | monde |
| backup (noun) | copia de seguridad | sauvegarde |
| back up (verb) | hacer una copia de seguridad | sauvegarder |
| restore | restaurar | restaurer |
| block (in Blocks) | bloque | bloc |
| project | proyecto | projet |
| widget | widget | widget |
| Home (the home screen) | Inicio | Accueil |
| settings | configuración | paramètres |
| General (settings page) | General | Général |
| player | jugador | joueur |
| console | consola | console |
| mod | mod | mod |
| plugin | plugin | plugin |
| modpack | modpack | modpack |
| datapack | paquete de datos | paquet de données |
| resource pack | paquete de recursos | pack de ressources |
| add-on | complemento | extension |
| bot | bot | bot |
| file | archivo | fichier |
| folder | carpeta | dossier |
| trash | papelera | corbeille |
| upload | subir | téléverser |
| download | descargar | télécharger |
| email | correo electrónico | courriel |
| sign in | iniciar sesión | se connecter |
| sign out | cerrar sesión | se déconnecter |
| account | cuenta | compte |
| password | contraseña | mot de passe |
| token | token | jeton |
| secret | secreto | secret |
| vault (where Paperboard keeps secrets) | bóveda | coffre-fort |
| PvP / PvE / FPS (game terms) | PvP / PvE / FPS | PvP / PvE / FPS |
| start / stop / restart | iniciar / detener / reiniciar | démarrer / arrêter / redémarrer |
| install / uninstall | instalar / desinstalar | installer / désinstaller |
| update (verb / noun) | actualizar / actualización | mettre à jour / mise à jour |
| schedule | programación | horaire |
| trigger | disparador | déclencheur |
| log | registro | journal |
| chat (in a game) | chat | clavardage |
| chat (a conversation, as in Telegram) | chat | discussion |
| store (the panel store) | tienda | boutique |
| share link | enlace para compartir | lien de partage |
| version | versión | version |
| online / offline | en línea / sin conexión | en ligne / hors ligne |
