# Opale — Pinterest et roues chromatiques

30 novembre 2026

## Base GitHub

Le dépôt Windows contenait déjà `origin/main` au commit `2389770` après récupération. Le commit local `b892d28`, qui corrige l’édition du texte dans le moodboard, est inclus dans la build. Les changements sont locaux.

## Pinterest

Le bouton Pinterest, à côté du graphe dans la barre de droite, ouvre le site dans un panneau WebView2. La page d’Opale reste disponible pour recevoir les images. Le panneau dispose de commandes de retour, d’accueil et d’actualisation. Une image déposée dans un moodboard ou une note est enregistrée dans le coffre.

Le profil WebView2 dédié se trouve sous `%LOCALAPPDATA%\Opale\WebView2`. L’installation standard écrit sous `%LOCALAPPDATA%\Programs\Opale`. La désinstallation standard retire ce dossier de programme et laisse le profil en place. Pinterest gère l’expiration et la révocation de la connexion. La connexion directe par e-mail passe par le formulaire de Pinterest. [Aide Pinterest](https://help.pinterest.com/en/article/log-in-and-out-of-pinterest) · [Profils WebView2](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2environment10)

## Roues chromatiques

- **Moodboard** — Clic droit sur une image, puis **Ajouter une roue chromatique**. Déplacez la roue librement. Sélectionnez l’image et la roue avec **Maj + clic**, puis choisissez **Verrouiller l’image et la roue ensemble**. Une fois liées, elles se sélectionnent et se déplacent ensemble. **Déverrouiller l’image et la roue** rend leur déplacement indépendant.
- **Notes** — En édition, clic droit sur l’image pour choisir le coin inférieur gauche ou droit. La roue reste attachée à l’image et suit son déplacement. Le choix du coin et les couleurs sont enregistrés dans le Markdown.
- **Couleurs** — Jusqu’à huit teintes dominantes, y compris les neutres. La roue place les couleurs selon leur teinte et leur saturation. La taille des points représente la proportion approximative dans l’image. Le menu permet de copier les valeurs HEX et leurs proportions.

## Vérifications

- Compilation native et installateur Windows terminés. Les 148 tests Node passent.
- Ouverture de Pinterest France dans le panneau WebView2 vérifiée. Un dépôt simulé a utilisé le contenu d’un glissement depuis une image Pinterest réelle et a importé l’image dans un moodboard puis dans une note. Le geste à la souris entre les deux panneaux reste à confirmer.
- Création, déplacement groupé et déverrouillage de la roue testés dans un moodboard. Les deux coins et l’écriture dans le Markdown ont été vérifiés dans une note en mode enrichi.
- Le stockage local du profil Pinterest a survécu à un redémarrage. Le cookie de test a disparu au redémarrage. La persistance de l’authentification reste donc non confirmée. La connexion avec un compte réel et la réinstallation complète restent à valider.

Installateur Windows compilé dans `artifacts/Opale-Pinterest-Setup.exe`.
