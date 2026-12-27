# Parc applicatif — monitoring de disponibilité

Surveillance gratuite du « up / down » d’une liste d’applications web, toutes les **5 minutes**, avec historique et tableau de bord sur **GitHub Pages**. Aucun serveur, aucun secret, aucune dépendance npm.

**Tableau de bord en ligne :** [socialgouv-opensource.github.io/parc-monitoring](https://socialgouv-opensource.github.io/parc-monitoring/)

```
targets.json (liste d'applications)
        │
        ▼  toutes les 5 minutes (cron GitHub Actions)
┌──────────────────────────────────────────────┐
│ .github/workflows/monitor.yml                │
│  scripts/monitor.mjs                         │
│   ├─ GET sur chaque URL (sans lire le corps) │
│   ├─ met à jour l'historique journalier/heure│
│   └─ pousse la branche `data` (1 snapshot)   │
└──────────────────────────────────────────────┘
        │
        ├─ status.json        dernier état connu
        ├─ daily.json         agrégats par jour (400 jours)
        └─ hourly/AAAA-MM.json agrégats par heure
                 │
                 ▼  raw.githubusercontent.com/<owner>/<repo>/data/…
        docs/ (GitHub Pages) — tableau de bord statique qui lit ces JSON
```

## Pourquoi une branche `data` séparée ?

GitHub Pages ne doit pas être reconstruit toutes les 5 minutes (limite souple d’environ 10 builds/heure), et un commit par passage sur `main` polluerait l’historique (288 commits/jour). Le pipeline publie donc ses données sur une branche dédiée **`data`** :

- un seul commit, réécrit à chaque passage (`git push --force`) : aucun grossissement du dépôt ;
- l’historique vit **dans les fichiers JSON**, pas dans l’historique git ;
- `main` ne bouge que lorsque vous modifiez le code, la configuration ou la liste des applications ;
- GitHub Pages sert le tableau de bord statique depuis `main /docs` et lit les données en direct sur la branche `data`.

> La branche `data` est générée automatiquement : ne committez rien dedans et ne la protégez pas contre le force-push. `out/` et `snapshot/` sont des dossiers de travail locaux, ignorés par git.

## Mise en route

Cette instance est déjà publiée depuis ce dépôt. Les étapes ci-dessous servent à déployer votre propre instance (fork ou nouveau dépôt), ou à reproduire le déploiement.

1. **Créez un dépôt GitHub public** (par exemple `parc-monitoring`), sans README ni fichier généré.
2. Poussez ce projet sur la branche `main` :

   ```bash
   git init -b main
   git add .
   git commit -m "chore: pipeline de surveillance du parc"
   git remote add origin git@github.com:<owner>/parc-monitoring.git
   git push -u origin main
   ```

3. **Activez GitHub Pages** : *Settings → Pages → Build and deployment → Source* = **Deploy from a branch**, branche **`main`**, dossier **`/docs`**, puis *Save*.
   Le tableau de bord sera disponible sur `https://<owner>.github.io/<repo>/` après quelques dizaines de secondes.
4. **Vérifiez le workflow** : onglet *Actions → Surveillance du parc*. Il démarre tout seul au premier push sur `main` (et à chaque modification de `targets.json`, `config.json` ou des scripts). Vous pouvez aussi le lancer à la main avec *Run workflow*. Le premier passage crée la branche `data` et publie `status.json`, `daily.json` et `hourly/AAAA-MM.json`.

Rien d’autre à configurer : le workflow utilise le jeton éphémère fourni par GitHub (`permissions: contents: write`) et le tableau de bord déduit l’URL des données de son propre nom de domaine (`https://<owner>.github.io/<repo>/` → `https://raw.githubusercontent.com/<owner>/<repo>/data`).

### Domaine personnalisé

Si le site est servi depuis un domaine personnalisé (ou si vous voulez pointer vers un autre dépôt), renseignez l’URL dans [`docs/config.js`](docs/config.js) :

```js
window.PARC_MONITORING = {
  dataBaseUrl: "https://raw.githubusercontent.com/<owner>/<repo>/data",
};
```

## Ajouter ou modifier une application

Éditez [`targets.json`](targets.json), committez et poussez sur `main` : le premier relevé de la nouvelle liste est déclenché immédiatement.

```json
{
  "applications": [
    {
      "id": "egapro",
      "name": "EGAPRO",
      "url": "https://egapro.travail.gouv.fr/"
    },
    {
      "id": "mon-service",
      "name": "Mon service",
      "url": "https://mon-service.gouv.fr/health"
    },
    {
      "id": "espace-prive",
      "name": "Espace privé",
      "url": "https://espace.gouv.fr/",
      "expectedStatus": [200, 401, 403]
    }
  ]
}
```

| Champ | Obligatoire | Rôle |
| --- | --- | --- |
| `id` | oui | Identifiant stable, en minuscules (`a-z`, `0-9`, `-`, `_`), unique. Clé de l’historique. |
| `name` | oui | Nom affiché sur le tableau de bord. |
| `url` | oui | URL `http://` ou `https://` testée en `GET`. Sans identifiants (`user:pass@`). |
| `expectedStatus` | non | Codes considérés comme « up ». Par défaut tout code **200–399** (redirections suivies). |

`expectedStatus` accepte une liste de codes exacts (`[200, 401, 403]`) ou une plage (`{ "min": 200, "max": 499 }`). C’est utile pour un service qui répond `401`/`403` derrière une authentification ou un WAF : il est alors considéré comme disponible.

**Bon à savoir**

- Pour changer l’URL d’une application, préférez un **nouvel `id`** : sinon l’historique de l’ancienne et de la nouvelle URL serait mélangé. Renommer `name` ne pose pas de problème.
- Retirer une application de la liste arrête sa surveillance ; son historique reste dans les fichiers jusqu’à expiration de la rétention (400 jours par défaut).
- Le dépôt est public : **toutes les URL et tous les statuts sont publics**. Ne mettez ni URL interne sensible, ni secret, ni paramètre de connexion dans `targets.json`.
- Les vérifications partent des runners GitHub : seules les URL **joignables depuis Internet public** répondent. Une application derrière VPN, mTLS, filtrage par IP ou bloquant les IP de datacenter apparaîtra « down » (faux négatif possible).

## Ce que signifie « up » / « down »

Chaque passage envoie un `GET` sur l’URL, suit les redirections et **ne télécharge pas la page** (le corps de la réponse est annulé dès les en-têtes reçus).

- **`up`** : une réponse HTTP a été reçue et son code fait partie des codes attendus (200–399 par défaut).
- **`down`** : code HTTP inattendu (4xx, 5xx…), erreur DNS, connexion refusée/réinitialisée, certificat TLS invalide ou délai dépassé (`timeoutMs`, 10 s par défaut).
- `httpStatus` et `latencyMs` sont conservés même quand le code est inattendu ; ils valent `null` en cas d’échec réseau ou de timeout. `latencyMs` mesure le temps jusqu’à l’obtention des en-têtes HTTP.
- `error` contient un message court en français, par exemple `Statut HTTP 503 inattendu (attendu : 200–399)` ou `Délai dépassé (10 s)`.
- Une application en panne **n’est pas une erreur du pipeline** : le passage réussit (code de sortie 0) et enregistre `down`. Seule une erreur de configuration ou d’écriture interrompt le workflow — la branche `data` conserve alors le dernier état publié, et le tableau de bord le signale comme ancien.
- Un site qui répond `200` avec une page d’erreur applicative sera considéré `up` : ce pipeline teste la joignabilité HTTP, pas la correction fonctionnelle. Pour aller plus loin, il faudrait ajouter une vérification de contenu ou interroger une URL de santé dédiée.

## Configuration du pipeline

Fichier [`config.json`](config.json) :

| Clé | Défaut | Description |
| --- | --- | --- |
| `timezone` | `Europe/Paris` | Fuseau utilisé pour découper les jours et les heures de l’historique (et affiché par le tableau de bord). |
| `intervalMinutes` | `5` | Fréquence affichée et utilisée pour le seuil « données périmées ». Doit correspondre au `cron` du workflow. |
| `timeoutMs` | `10000` | Délai maximal par URL (500 à 60 000 ms). |
| `maxConcurrency` | `8` | Nombre de vérifications simultanées (1 à 32). |
| `retentionDays` | `400` | Jours d’historique conservés (7 à 3650). Couvre la heatmap de 12 mois. |
| `userAgent` | automatique | Facultatif. Par défaut `parc-monitoring/1.0 (+URL du dépôt)`. |

La planification est dans [`.github/workflows/monitor.yml`](.github/workflows/monitor.yml) : `cron: "3-58/5 * * * *"`, soit toutes les 5 minutes aux minutes 3, 8, 13… Le léger décalage par rapport au début d’heure évite le pic de chargement où GitHub retarde ou regroupe le plus les crons. Pour changer de fréquence, modifiez le cron **et** `intervalMinutes`. Le workflow utilise une `concurrency` de groupe pour ne jamais exécuter deux passages en parallèle (deux snapshots simultanés s’écraseraient).

### Coût

Avec un dépôt **public**, les minutes GitHub Actions standard sont gratuites et GitHub Pages est gratuit ; le workflow ne fait aucune requête sortante payante. Un dépôt privé serait facturé à la minute : un passage toutes les 5 minutes dépasse largement le quota gratuit mensuel (2 000 minutes).

## Données publiées (branche `data`)

Tous les horodatages `generatedAt` / `checkedAt` sont en UTC (ISO 8601). Les clés de jour et d’heure de l’historique sont, elles, dans le fuseau `timezone` configuré.

### `status.json` — dernier instantané

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-12-27T22:35:44.898Z",
  "timezone": "Europe/Paris",
  "intervalMinutes": 5,
  "applications": [
    {
      "id": "egapro",
      "name": "EGAPRO",
      "url": "https://egapro.travail.gouv.fr/",
      "status": "up",
      "httpStatus": 200,
      "latencyMs": 194,
      "checkedAt": "2026-12-27T22:35:44.782Z",
      "error": null
    }
  ]
}
```

### `daily.json` — agrégats journaliers

```json
{
  "schemaVersion": 1,
  "timezone": "Europe/Paris",
  "applications": {
    "egapro": {
      "2026-12-27": { "up": 252, "down": 1, "latencySum": 48700, "latencyCount": 253, "latencyMax": 412 }
    }
  }
}
```

### `hourly/AAAA-MM.json` — agrégats horaires (pour la latence et les 24 h)

```json
{
  "schemaVersion": 1,
  "timezone": "Europe/Paris",
  "month": "2026-12",
  "applications": {
    "egapro": {
      "2026-12-27T23": { "up": 12, "down": 0, "latencySum": 1420, "latencyCount": 12, "latencyMax": 230 }
    }
  }
}
```

Pour chaque bucket : `up` et `down` comptent les vérifications ; la latence moyenne se calcule par `latencySum / latencyCount` (les échecs réseau sans réponse ne comptent pas dans les mesures de latence) et `latencyMax` est le maximum observé. Un mois sans aucune donnée après purge n’a pas de fichier.

## Le tableau de bord (GitHub Pages)

Ouvrez `https://<owner>.github.io/<repo>/`. C’est un site statique autonome (HTML/CSS/JS, aucune ressource externe, aucun cookie) :

- **Synthèse** : état global, nombre d’applications en ligne / indisponibles, dernière mise à jour.
- **Heatmap « façon GitHub »** : une case par jour sur 12 mois pour l’ensemble du parc. Vert foncé = 100 % des vérifications réussies, vert clair = 99–100 %, orange = 95–99 %, rouge = moins de 95 %, gris = aucune donnée.
- **Fiches applications** : badge Opérationnel / Indisponible, code HTTP, latence, dernière vérification, disponibilité sur 90 jours et barres quotidiennes (même échelle de couleurs).
- **Détail** (clic sur une application ou sur son nom) : disponibilité 24 h, 7 j, 30 j, 90 j, barres 90 jours, **courbe de latence moyenne horaire sur 24 h**, heatmap 12 mois de l’application. L’URL est partageable (`…/#/app/egapro`), le bouton retour du navigateur et Échap ferment le détail.
- **Thème clair / sombre** (bouton en haut à droite, préférence système par défaut) et mise en page adaptée au mobile (la heatmap défile horizontalement).

Calculs : la disponibilité est le rapport `up / (up + down)` sur les vérifications reçues. Les fenêtres 7/30/90 jours sont des jours calendaires locaux (aujourd’hui inclus, donc partiel) ; la fenêtre 24 h est glissante sur les 24 dernières heures locales. Les heures sans vérification (pipeline en retard, arrêté, avant la mise en service) sont « sans donnée » et ne sont **pas** comptées comme des pannes. Pour la heatmap globale, les vérifications de toutes les applications sont agrégées avant application des seuils.

### Fraîcheur des données

Le tableau de bord recharge les JSON toutes les 60 secondes (et au retour sur l’onglet) puis affiche l’âge réel de la dernière vérification :

- au-delà de `max(3 × intervalMinutes, 15 min)` sans nouveau passage, la pastille passe en orange et un bandeau signale des données possiblement anciennes ; le dernier état connu reste affiché ;
- si les données sont injoignables, un bandeau d’erreur apparaît ;
- tant que rien n’a été publié, un état « En attente des premières données » s’affiche (pas d’erreur).

Deux délais s’additionnent : le cron GitHub est **best-effort** (granularité 5 minutes, retards ou regroupements possibles aux heures de pointe) et `raw.githubusercontent.com` sert les fichiers avec un cache CDN de l’ordre de 5 minutes. Comptez donc généralement 5 à 10 minutes entre la panne et son affichage ; ce n’est pas un outil de temps réel à la seconde. La page lit toujours l’horodatage réel, ce qui évite de présenter une donnée périmée comme fraîche.

## Développement et tests en local

Prérequis : Node.js ≥ 20 (testé avec Node 24) et git. Aucune dépendance à installer.

```bash
npm test            # 37 tests : dates/fuseaux, ping HTTP réel sur serveur local, historique, CLI, logique du tableau de bord
npm run monitor     # ping réel des applications de targets.json → génère out/ (status, daily, hourly)
npm run preview     # sert docs/ sur http://localhost:4173 avec /data → out/
```

`npm run monitor` lit l’historique éventuellement présent dans `snapshot/` (vide au départ) et régénère entièrement `out/`. Pour accumuler plusieurs passages en local :

```bash
npm run monitor && rm -rf snapshot && cp -R out snapshot && npm run monitor
```

`npm run preview` n’a pas besoin de réseau : il lit `out/`. Sans données dans `out/`, le tableau de bord montre l’état « En attente des premières données ». Variables facultatives de l’aperçu : `PORT` (4173) et `PREVIEW_DATA_DIR` (chemin des données, `out` par défaut).

## Dépannage

- **Le site répond 404** : vérifiez *Settings → Pages* (source *Deploy from a branch*, branche `main`, dossier `/docs`) et attendez la fin du build dans l’onglet *Actions* / *Pages*.
- **Le tableau de bord reste « En attente des premières données »** : ouvrez *Actions → Surveillance du parc*, lancez un passage manuel et consultez les logs. Vérifiez que la branche `data` existe et que `https://raw.githubusercontent.com/<owner>/<repo>/data/status.json` répond. Sur un domaine personnalisé, renseignez `dataBaseUrl` dans `docs/config.js`.
- **Le site affiche un bandeau orange « données anciennes »** : le dernier passage planifié a plus de 15 minutes (ou 3 × `intervalMinutes`). GitHub peut retarder les crons ; vérifiez aussi que les workflows planifiés sont bien activés (onglet *Actions*). GitHub désactive les workflows planifiés d’un dépôt public resté sans activité pendant 60 jours ; ici les mises à jour de la branche `data` entretiennent l’activité, et un lancement manuel réactive le cron si besoin.
- **Le push de la branche `data` est refusé** : vérifiez que le dépôt est public, que *Settings → Actions → General → Workflow permissions* n’interdit pas l’écriture au jeton, et qu’une règle de protection n’empêche pas le force-push sur `data`.
- **Une application est rouge alors qu’elle fonctionne dans le navigateur** : lisez le message d’erreur sur sa fiche (code HTTP inattendu, timeout, DNS, TLS…). Un `401`/`403` légitime se règle avec `expectedStatus` ; un blocage des IP GitHub ou un service réservé au réseau interne ne peut pas être contourné par ce pipeline.

## Structure du dépôt

```
.github/workflows/monitor.yml   cron 5 min, ping, publication de la branche data
config.json                     réglages du pipeline
targets.json                    liste des applications à surveiller ← à éditer
scripts/
  monitor.mjs                   orchestration : lecture, ping concurrent, historique, sortie
  preview.mjs                   serveur statique local (docs + /data)
  lib/config.mjs                validation de config.json et targets.json
  lib/ping.mjs                  vérification HTTP (timeout, redirections, erreurs lisibles)
  lib/history.mjs               buckets journaliers/horaires, rétention, status.json
  lib/time.mjs                  clés de date/heure dans le fuseau configuré
test/                           tests node:test (aucune dépendance)
docs/
  index.html, config.js         coquille GitHub Pages et configuration facultative
  assets/app.js                 chargement des JSON, rendu, détail, thème, fraîcheur
  assets/core.js                logique pure (agrégats, seuils, calendrier, axes)
  assets/charts.js              heatmap, barres, courbe SVG, infobulles
  assets/styles.css             thèmes clair/sombre, responsive
package.json                    scripts npm (test, monitor, preview)
```

## Limites connues et pistes d’évolution

- **Ce n’est pas du temps réel** : cron 5 min + aléas GitHub + cache CDN. Pour de la minute garantie, il faudrait un cron Cloudflare Workers ou un petit VPS ; le tableau de bord et le format JSON pourraient rester identiques.
- **Point de vue réseau unique** : la disponibilité est vue depuis les runners GitHub, pas depuis vos utilisateurs. Une panne réseau entre GitHub et le site, ou un blocage des IP GitHub, produit un faux `down`.
- **Historique agrégé par heure/jour** : suffisant pour les graphiques de disponibilité et la latence moyenne horaire, pas pour rejouer chaque sonde à la seconde. La rétention par défaut est de 400 jours.
- **Pas d’alertes** : on peut brancher plus tard une notification (e-mail, Teams, Mattermost, webhook) dans le workflow lorsqu’une application passe `down`, en comparant avec le `status.json` précédent.
- **Pas de vérification fonctionnelle** : un `200` suffit pour être `up`. Une URL de santé dédiée par application est recommandée, et `expectedStatus` couvre les codes d’authentification légitimes.
- Les actions tierces du workflow (`actions/checkout@v4`, `actions/setup-node@v4`) sont les actions officielles de GitHub ; pour un durcissement maximal, elles peuvent être épinglées à un commit SHA.
