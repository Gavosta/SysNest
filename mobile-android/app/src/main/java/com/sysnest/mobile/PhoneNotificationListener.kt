package com.sysnest.mobile

import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Log

class PhoneNotificationListener : NotificationListenerService() {
    override fun onListenerConnected() {
        instance = this
        sendActiveNotifications()
    }

    override fun onListenerDisconnected() {
        if (instance === this) instance = null
    }

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        sendNotification(sbn)
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification) {
        PhoneRelaySocket.removeNotification(sbn.key.take(400))
    }

    private fun sendNotification(sbn: StatusBarNotification) {
        if (sbn.packageName == packageName) return
        try {
            val extras = sbn.notification.extras
            val title = extras.getCharSequence("android.title")?.toString().orEmpty().take(500)
            val body = (
                extras.getCharSequence("android.bigText")
                    ?: extras.getCharSequence("android.text")
                )?.toString().orEmpty().take(4000)
            val appName = packageManager.getApplicationLabel(
                packageManager.getApplicationInfo(sbn.packageName, 0),
            ).toString().take(200)
            PhoneRelaySocket.sendNotification(
                sbn.key.take(400),
                sbn.packageName.take(200),
                appName,
                title,
                body,
                sbn.postTime,
            )
        } catch (error: Exception) {
            Log.w("SysNestPhoneRelay", "Could not read a phone notification.", error)
        }
    }

    companion object {
        @Volatile private var instance: PhoneNotificationListener? = null

        fun sendActiveNotifications() {
            val listener = instance ?: return
            try {
                listener.activeNotifications.orEmpty().forEach(listener::sendNotification)
            } catch (error: SecurityException) {
                Log.w("SysNestPhoneRelay", "Notification access is no longer available.", error)
            }
        }
    }
}
