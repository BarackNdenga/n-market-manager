# Déploiement sur Hostinger VPS

Cette application Next.js nécessite **Node.js 22**, un serveur capable d'exécuter des conteneurs Docker et une base PostgreSQL persistante. Le guide ci-dessous cible un **VPS Hostinger avec Docker Compose**; l'hébergement mutualisé standard n'est pas adapté à l'exécution de ce service Node/PostgreSQL long-running. Ce dépôt ne déploie rien automatiquement sur votre compte Hostinger.

## 1. Préparer le VPS et le domaine

1. Sur Hostinger, provisionnez un VPS avec Docker Engine et Docker Compose v2 (ou installez-les selon le système choisi).
2. Pointez un enregistrement DNS `A` du domaine vers l'adresse IPv4 du VPS. Si vous utilisez IPv6, configurez également `AAAA` vers une adresse réellement opérationnelle.
3. Autorisez les ports TCP 80 et 443 dans le pare-feu Hostinger et celui du VPS; le port 22 doit être limité et protégé. Caddy obtiendra et renouvellera automatiquement le certificat TLS lorsque le DNS est propagé.

## 2. Récupérer le projet et configurer les secrets

Sur le VPS, installez Git et Docker Compose, puis :

```bash
git clone https://github.com/BarackNdenga/n-market-manager.git
cd n-market-manager
cp .env.hostinger.example .env
```

Éditez `.env`: indiquez le nom de domaine réel et créez un mot de passe PostgreSQL aléatoire et long. Par exemple, sur le VPS : `openssl rand -hex 32`. Gardez `.env` privé (droits `chmod 600 .env`); ne le commitez jamais et ne réutilisez pas ce mot de passe ailleurs. Les secrets applicatifs et données restent sur le serveur; le dépôt public contient uniquement le code.

## 3. Construire et démarrer

```bash
docker compose pull app
docker compose up -d
docker compose ps
docker compose logs --tail=100 app caddy
```

Au premier démarrage, le conteneur attend PostgreSQL, applique les migrations et les règles de sécurité, puis lance Next.js. Vérifiez `https://votre-domaine.tld/api/health`, qui doit répondre `{"ok":true}`. La base n'est pas publiée sur Internet; seul Caddy expose 80/443.

## 4. Créer les comptes initiaux

Aucun mot de passe par défaut n'existe. Le premier compte entreprise doit être créé par cette initialisation sécurisée sur le VPS; l'inscription publique est désactivée. Choisissez deux adresses e-mail différentes et deux mots de passe uniques (10 caractères minimum, au moins une lettre et un chiffre). L'administrateur de l'entreprise se connectera ensuite à l'application et créera les comptes de ses collaborateurs dans **Administration → Utilisateurs**.

Créez un fichier temporaire `.bootstrap.env` non versionné, avec permissions restrictives (`umask 077` puis `chmod 600 .bootstrap.env`), et renseignez-y ces variables avec vos valeurs réelles. Ce fichier est au format shell; mettez entre guillemets les valeurs contenant des espaces. Pour produire un mot de passe aléatoire conforme, utilisez `openssl rand -hex 16` deux fois et conservez les deux résultats dans un gestionnaire de mots de passe privé :

```dotenv
PLATFORM_OWNER_NAME="Nom réel du propriétaire plateforme"
PLATFORM_OWNER_EMAIL=owner@example.com
PLATFORM_OWNER_PASSWORD=VOTRE_MOT_DE_PASSE_UNIQUE
COMPANY_NAME="NÉHÉMIE MARKET (N-MARKET)"
COMPANY_ADMIN_NAME="Nom réel de l'administrateur"
COMPANY_ADMIN_EMAIL=admin@example.com
COMPANY_ADMIN_PASSWORD=UN_AUTRE_MOT_DE_PASSE_UNIQUE
FX_RATE=2800
```

Depuis le dossier qui contient `docker-compose.yml`, chargez le fichier temporaire dans l'environnement du terminal et transmettez explicitement les variables au conteneur. La base doit déjà être démarrée (`docker compose up -d`). Après vérification du message de réussite, supprimez le fichier temporaire :

```bash
set -a
. ./.bootstrap.env
set +a
docker compose run --rm --no-deps \
  -e PLATFORM_OWNER_NAME -e PLATFORM_OWNER_EMAIL -e PLATFORM_OWNER_PASSWORD \
  -e COMPANY_NAME -e COMPANY_ADMIN_NAME -e COMPANY_ADMIN_EMAIL \
  -e COMPANY_ADMIN_PASSWORD -e FX_RATE \
  app ./node_modules/.bin/tsx scripts/bootstrap.ts
rm -f .bootstrap.env
```

Vérifiez la sortie et connectez-vous ensuite avec `COMPANY_ADMIN_EMAIL` et `COMPANY_ADMIN_PASSWORD` (pas le compte propriétaire de plateforme). Le bootstrap ne doit être lancé qu'une seule fois; si la plateforme est déjà initialisée, le script l'indique. Ne collez pas de vrais secrets dans un ticket ou un dépôt Git.

## 5. Sauvegardes, mises à jour et exploitation

Planifiez des sauvegardes chiffrées et hors VPS de PostgreSQL, puis testez régulièrement la restauration. Un snapshot du VPS seul ne remplace pas une sauvegarde vérifiée. Depuis le dossier de `docker-compose.yml` :

```bash
scripts/backup.sh                                   # crée backups/nmarket-AAAAMMJJ-HHMMSS.dump et vérifie qu'il est lisible
scripts/restore.sh --essai backups/<fichier>.dump   # restaure dans une base temporaire et compare les nombres de lignes
```

Le script garde les 14 dernières sauvegardes (`BACKUP_KEEP` pour changer). Copiez ensuite le fichier, chiffré, hors du VPS. Pour une sauvegarde chaque nuit, ajoutez avec `crontab -e` : `30 2 * * * cd /chemin/n-market-manager && scripts/backup.sh >> backups/journal.log 2>&1`.

Sur le serveur Hostinger actuel, la sauvegarde de nuit est un projet Docker séparé, `nmarket-sauvegarde` (`deploy/sauvegarde.yml`). Il crée `backups/nmarket-nuit-AAAAMMJJ-HHMMSS.dump` à 2 h 30, heure de Kinshasa, relit le fichier, réessaie toutes les 10 minutes en cas d'échec et passe à l'état « unhealthy » si la dernière sauvegarde a plus de 26 heures. Il ne supprime aucune ancienne sauvegarde. N'ajoutez pas la tâche `crontab` en plus : `scripts/backup.sh` ne garde que 14 fichiers `nmarket-*.dump`, y compris ceux de nuit.

### Mettre à jour sans GitHub

C'est la méthode pour le serveur actuel (projet Hostinger Docker dans `/docker/n-market-manager`). `bash deploy/build.sh` fabrique un seul fichier, `deploy/dist/n-market-installer.sh`. Depuis votre ordinateur :

```bash
scp n-market-installer.sh root@ADRESSE_DU_SERVEUR:/root/
ssh -t root@ADRESSE_DU_SERVEUR bash /root/n-market-installer.sh
```

L'installateur construit la version pendant que le site reste ouvert, sauvegarde la base, essaie la mise à niveau sur une copie de vos données, puis bascule (environ une minute de coupure). Si une étape échoue, il remet seul l'ancienne version et ses données. Il programme ensuite une sauvegarde chaque nuit à 2 h 30. À la fin, il affiche la commande exacte pour revenir en arrière.

### Mettre à jour depuis GitHub

Un push sur `main` lance les contrôles ; l'image n'est publiée dans GHCR que s'ils réussissent. Le VPS ne se met pas à jour seul :

```bash
git pull --ff-only
scripts/backup.sh && scripts/restore.sh --essai "$(ls -t backups/*.dump | head -1)"
docker image tag ghcr.io/barackndenga/n-market-manager:latest n-market-manager:avant   # garde l'ancienne version
docker compose pull app && docker compose up -d
docker compose logs --tail=100 app
```

Vérifiez `/api/health`, connectez-vous, ouvrez le tableau de bord puis **Administration → Diagnostic**.

### Revenir en arrière

Après l'installateur, utilisez la commande qu'il a affichée. Après une mise à jour depuis GitHub :

Les données saisies depuis la sauvegarde sont perdues. Le script demande de taper OUI avant de remplacer la base.

```bash
docker compose stop app
scripts/restore.sh backups/<fichier>.dump
docker image tag n-market-manager:avant ghcr.io/barackndenga/n-market-manager:latest
docker compose up -d app
```

Ne publiez pas les sauvegardes, mots de passe, données clients ou fichiers `.env`.

## Dépannage

- `https://...` ne fonctionne pas : vérifier les DNS, la propagation et les règles de pare-feu 80/443; consulter `docker compose logs caddy`.
- L'application ne démarre pas : consulter `docker compose logs app db`; vérifier que le disque du VPS est suffisant et que PostgreSQL passe son healthcheck.
- Healthcheck en erreur : confirmer que DB et migrations sont disponibles; `docker compose exec app printenv DATABASE_URL` ne doit jamais être partagé publiquement (il contient un secret).

## Notes techniques

Compose utilise PostgreSQL 16 avec volume persistant, isole la base sur un réseau interne, ne publie pas le port 3000 et place Caddy devant Next.js pour HTTPS. Le Dockerfile multi-étape est construit automatiquement par GitHub Actions et publié dans `ghcr.io/barackndenga/n-market-manager:latest`. Les variables de bootstrap sont passées ponctuellement à la commande et ne sont pas conservées dans la configuration permanente.
