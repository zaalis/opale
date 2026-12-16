# Opale — macOS

Carnet de notes Markdown local, dans l'esprit d'Obsidian : un **coffre** est un simple
dossier de fichiers `.md`, reliés par des liens `[[…]]`. Code entièrement original,
sans dépendance applicative : un serveur Node, une interface web et une fenêtre native
macOS (AppKit + WKWebView).

Un coffre Obsidian existant s'ouvre tel quel (Opale range ses réglages dans `.opale/`
et ne touche pas à `.obsidian/`).

Cette branche est la cible macOS, en version 0.4.0. Les sources communes suivent
l’édition Linux/Windows du même numéro ; seuls changent la fenêtre native, les
raccourcis (⌘), les noms propres au système (Finder, Corbeille) et les polices.

La barre de typographie s’applique au texte et au titre de la note. L’import et
l’export PDF sont dans le menu de la note, y compris dans un projet partagé, où
le curseur des autres personnes est visible. Opal Design démarre par un nœud
Départ : le bouton de lecture exécute la chaîne dans l’ordre.

## Lancer

```sh
npm start            # serveur + fenêtre (l'app compilée si elle existe, sinon le navigateur)
npm run serve        # serveur seul, puis http://127.0.0.1:27184
```

Opale est un projet autonome : il ne dépend d'aucun autre dossier et peut être placé
n'importe où.

## Construire l'application macOS

Prérequis, sur un Mac : les outils de développement Xcode (`xcode-select --install`)
et Node.js 22 ou plus récent.

```sh
npm install
npm run build             # dist/Opale.app pour l'architecture de ce Mac
npm run dmg               # idem + dist/Opale-<version>.dmg
npm run build:universal   # Apple silicon + Intel dans une seule app, avec le .dmg
```

`Opale.app` contient la fenêtre (Swift, macOS 12 minimum) et le serveur empaqueté
(`opale-server-arm64` / `opale-server-x64`). La fenêtre démarre le serveur et l'arrête
quand on quitte l'application ; une deuxième ouverture ramène la fenêtre existante.

L'application est signée ad hoc, pas notarisée. Pour une copie téléchargée ailleurs :
clic droit sur l'app > Ouvrir, ou `xattr -dr com.apple.quarantine /Applications/Opale.app`.

À la première suppression avec « Corbeille » choisie dans les réglages, macOS demande
l'autorisation de piloter le Finder (pour que « Remettre » fonctionne). Si elle est
refusée, le fichier va quand même à la Corbeille, sans « Remettre ».

## Ce qu'Opale fait

- Explorateur de fichiers (créer, renommer, déplacer par glisser-déposer, dupliquer, corbeille)
- Onglets façon navigateur, historique précédent/suivant, note ouverte restaurée au lancement
- Trois modes : aperçu en direct (le bloc cliqué redevient du Markdown), source, lecture
- Liens `[[Note]]`, `[[Note|texte]]`, `[[Note#Titre]]`, intégrations `![[…]]`, complétion en tapant `[[` ou `#`
- Renommer ou déplacer une note réécrit les liens qui y mènent ; les liens cassés se réparent depuis la note
- Rétroliens et mentions non liées, liens sortants, plan, étiquettes, signets
- Recherche : `"phrase"`, `-exclu`, `a OR b`, `/regex/`, `tag:`, `file:`, `path:`, `content:`
- Graphe global et graphe local, sélecteur rapide (`⌘O`), palette de commandes (`⌘P`)
- Propriétés (frontmatter), encadrés, tâches, tableaux, notes de bas de page, code coloré
- Notes quotidiennes, modèles, pièces jointes collées ou déposées, thèmes clair/sombre, extraits CSS
- Images mises en page comme dans un traitement de texte : déposées à l'endroit voulu avec une taille
  prédéfinie, sélection au clic, poignées de redimensionnement, déplacement par glisser, placement
  dans le texte, à gauche, centré ou à droite (texte autour). Tout est écrit dans le Markdown :
  `![[photo.png|left|320]]`
- Moodboards (fichiers `.canvas`, format JSON Canvas lu par Obsidian) : pense-bêtes, formes,
  flèches, dessins, images, notes, cadres, Kanban, cartes mentales, tableaux, imports Mermaid et
  draw.io, calques, export PDF (vectoriel) ou JPG. Pincement du trackpad et ⌘ + molette pour zoomer.
- Opal Design, projets partagés, synchronisation Google Drive et typographie riche de la note.

Non repris d'Obsidian : extensions communautaires, Sync/Publish, rendu LaTeX,
volets côte à côte.

## Raccourcis sur Mac

Les raccourcis suivent les usages du Mac : `⌘N` nouvelle note, `⌘T` / `⌘W` onglets,
`⌃Tab` / `⌃⇧Tab` onglet suivant/précédent, `⌥⌘←` / `⌥⌘→` précédent/suivant,
`⌘E` lecture/édition, `⌘G` graphe, `⇧⌘F` recherche, `⌘,` réglages, `⌘⌫` supprimer
dans l'explorateur, `⌘`-clic pour ouvrir dans un nouvel onglet. `⌃` reste au système
(`⌃A`, `⌃E`… dans le texte ; `⌃`-clic = clic droit). La liste complète est dans
**Réglages → Raccourcis**.

Non repris d'Obsidian : extensions communautaires, Publish, rendu LaTeX, volets côte à côte.

## Captures, exports et documents sur un moodboard

Le bouton **appareil photo** de la barre d’outils ouvre un aperçu avant export.
Choisissez tout le moodboard ou **Enregistrement personnalisé** pour tracer une
zone, puis PNG, JPEG, WebP, TIFF, BMP, SVG ou PDF. Les préréglages Full HD, 4K et
8K définissent le côté le plus long ; les dimensions en pixels, la densité en ppp
et la compression des formats concernés sont réglables. Les proportions sont
conservées. **Enregistrer sous…** permet de choisir le fichier de destination ;
l’application macOS ouvre la boîte de dialogue native.

Déposer un PDF ou une présentation PowerPoint (`.pptx`, `.ppt`) ajoute toutes ses
pages sous forme d’images sur une seule rangée horizontale, sans retour à la
ligne. Cela fonctionne également avec **Importer** et avec les fichiers du coffre.
L’import PowerPoint utilise LibreOffice, à installer sur le Mac qui
importe ; les destinataires d’un projet partagé reçoivent les images et n’ont pas
besoin d’Office. Le lecteur PDF est intégré et fonctionne sans service externe.

Les cartes de liens affichent l’icône du site quand elle est disponible ; cliquer
sur leur titre ou sur leur bouton d’ouverture lance le navigateur. Ces fonctions
sont communes aux moodboards personnels et partagés. Détails et validations :
[rapport exports et documents](docs/RAPPORT-EXPORTS-DOCUMENTS-2026-11-16.md).

## Téléphone et tablette

L’icône **téléphone** (barre de gauche, au-dessus de zaalis IDE) → **Connecter un appareil**
affiche un QR code à scanner depuis le même Wi-Fi. L’icône reste verte tant que le partage
est actif, jusqu’à **Arrêter le partage** ou la fermeture d’Opale ; l’ancien lien ne marche
alors plus. Hors de chez soi, installer Tailscale sur les deux appareils et choisir
« Partout (Tailscale) » sous le QR code. La liaison est en http : à utiliser sur un réseau
de confiance, pas sur un Wi-Fi public. Code : `lib/phone.js`, `web/gateway.js`,
`interface/js/phone.js`, `interface/js/remote.js`.

## Synchronisation Google Drive

**Paramètres → Intégrations → Google Drive** garde un coffre identique sur plusieurs
ordinateurs. Le coffre est rangé dans `Mon Drive › Opale › <nom du coffre>` et reste
lisible depuis drive.google.com.

Mise en place, une seule fois, dans [console.cloud.google.com](https://console.cloud.google.com) :

1. Créer un projet et activer **Google Drive API**.
2. **Écran de consentement OAuth** : « Externe », s'ajouter comme utilisateur test, puis
   **Publier l'application** (en mode « Test », Google coupe l'accès au bout de 7 jours).
   La portée `drive.file` n'exige pas de validation par Google.
3. **Identifiants → ID client OAuth → Application de bureau**, télécharger le JSON et
   l'importer dans Opale. Le même fichier sert sur tous les ordinateurs.

Sur un autre ordinateur, l'écran des coffres propose **Récupérer un coffre depuis Drive**.

Fonctionnement :

- Une synchronisation part quelques secondes après chaque modification, et toutes les
  30 secondes pour les changements des autres ordinateurs. La barre d'état montre un
  cercle et un pourcentage pendant les gros transferts, une icône discrète sinon.
- Chaque fichier est comparé à la dernière version commune (`.opale/sync.json`). Une
  note modifiée sur deux ordinateurs à des endroits différents est fusionnée ; modifiée
  aux mêmes lignes, la version locale reste en place et l'autre est enregistrée à côté
  (`Note (conflit PC-PORTABLE 2026-10-11 14h32).md`), à régler dans la fenêtre des conflits.
- Supprimer d'un côté envoie à la corbeille de l'autre (`.trash` ou corbeille de Drive),
  sauf si le fichier y a été modifié entre-temps. Une suppression massive, ou un dossier
  Drive disparu, suspend la synchronisation jusqu'à confirmation.
- Un renommage est un déplacement dans Drive (l'historique des versions de Drive suit).
- `.opale` et `.trash` ne quittent jamais l'ordinateur. Le compte Google est enregistré
  dans `~/Library/Application Support/Opale/google.json`.

## Projets partagés

La section **Projets partagés** (barre de gauche, sous les notes) réunit des notes et
des moodboards modifiables à plusieurs, en direct. Chaque membre garde une copie
complète sur son ordinateur ; le dossier du projet dans Drive sert de mémoire commune.
Il n'y a pas de serveur Opale : les ordinateurs se trouvent grâce à Drive puis se
parlent directement. Détails : [docs/PROJETS-PARTAGES.md](docs/PROJETS-PARTAGES.md).

- **Créer** (bouton +) : crée `Mon Drive › Opale › Projets partagés › <nom>` et une
  première note. **Inviter** (Membres et permissions) : adresse du compte Google et rôle
  (Administrateur, Éditeur, Lecteur) ; Drive partage le dossier, Opale donne un code.
  **Rejoindre** : le projet apparaît dans la liste des projets partagés avec vous, ou
  avec le code.
- Point de couleur à côté du projet : vert = tout est sur Drive, orange clignotant =
  envoi en cours, jaune = modifications seulement sur cet ordinateur, rouge = erreur.
  **État de la synchronisation** détaille les quatre états (cet ordinateur, participants
  connectés, Drive, en attente).
- Curseurs, sélections, déplacements en cours et « Suivre cette personne » (clic sur
  un visage, Échap pour arrêter) ne passent qu'entre ordinateurs, jamais par Drive.

**Mise en place Google** : en plus de `drive.file`, l'écran de consentement OAuth doit
déclarer la portée `https://www.googleapis.com/auth/drive`, seule à permettre d'ouvrir
un dossier partagé par quelqu'un d'autre. Elle est demandée à part, au premier usage
des projets partagés. Google la classe « restreinte » : tant que l'application n'est
pas vérifiée, l'écran de connexion affiche un avertissement et les comptes doivent être
ajoutés comme utilisateurs test (100 au plus).

## Connexion à zaalis IDE

Tant qu'Opale tourne, il publie son adresse dans
`~/Library/Application Support/Opale/instance.json` (port, jeton, coffre ouvert).
zaalis IDE lit ce fichier.

Les deux projets sont séparés, et reliés par défaut : dès qu'Opale est présent sur le
Mac et lancé, l'assistant de l'IDE a accès au coffre ouvert, sans réglage. Dans l'IDE,
**Paramètres → MCP → Opale** montre l'état et permet de lancer Opale ou de couper le
lien. L'agent reçoit le serveur MCP `opale` et une Skill qui
décrit ses outils : `vault_info`, `list_files`, `read_note`, `write_note`,
`append_to_note`, `edit_note`, `set_properties`, `create_folder`, `move`, `move_many`,
`delete`, `search`, `get_backlinks`, `get_links`, `list_tags`, `find_by_tag`,
`daily_note`, `open_note`, `get_active_note`, ainsi que les outils des moodboards
(`board_catalog`, `read_board`, `add_to_board`, `edit_board`, `import_to_board`,
`write_board`).

Tout autre client MCP (Streamable HTTP) peut s'y relier : adresse et jeton dans
**Réglages → Connexion à zaalis IDE**.

## Sécurité

- Écoute sur `127.0.0.1` uniquement ; en-tête `Host` vérifié (pas de DNS rebinding).
- L'interface s'authentifie par un cookie `SameSite=Strict` + un en-tête dédié ; les
  programmes par un jeton Bearer, régénérable dans les paramètres.
- Tous les chemins sont relatifs au coffre : pas de `..`, pas de lien symbolique
  sortant, pas d'accès aux dossiers cachés (`.git`, `.opale`, `.trash`).
- Les noms de fichiers sont comparés sans tenir compte de la casse ni de la composition
  des accents (macOS les rend décomposés, le clavier les tape composés).
- Le HTML d'une note est échappé ; les fichiers du coffre ne sont jamais servis comme pages.
- La suppression va dans `.trash` par défaut, y compris pour l'assistant.
- La fenêtre n'ouvre que le serveur local : les liens web partent dans le navigateur par défaut.

## Organisation

```
server.js            serveur HTTP : interface, API du coffre, /mcp
lib/vault.js         lecture/écriture, index des liens, renommage, surveillance du dossier
lib/search.js        langage de recherche
lib/mcp.js           outils proposés à l'assistant
lib/platform.js      ce qui dépend du système : dossiers, sélecteur, Finder, Corbeille
shared/              métadonnées, rendu Markdown, modèle des moodboards (serveur + interface)
interface/           l'application (modules ES, sans bibliothèque)
interface/js/platform.js   raccourcis ⌘ et libellés propres au Mac
native/main.swift    fenêtre macOS : menus, serveur, téléchargements, export des moodboards
native/build.sh      construction de Opale.app et du .dmg
test/                node --test
```

```sh
npm test
```
