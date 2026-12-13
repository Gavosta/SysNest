package com.sysnest.mobile

import android.content.BroadcastReceiver
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.os.Build
import android.provider.Telephony
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat

class SmsDeliverReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_DELIVER_ACTION) return
        val parts = Telephony.Sms.Intents.getMessagesFromIntent(intent)
        if (parts.isEmpty()) return

        val first = parts.first()
        val address = first.originatingAddress ?: return
        val body = parts.joinToString(separator = "") { it.messageBody.orEmpty() }
        val timestamp = first.timestampMillis
        try {
            val messageUri = context.contentResolver.insert(
                Telephony.Sms.Inbox.CONTENT_URI,
                ContentValues().apply {
                    put(Telephony.Sms.ADDRESS, address)
                    put(Telephony.Sms.BODY, body)
                    put(Telephony.Sms.DATE, timestamp)
                    put(Telephony.Sms.READ, 0)
                    put(Telephony.Sms.TYPE, Telephony.Sms.MESSAGE_TYPE_INBOX)
                },
            )
            PhoneRelaySocket.sendSms(
                messageUri?.lastPathSegment ?: "incoming-$timestamp",
                address,
                body,
                timestamp,
                "incoming",
            )
            notifyIncomingSms(context, address, body, timestamp)
        } catch (error: SecurityException) {
            Log.e("SysNestPhoneRelay", "Could not save an incoming SMS as the default SMS app.", error)
        }
    }

    private fun notifyIncomingSms(context: Context, address: String, body: String, timestamp: Long) {
        if (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, android.Manifest.permission.POST_NOTIFICATIONS) !=
            android.content.pm.PackageManager.PERMISSION_GRANTED
        ) return
        val manager = context.getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            manager.createNotificationChannel(
                NotificationChannel(
                    SMS_CHANNEL_ID,
                    "SMS entrants",
                    NotificationManager.IMPORTANCE_HIGH,
                ),
            )
        }
        val openInbox = PendingIntent.getActivity(
            context,
            timestamp.hashCode(),
            Intent(context, SmsInboxActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        manager.notify(
            timestamp.hashCode(),
            NotificationCompat.Builder(context, SMS_CHANNEL_ID)
                .setSmallIcon(android.R.drawable.sym_action_email)
                .setContentTitle("SMS de $address")
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setContentIntent(openInbox)
                .setAutoCancel(true)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .build(),
        )
    }

    companion object {
        private const val SMS_CHANNEL_ID = "sysnest_incoming_sms"
    }
}
