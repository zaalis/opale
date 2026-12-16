# Opale web

La même interface qu'Opale, dans un navigateur, protégée par un mot de passe, sur le
même coffre synchronisé avec Google Drive.

```
téléphone / autre PC ──HTTPS──► tunnel ou Caddy ──► web/ (mot de passe) ──► Opale (127.0.0.1)
                                                                              │
                                                                         Google Drive
                                                                              │
                                                               Opale sur ton ordinateur
```

## Mise en route (dans le dossier d'Opale)

```powershell
node web/index.js password
```

```powershell
node web/index.js setup
```

Ouvrir l'adresse affichée, connecter Google Drive, **Récupérer un coffre depuis Drive**,
attendre la fin de la synchronisation, puis `Ctrl+C`.

```powershell
node web/index.js
```

La version web répond sur http://localhost:8787. Les réglages sont dans
`%USERPROFILE%\.opale-web`, à part de l'application de bureau.

## Y accéder depuis l'extérieur

Elle n'écoute que sur la machine elle-même. Il faut un intermédiaire qui apporte le HTTPS.
Ne jamais ouvrir le port 8787 sur la box.

| | Où ça tourne | Prix | À savoir |
|---|---|---|---|
| **Tailscale** | ton PC | gratuit | Accessible à tes appareils seulement. Le plus sûr. `tailscale serve 8787` |
| **Cloudflare Tunnel** | ton PC | gratuit + un nom de domaine | Adresse publique. Le PC doit rester allumé. |
| **Serveur (VPS) + Caddy** | en ligne | quelques euros par mois | Toujours disponible. `caddy reverse-proxy --from notes.exemple.fr --to 127.0.0.1:8787` |

Derrière Cloudflare Tunnel ou Caddy, définir `OPALE_WEB_TRUST_PROXY=1` pour que le
blocage des essais se fasse par visiteur.

Sur un serveur sans écran, pour l'étape `setup`, relayer le port depuis ton PC
(`ssh -L 27190:127.0.0.1:27190 utilisateur@serveur`) puis ouvrir http://127.0.0.1:27190.
Si la page Google ne s'ouvre pas toute seule, il faut copier l'adresse `url` renvoyée par
la requête `/api/drive/connect` (outils de développement du navigateur → Réseau) ; la
connexion Google revient sur le port 27190, donc par le même relais.

## Sécurité

- Mot de passe de 12 caractères minimum, enregistré haché (scrypt), jamais en clair.
- 5 essais ratés par adresse (50 au total) bloquent la connexion 15 minutes.
- Session de 7 jours, cookie `HttpOnly`, `SameSite=Strict`, `Secure` hors de `localhost`.
  Redémarrer le serveur déconnecte tout le monde. Déconnexion : `/web/logout`.
- Seules les fonctions listées dans `ALLOWED_API` (`gateway.js`) sont relayées.
- Qui a le mot de passe lit, modifie et supprime tout le coffre.

## Pas encore dans la version web

Projets partagés, génération Opal Design, imports Miro / Figma / Google Docs,
PowerPoint, changement de coffre, réglages des comptes. Ces boutons restent visibles et
répondent « Indisponible dans la version web ».
