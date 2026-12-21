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

Les variables d’environnement sont lues côté serveur. Configurez dans Resend un expéditeur vérifié et affectez-le à `EMAIL_FROM`. Si `EMAIL_FROM` est `onboarding@resend.dev` (ou un nom d’affichage autour de cette adresse), Resend fonctionne en mode test : les codes sont envoyés à `RESEND_TEST_TO_EMAIL`, ou à la première adresse valide de `PLATFORM_ADMIN_EMAILS` si cette variable est vide. Cette destination doit être autorisée dans le compte Resend. Le sujet et le corps rappellent l’adresse du propriétaire et son code; l’interface lui indique que le message a été redirigé vers la boîte administrateur. Pour envoyer directement à chaque propriétaire, vérifiez un domaine dans Resend et utilisez une adresse de ce domaine comme `EMAIL_FROM`. `TELEGRAM_BOT_TOKEN` est facultatif au démarrage ; il est requis pour envoyer les notifications. Le bot central E-Links utilise un `chat_id` distinct par boutique, défini dans ses paramètres.

Si un code n’arrive pas, vérifiez dans Resend l’événement associé à l’envoi et l’état de vérification du domaine de `EMAIL_FROM` (SPF/DKIM), puis recherchez le message dans Spam/Indésirables. Une réponse acceptée par l’API confirme la prise en charge par Resend, pas son arrivée en boîte de réception. L’écran de confirmation permet de demander un nouveau code après une minute.

## Gestion des fiches de stock

Dans **Catalogue**, supprimer une fiche de stock retire uniquement cette fiche. L’action de suppression est disponible à côté de chaque article associé à un modèle et dans la liste des fiches de stock. Les ventes enregistrées et les mouvements correspondants restent dans l’historique, détachés de la fiche supprimée. Pour simplement masquer un article tout en gardant sa fiche, utilisez plutôt l’action de désactivation. La modification complète d’une fiche permet de corriger son type d’article, son modèle, sa quantité, son prix, sa devise et son seuil d’alerte. Toute correction de quantité crée un mouvement d’ajustement pour préserver la traçabilité.

Le prix unitaire est obligatoire pour créer ou réapprovisionner une fiche, et une vente est refusée si son prix est absent. Les anciennes fiches sans prix restent visibles dans le catalogue comme « Prix requis » et doivent être corrigées par un Admin avant de pouvoir être vendues ou réapprovisionnées.

## Console plateforme

Créez et confirmez d’abord le compte opérateur, puis ajoutez son adresse e-mail à `PLATFORM_ADMIN_EMAILS` (adresses séparées par des virgules) dans l’environnement serveur. L’opérateur ouvre ensuite `/platform-admin`, une page distincte de la connexion boutique. Il utilise l’adresse autorisée et le mot de passe habituel de son compte E-Links : aucun mot de passe super-admin séparé n’est configuré. Cette session est séparée des sessions boutique. La console présente les propriétaires, abonnements et indicateurs d’usage agrégés par boutique ; elle n’expose pas les lignes de vente ni les fiches de stock. Les indicateurs d’activité sont collectés à partir du déploiement de cette version et ne reconstruisent pas l’historique antérieur. Les abonnements sont gérés manuellement ; l’accès reste ouvert jusqu’à 7 jours après l’échéance, sauf suspension manuelle.

Avant le déploiement, appliquez toutes les migrations manquantes jusqu’à `0013_high_warbound` avec une connexion directe/non poolée, après les avoir vérifiées sur une branche de test Neon. Les migrations après `0007_famous_molten_man` ajoutent notamment les tables d’alertes de vente et d’abonnements Web Push, puis importent l’historique existant comme déjà lu. `0012_safe_rogue` ajoute les préférences de canaux d’alerte par boutique, activées par défaut; `0013_high_warbound` préserve les libellés historiques des mouvements de stock. Ne déployez pas le nouveau code avant ces migrations.

## Tâches planifiées

Le badge de l’application reflète le nombre d’alertes non lues enregistré pour la boutique. Une alerte peut être marquée individuellement comme lue dans son historique; ouvrir sa notification la marque aussi comme lue. Le badge est recalculé après chaque lecture et disparaît uniquement lorsque le compteur retombe à zéro.

Le workflow GitHub Actions `.github/workflows/daily-reports.yml` appelle `POST /api/cron` toutes les cinq minutes sur `https://e-links-stock.onrender.com`, avec des tentatives supplémentaires en cas d’erreur réseau ou de démarrage lent de Render. Dans **GitHub → Settings → Secrets and variables → Actions**, créer le secret `CRON_SECRET` avec la même valeur que la variable `CRON_SECRET` du service Render. Sans ce secret, les exécutions planifiées échouent avant d’appeler l’application. Le service génère une fois par jour à 20 h locale le rapport de chaque boutique et traite les notifications en attente.

La page **Rapports & alertes** calcule l’état actuel de la journée à chaque lecture et s’actualise toutes les 15 secondes lorsqu’elle est ouverte. Telegram envoie une alerte immédiate pour chaque vente, avec un signal supplémentaire si le stock atteint ou passe sous le seuil. Le rapport détaillé de la boutique (ventes, réapprovisionnements et autres mouvements, stock restant et alertes) est envoyé à son Chat ID Telegram existant à 20 h, dans le fuseau horaire de la boutique. Les échecs temporaires sont retentés au prochain passage. Dans **Paramètres**, « Tester le rapport boutique » envoie le rapport courant directement à Telegram sans modifier l’historique.

La page **Alertes de vente** affiche les ventes récentes, le vendeur, l’heure locale de la boutique et le stock restant. Ses commutateurs permettent de choisir Telegram, les notifications de l’application pour tous les appareils abonnés de la boutique, les deux ou aucun; cela ne désactive jamais les rapports Telegram quotidiens. Les anciennes ventes sont importées comme déjà lues lors de la migration `0011_yummy_warbound`; leur montant est laissé indisponible si le détail historique ne permet pas de le calculer. Pour activer les notifications Web Push, générez une paire VAPID avec `npx web-push generate-vapid-keys` et configurez `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` et `VAPID_SUBJECT` dans Render. La clé publique est envoyée au navigateur; la clé privée reste uniquement dans l’environnement serveur. Les notifications de vente affichent le modèle, l’accessoire, la quantité, le montant et sa devise; elles partagent l’icône de marque E-Links et ouvrent l’alerte concernée. L’activation d’un nouvel appareil envoie une confirmation. Utilisez **Envoyer une notification test** dans **Alertes de vente** pour vérifier la livraison vers l’appareil actuellement abonné. Une acceptation par le service push ne garantit pas l’affichage si les notifications sont coupées dans les réglages de l’appareil ou par le mode Ne pas déranger. Sur iOS, installez l’application sur l’écran d’accueil pour activer Web Push. Sur un appareil et un navigateur compatibles, le badge de l’icône affiche le nombre d’alertes non lues et disparaît quand elles sont toutes marquées comme lues; l’application doit être installée et le navigateur doit prendre en charge l’API Badging. Le menu **Rapports** et son bouton **Alertes de vente** montrent aussi le compteur rouge dans l’application. Testez et appliquez les migrations `0009_wooden_zarek` à `0013_high_warbound` sur Neon avant le déploiement du code qui utilise ces tables.

Dans **Paramètres**, un Admin peut réinitialiser l’historique de sa boutique en confirmant avec le mot de passe actuel de son compte. Cette action efface ventes, mouvements, rapports et notifications, mais conserve les quantités actuelles, le catalogue, les comptes et les paramètres. Les statistiques techniques globales du Super Admin restent intactes.

Le rapport super-admin utilise le même bot E-Links et la destination `PLATFORM_TELEGRAM_CHAT_ID`; si elle est vide, `TELEGRAM_CHAT_ID` est utilisé comme secours. Aucune destination plateforme n’est stockée en base. `PLATFORM_REPORT_TIME` et `PLATFORM_REPORT_TIMEZONE` définissent l’envoi automatique quotidien ; par défaut `20:00` dans `Africa/Kinshasa`. Les incidents serveur sont regroupés par code et route et alertés au plus une fois toutes les 30 minutes. Depuis `/platform-admin`, l’opérateur peut analyser l’activité sur 7/30/90 jours, acquitter ou résoudre les incidents (avec notification Telegram) et envoyer un rapport test immédiat. Les échecs d’envoi du rapport automatique sont retentés au prochain passage du workflow.

## Déploiement Render

Le Blueprint `render.yaml` crée un service web gratuit, utilise `/api/health` pour son contrôle de santé et demande les secrets directement dans Render. Le dépôt ne contient aucune valeur de `.env.local`. Ajouter `TELEGRAM_BOT_TOKEN`, `RESEND_API_KEY`, `EMAIL_FROM`, `PLATFORM_ADMIN_EMAILS` et `PLATFORM_TELEGRAM_CHAT_ID` aux variables du service Render. La connexion et l’envoi de test Telegram boutique sont accessibles dans **Paramètres** après connexion comme Admin.

Render est connecté à un autre compte GitHub dans l’espace actuel. Pour déployer sans modifier ce lien, utiliser l’URL du dépôt public lors de la création du Blueprint. Après création du service, ajouter son Deploy Hook au secret GitHub Actions `RENDER_DEPLOY_HOOK` ; le workflow de déploiement déclenchera alors les mises à jour après chaque push sur `main`.

## Isolation et ventes

- Les boutiques sont isolées côté serveur à partir de l’adhésion de la session ; un `shop_id` fourni par le navigateur ne détermine jamais l’accès.
- Les relations entre catalogue, stocks, ventes et mouvements sont protégées par des clés étrangères composées incluant la boutique.
- Une vente et son mouvement de stock sont validés dans une transaction. Une mise à jour conditionnelle empêche les quantités négatives ; une clé d’idempotence et une contrainte unique empêchent la double vente.
- Les messages Telegram sont conservés dans une outbox transactionnelle. Les alertes Telegram de vente peuvent être désactivées indépendamment des rapports quotidiens; les ventes en attente sont supprimées lorsque ce canal est désactivé. Les rapports et alertes actifs sont retentés en cas d’erreur temporaire; les refus permanents restent visibles et peuvent être réessayés après correction des paramètres.
- Le cache PWA ne contient ni données de boutique ni réponses API. Les ventes et approvisionnements nécessitent une connexion.

## Validation

- `npm run lint` : vérification TypeScript
- `npm run build` : build de production
