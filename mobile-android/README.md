# SysNest Android phone relay

The phone relay streams SMS, active Android notifications, a temporary screen preview, and launchable app names to the signed-in SysNest account over HTTPS/WebSocket. SysNest does not save message, notification, or screen content; the latest screen frame is kept only in server memory while the relay is connected. SMS replies are sent only while the Android relay is online and are never queued by the server.

## Setup

1. Connect the app to the SysNest HTTPS address, preferably the Tailscale HTTPS URL. HTTP connections cannot relay phone content.
2. Sign in with the SysNest account that should receive the live events.
3. Choose **App SMS** and accept making SysNest the default SMS app.
4. Choose **Alertes** in Android settings and allow SysNest notification access.
5. In SysNest's **Téléphone** tab, choose **Partager l’écran** in the Android app and approve Android's screen-capture prompt. Stop sharing with **Arrêter le partage**.
6. Keep the relay service running; Android shows an ongoing notification while it is active.

The native SMS inbox remains on the phone. The dashboard can show the latest 300 SMS from that inbox when it requests a live snapshot, and active notifications are relayed while present. SysNest lists only apps with a launcher activity. Android may require tapping a SysNest notification to open an app when SysNest is in the background. The screen preview is sent over HTTPS and is not recorded or stored on disk. The browser keeps only its current in-memory view; it is cleared when closed or refreshed, then can be repopulated from the phone's local SMS inbox. MMS is not currently supported.

iOS does not allow third-party apps to read or reply to SMS or inspect notifications from other apps. The SysNest web interface can still display live Android relay data when signed in to the same server.
