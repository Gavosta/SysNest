# SysNest — Notes de version & Guide de connexion Tailscale

## Téléchargements inclus dans cette Release GitHub
Chaque nouvelle release publie automatiquement les deux exécutables prêts à l'emploi :
- **Application Windows (`SysNest-Windows-v1.0.0-x64.exe`)** : Installeur et version portable Windows hébergeant votre base SQLite locale, le serveur Express/WebSocket et l'interface complète.
- **Application Mobile Android (`SysNest-Mobile-v1.0.0.apk`)** : Client Android natif avec barre de connexion rapide vers votre URL Tailscale Funnel (`https://...ts.net`) ou IP locale Wi-Fi, prise en charge WebSockets temps réel, lecture média et transfert de fichiers vers votre Cloud local.
- **Interface Web Android OTA (`SysNest-Web-OTA-v1.0.0.zip`)** : mise à jour vérifiée de l’interface mobile intégrée, proposée lorsque la version du serveur connecté correspond à celle de la release. Les changements natifs Android nécessitent toujours une nouvelle APK.

---

## Modifications & Fonctionnalités principales (v1.0.0)
1. **Authentification & Base 100 % locale sur Windows** :
   - Base de données SQLite locale (`./data/sysnest.db` en mode WAL) hébergée directement sur votre PC Windows.
   - Authentification sécurisée par nom d'utilisateur et mot de passe haché (`scrypt` + sel aléatoire) et jetons signés HMAC-SHA256.
   - Gestion multi-comptes pour vos appareils mobiles et membres du foyer.
2. **Synchronisation temps réel Windows ↔ Mobile** :
   - Serveur WebSocket intégré diffusant instantanément l'état des appareils, la lecture vidéo/musique, le Cloud et les terminaux connectés.
3. **Tableau de bord analytique & Supervision Maison** :
   - Télémétrie temps réel du PC Windows (CPU, RAM, disponibilité, interfaces réseau) et graphique de bande passante par service.
   - Supervision Wi-Fi locale (Routeur TP-Link, clients Wi-Fi, priorité QoS), accessoires TP-Link Tapo (prises P110, ampoules L530, capteurs T100) et enceintes/routines Amazon Alexa.
   - Contrôle des caméras IP Wi-Fi (PTZ Pan/Tilt, vision nocturne, détection de mouvement, captures).
4. **Serveur Streaming, Musique & Cloud Personnel** :
   - Diffusion vidéo HD/4K avec reprise synchronisée entre Windows et Mobile.
   - Lecteur de musique local avec sélection de sortie audio.
   - Cloud personnel stocké directement sur le disque local Windows avec création de dossiers, envoi depuis mobile et téléchargement sécurisé.
5. **Onglet dédié Tailscale & Releases** :
   - Guide illustré pas à pas avec photos, détection automatique du tunnel, configuration du nom MagicDNS et script PowerShell prêt à exécuter.

---

## Guide détaillé : Comment configurer Tailscale et Tailscale Funnel sur Windows et Mobile

### Étape 1 — Installer Tailscale sur le PC Windows et sur le Mobile
1. Sur votre PC Windows, téléchargez et installez **Tailscale for Windows** depuis `https://tailscale.com/download/windows` puis connectez-vous avec votre compte Tailscale.
2. Vérifiez dans l'icône Tailscale (zone de notification Windows en bas à droite) que votre PC apparaît avec son adresse **MagicDNS** (exemple : `sysnest-windows.tailnet-home.ts.net`).
3. Installez également l'application **Tailscale** sur votre smartphone Android (ou utilisez simplement l'URL publique HTTPS de Tailscale Funnel depuis l'APK **SysNest Mobile** même sans VPN actif sur le téléphone).

### Étape 2 — Activer MagicDNS, HTTPS et Tailscale Funnel
1. Ouvrez la console d'administration Tailscale (`https://login.tailscale.com/admin/dns`), puis activez **MagicDNS** et **HTTPS Certificates**.
2. Vérifiez dans les **Access Controls (ACL)** que l'attribut `funnel` est autorisé pour votre machine Windows.
3. Lancez **SysNest** sur Windows (port local `3470`, personnalisable via `HUB_PORT`), puis ouvrez PowerShell en administrateur et exécutez :
   ```powershell
   tailscale up
   tailscale funnel --bg --https=443 http://127.0.0.1:3470
   tailscale funnel status
   ```

### Étape 3 — Connecter l'APK Mobile SysNest depuis l'extérieur (4G/5G)
1. Installez `SysNest-Mobile-v1.0.0.apk` sur votre téléphone Android (autorisez l'installation depuis des sources inconnues si demandé).
2. Ouvrez **SysNest Mobile** et saisissez votre adresse HTTPS Tailscale Funnel dans la barre supérieure :
   `https://votre-pc.votre-tailnet.ts.net`
3. Appuyez sur **Connecter**, puis entrez votre nom d'utilisateur et mot de passe SysNest : vous accédez immédiatement à votre Cloud, votre Streaming, vos Caméras et votre domotique Tapo/TP-Link/Alexa depuis n'importe où !
