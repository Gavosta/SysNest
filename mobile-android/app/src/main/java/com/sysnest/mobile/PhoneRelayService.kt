package com.sysnest.mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat

class PhoneRelayService : Service() {
    private val handler = Handler(Looper.getMainLooper())
    private val reconnectTask = object : Runnable {
        override fun run() {
            if (SecureTokenStore.read(this@PhoneRelayService) == null) {
                stopSelf()
                return
            }
            PhoneRelaySocket.connect(this@PhoneRelayService)
            handler.postDelayed(this, 8_000)
        }
    }

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
        startForeground(NOTIFICATION_ID, buildNotification())
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        handler.removeCallbacks(reconnectTask)
        handler.post(reconnectTask)
        return START_STICKY
    }

    override fun onDestroy() {
        handler.removeCallbacks(reconnectTask)
        PhoneRelaySocket.disconnect()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Relais téléphone SysNest",
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = "Connexion sécurisée pour les SMS et notifications en direct."
        }
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
    }

    private fun buildNotification(): Notification =
        NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setContentTitle("SysNest — relais téléphone")
            .setContentText("Service de relais activé")
            .setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .build()

    companion object {
        private const val CHANNEL_ID = "sysnest_phone_relay"
        private const val NOTIFICATION_ID = 6432
    }
}
