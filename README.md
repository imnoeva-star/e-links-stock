# E-Links Gestion de stock

Application indépendante de gestion multi-boutiques pour stocks, ventes, alertes et rapports d’accessoires électroniques. Le catalogue est créé par les utilisateurs ; aucune catégorie, marque ou modèle n’est préchargé.

## Prérequis

- Node.js 20 ou plus récent
- Une base PostgreSQL

## Démarrage local

1. Installer les paquets : `npm install`
2. Copier `.env.example` vers `.env.local` et renseigner `DATABASE_URL`, `SESSION_SECRET` (au moins 32 caractères), `CRON_SECRET`, `RESEND_API_KEY` et `EMAIL_FROM`. Pour Neon, utiliser l’URL pooled dans `DATABASE_URL` et, si disponible, l’URL directe dans `DATABASE_URL_UNPOOLED` pour les migrations.
3. Générer puis appliquer les migrations : `npm run db:generate`, puis `npm run db:migrate`
4. Lancer l’application : `npm run dev`
5. Ouvrir `http://localhost:3000`, créer une boutique et confirmer l’adresse e-mail avec le code envoyé. Un essai de 7 jours est ouvert automatiquement.

Les variables d’environnement sont lues côté serveur. Configurez dans Resend un expéditeur vérifié et affectez-le à `EMAIL_FROM`. `TELEGRAM_BOT_TOKEN` est facultatif au démarrage ; il est requis pour envoyer les notifications. Le bot central E-Links utilise un `chat_id` distinct par boutique, défini dans ses paramètres.

## Console plateforme

Créez et confirmez d’abord le compte opérateur, puis ajoutez son adresse e-mail à `PLATFORM_ADMIN_EMAILS` (adresses séparées par des virgules) dans l’environnement serveur. L’opérateur ouvre ensuite `/platform-admin`, une page distincte de la connexion boutique. Il utilise l’adresse autorisée et le mot de passe habituel de son compte E-Links : aucun mot de passe super-admin séparé n’est configuré. Cette session est séparée des sessions boutique. La console ne révèle que les propriétaires, métadonnées des boutiques et abonnements ; les stocks et ventes restent isolés. Les abonnements sont gérés manuellement ; l’accès reste ouvert jusqu’à 7 jours après l’échéance, sauf suspension manuelle.

Avant le déploiement de cette version, appliquez la migration `0005_cultured_infant_terrible` avec une connexion directe/non poolée. Elle crée les demandes de confirmation et l’historique d’abonnement, et donne un abonnement actif sans échéance aux boutiques déjà existantes. Ne déployez pas le nouveau code avant cette migration.

## Tâches planifiées

Le workflow GitHub Actions `.github/workflows/daily-reports.yml` appelle `POST /api/cron` toutes les cinq minutes sur `https://e-links-stock.onrender.com`. Dans **GitHub → Settings → Secrets and variables → Actions**, créer le secret `CRON_SECRET` avec la même valeur que la variable `CRON_SECRET` du service Render. Sans ce secret, les exécutions planifiées échouent avant d’appeler l’application. Le service vérifie l’heure locale configurée par boutique, génère le rapport quotidien une seule fois et traite les notifications en attente. Les rapports sont générés automatiquement ; aucun déclenchement manuel depuis l’interface n’est nécessaire.

## Déploiement Render

Le Blueprint `render.yaml` crée un service web gratuit, utilise `/api/health` pour son contrôle de santé et demande les secrets directement dans Render. Le dépôt ne contient aucune valeur de `.env.local`. Ajouter `TELEGRAM_BOT_TOKEN`, `RESEND_API_KEY`, `EMAIL_FROM` et `PLATFORM_ADMIN_EMAILS` aux variables du service Render. La connexion et l’envoi de test Telegram sont accessibles dans **Paramètres** après connexion comme Admin.

Render est connecté à un autre compte GitHub dans l’espace actuel. Pour déployer sans modifier ce lien, utiliser l’URL du dépôt public lors de la création du Blueprint. Après création du service, ajouter son Deploy Hook au secret GitHub Actions `RENDER_DEPLOY_HOOK` ; le workflow de déploiement déclenchera alors les mises à jour après chaque push sur `main`.

## Isolation et ventes

- Les boutiques sont isolées côté serveur à partir de l’adhésion de la session ; un `shop_id` fourni par le navigateur ne détermine jamais l’accès.
- Les relations entre catalogue, stocks, ventes et mouvements sont protégées par des clés étrangères composées incluant la boutique.
- Une vente et son mouvement de stock sont validés dans une transaction. Une mise à jour conditionnelle empêche les quantités négatives ; une clé d’idempotence et une contrainte unique empêchent la double vente.
- Les événements Telegram sont conservés dans une outbox transactionnelle et retentés par l’ordonnanceur.
- Le cache PWA ne contient ni données de boutique ni réponses API. Les ventes et approvisionnements nécessitent une connexion.

## Validation

- `npm run lint` : vérification TypeScript
- `npm run build` : build de production
