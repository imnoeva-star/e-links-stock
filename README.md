# E-Links Gestion de stock

Application indépendante de gestion multi-boutiques pour stocks, ventes, alertes et rapports d’accessoires électroniques. Le catalogue est créé par les utilisateurs ; aucune catégorie, marque ou modèle n’est préchargé.

## Prérequis

- Node.js 20 ou plus récent
- Une base PostgreSQL

## Démarrage local

1. Installer les paquets : `npm install`
2. Copier `.env.example` vers `.env.local` et renseigner `DATABASE_URL`, `SESSION_SECRET` (au moins 32 caractères) et `CRON_SECRET`. Pour Neon, utiliser l’URL pooled dans `DATABASE_URL` et, si disponible, l’URL directe dans `DATABASE_URL_UNPOOLED` pour les migrations.
3. Générer puis appliquer les migrations : `npm run db:generate`, puis `npm run db:migrate`
4. Lancer l’application : `npm run dev`
5. Ouvrir `http://localhost:3000` et créer la première boutique et son compte Admin.

Les variables d’environnement sont lues côté serveur. `TELEGRAM_BOT_TOKEN` est facultatif au démarrage ; il est requis pour envoyer les notifications. Dans **Paramètres**, l’Admin peut activer le webhook Telegram, ouvrir le bot et envoyer `/start` pour obtenir le Chat ID, puis enregistrer celui-ci et tester l’envoi. Le jeton du bot n’est jamais stocké dans la base.

## Tâches planifiées

Le workflow GitHub Actions `.github/workflows/daily-reports.yml` appelle `POST /api/cron` toutes les cinq minutes sur `https://e-links-stock.onrender.com`. Définir le secret Actions `CRON_SECRET` à la même valeur que la variable `CRON_SECRET` du service Render. Le service vérifie l’heure locale configurée par boutique, génère le rapport quotidien une seule fois et traite les notifications en attente. L’Admin peut aussi déclencher un rapport depuis l’interface ; la réponse indique explicitement si Telegram a envoyé ou non le rapport.

## Déploiement Render

Le Blueprint `render.yaml` crée un service web gratuit, utilise `/api/health` pour son contrôle de santé et demande les secrets directement dans Render. Le dépôt ne contient aucune valeur de `.env.local`. Ajouter `TELEGRAM_BOT_TOKEN` dans les variables du service Render pour activer le bot. La connexion et l’envoi de test sont accessibles dans **Paramètres** après connexion comme Admin.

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
