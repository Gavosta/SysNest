# SysNest Android phone relay

The phone relay streams SMS, active Android notifications, a temporary screen preview, and launchable app names to the signed-in SysNest account over HTTPS/WebSocket. SysNest does not save message, notification, or screen content; the latest screen frame is kept only in server memory while the relay is connected. SMS replies are sent only while the Android relay is online and are never queued by the server.

## Setup

1. Connect Windows and Android to the same Tailscale network, enter the exact HTTPS address shown for the Windows SysNest server, and tap **Ouvrir**. Do not use a sample hostname; the app starts with the address blank because each tailnet has its own DNS name.
2. Enter the SysNest account that should receive the live events and tap **Associer**. After sign-in, Android asks whether SysNest can become the default SMS app, then asks for notification access. These system permissions must be approved on the phone.
3. The server address and authenticated session are remembered on the phone; the session token is encrypted with Android Keystore and the relay reconnects after the app restarts. The account password is not saved. If the Windows server address changes, enter the new address and connect again.
4. In SysNest's **Téléphone** tab, choose **Partager l’écran** in the Android app and approve Android's separate screen-capture prompt. Stop sharing with **Arrêter le partage**.
5. Keep the relay service running; Android shows an ongoing notification while it is active.

The Android release includes a local copy of the SysNest web interface. When the connected Windows server is running the same version as the latest GitHub release, the app offers a verified OTA update for that interface. This updates web assets only; Android-native changes still require installing a new APK. If a local Android build has no bundled `web` assets, it falls back to opening the server-hosted interface.

If Android reports that the server cannot be found, verify the exact Windows Tailscale DNS name and that both devices are connected to the same tailnet. The placeholder `nom-windows.nom-tailnet.ts.net` is only an example and is not a real server address.

The native SMS inbox remains on the phone. The dashboard can show the latest 300 SMS from that inbox when it requests a live snapshot, and active notifications are relayed while present. SysNest lists only apps with a launcher activity. Android may require tapping a SysNest notification to open an app when SysNest is in the background. The screen preview is sent over HTTPS and is not recorded or stored on disk. The browser keeps only its current in-memory view; it is cleared when closed or refreshed, then can be repopulated from the phone's local SMS inbox. MMS is not currently supported.

iOS does not allow third-party apps to read or reply to SMS or inspect notifications from other apps. The SysNest web interface can still display live Android relay data when signed in to the same server.
