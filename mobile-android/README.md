# SysNest Android phone relay

The phone relay streams SMS and active Android notifications to the signed-in SysNest account over HTTPS/WebSocket. SysNest does not save message or notification content; it is held only in connected clients' memory. SMS replies are sent only while the Android relay is online and are never queued by the server.

## Setup

1. Connect the app to the SysNest HTTPS address, preferably the Tailscale HTTPS URL. HTTP connections cannot relay phone content.
2. Sign in with the SysNest account that should receive the live events.
3. Choose **App SMS** and accept making SysNest the default SMS app.
4. Choose **Alertes** in Android settings and allow SysNest notification access.
5. Keep the relay service running; Android shows an ongoing notification while it is active.

The native SMS inbox remains on the phone. The dashboard can show the latest 300 SMS from that inbox when it requests a live snapshot, and active notifications are relayed while present. The browser keeps only its current in-memory view; it is cleared when closed or refreshed, then can be repopulated from the phone's local SMS inbox. MMS is not currently supported.

iOS does not allow third-party apps to read or reply to SMS or inspect notifications from other apps. The SysNest web interface can still display live Android relay data when signed in to the same server.
