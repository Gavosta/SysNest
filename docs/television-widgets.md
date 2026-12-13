# Widgets de téléviseurs

Le widget **Téléviseurs Fire TV / Samsung** peut être ajouté à l’accueil par chaque utilisateur. Un administrateur enregistre et retire les téléviseurs; les commandes disponibles sont allumer, éteindre, volume +/− et muet.

## Fire TV et Fire TV Stick

Sur la Fire TV, activez les options développeur et le débogage ADB dans le réseau local. Le serveur SysNest doit avoir l’outil `adb` installé et accessible dans son `PATH`; au premier contrôle, acceptez l’autorisation de débogage affichée sur l’écran. Le contrôle du volume dépend aussi du modèle et de ses réglages HDMI-CEC.

## Samsung Smart TV

Ajoutez la TV avec son adresse IP locale et son adresse MAC. Cliquez ensuite sur **Associer** et acceptez la demande sur l’écran de la TV. L’association utilise la connexion TLS Samsung sur le port 8002. Le certificat présenté à l’appairage est épinglé et le jeton ainsi que le certificat sont chiffrés dans la base SysNest. Si le certificat de la TV change, associez-la à nouveau.

L’allumage Samsung utilise Wake-on-LAN et dépend du réseau, du modèle et du mode veille. L’extinction et les commandes de volume passent par la télécommande réseau Samsung.

Les téléviseurs doivent avoir une adresse IPv4 privée stable ou une réservation DHCP; l’adresse MAC sert à Wake-on-LAN. Ces commandes sont locales et ne permettent pas le contrôle d’une TV sur Internet.
