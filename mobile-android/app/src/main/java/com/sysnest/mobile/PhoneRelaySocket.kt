package com.sysnest.mobile

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.content.pm.PackageManager
import android.content.pm.ResolveInfo
import android.provider.Telephony
import android.telephony.SmsManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit
import java.util.concurrent.ConcurrentHashMap

object PhoneRelaySocket {
    private const val TAG = "SysNestPhoneRelay"
    private const val SMS_SENT_ACTION = "com.sysnest.mobile.SMS_SENT"
    private val client = OkHttpClient.Builder()
        .pingInterval(25, TimeUnit.SECONDS)
        .build()
    @Volatile private var socket: WebSocket? = null
    @Volatile private var connecting = false
    private val pendingSmsParts = ConcurrentHashMap<String, MutableMap<Int, Boolean>>()

    @Synchronized
    fun connect(context: Context) {
        if (connecting || socket != null) return
        val token = SecureTokenStore.read(context) ?: return
        val serverUrl = context.getSharedPreferences("sysnest_prefs", Context.MODE_PRIVATE)
            .getString("server_url", null) ?: return
        val base = serverUrl.toHttpUrlOrNull() ?: return
        if (base.scheme != "https") {
            Log.w(TAG, "Phone relay requires HTTPS.")
            return
        }

        val wsUrl = base.newBuilder()
            .scheme("wss")
            .encodedPath("/ws")
            .query(null)
            .addQueryParameter("token", token)
            .addQueryParameter("platform", "Mobile")
            .addQueryParameter("phoneRelay", "1")
            .addQueryParameter("deviceId", SecureTokenStore.deviceId(context))
            .build()
        connecting = true
        socket = client.newWebSocket(
            Request.Builder().url(wsUrl).build(),
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    connecting = false
                    sendSmsSnapshot(context.applicationContext)
                    PhoneNotificationListener.sendActiveNotifications()
                    sendLaunchableApps(context.applicationContext)
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    try {
                        val packet = JSONObject(text)
                        when (packet.optString("type")) {
                            "phone:send" -> {
                                val payload = packet.optJSONObject("payload") ?: return
                                sendSmsCommand(
                                    context.applicationContext,
                                    payload.optString("id"),
                                    payload.optString("recipient"),
                                    payload.optString("text"),
                                )
                            }
                            "phone:launch-app" -> {
                                val payload = packet.optJSONObject("payload") ?: return
                                launchApp(
                                    context.applicationContext,
                                    payload.optString("id"),
                                    payload.optString("packageName"),
                                )
                            }
                            "phone:request-snapshot" -> {
                                sendSmsSnapshot(context.applicationContext)
                                PhoneNotificationListener.sendActiveNotifications()
                                sendLaunchableApps(context.applicationContext)
                            }
                        }
                    } catch (error: Exception) {
                        Log.w(TAG, "Ignoring an invalid relay command.", error)
                    }
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    if (code == 4001) SecureTokenStore.clear(context)
                    synchronized(this@PhoneRelaySocket) {
                        if (socket === webSocket) socket = null
                        connecting = false
                    }
                }

                override fun onFailure(webSocket: WebSocket, error: Throwable, response: Response?) {
                    Log.w(TAG, "Phone relay connection failed.")
                    synchronized(this@PhoneRelaySocket) {
                        if (socket === webSocket) socket = null
                        connecting = false
                    }
                }
            },
        )
    }

    @Synchronized
    fun disconnect() {
        socket?.close(1000, "Phone relay stopped")
        socket = null
        connecting = false
    }

    fun sendSms(sourceId: String, address: String, body: String, date: Long, direction: String) {
        send(JSONObject().apply {
            put("type", "phone:sms")
            put("payload", JSONObject().apply {
                put("sourceId", sourceId)
                put("address", address)
                put("body", body)
                put("date", date)
                put("direction", direction)
            })
        })
    }

    fun sendNotification(
        sourceId: String,
        packageName: String,
        appName: String,
        title: String,
        body: String,
        date: Long,
    ) {
        send(JSONObject().apply {
            put("type", "phone:notification")
            put("payload", JSONObject().apply {
                put("sourceId", sourceId)
                put("packageName", packageName)
                put("appName", appName)
                put("title", title)
                put("body", body)
                put("date", date)
            })
        })
    }

    fun removeNotification(sourceId: String) {
        send(JSONObject().apply {
            put("type", "phone:notification-removed")
            put("payload", JSONObject().apply { put("sourceId", sourceId) })
        })
    }

    fun sendScreenCaptureStopped() {
        send(JSONObject().put("type", "phone:screen-stopped").put("payload", JSONObject()))
    }

    fun sendResult(id: String, ok: Boolean, error: String = "") {
        send(JSONObject().apply {
            put("type", "phone:send-result")
            put("payload", JSONObject().apply {
                put("id", id)
                put("ok", ok)
                put("error", error.take(300))
            })
        })
    }

    private fun sendLaunchableApps(context: Context) {
        val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val matches = queryLaunchableActivities(context.packageManager, intent)
            .mapNotNull { activity ->
                val packageName = activity.activityInfo?.packageName ?: return@mapNotNull null
                if (packageName == context.packageName) return@mapNotNull null
                packageName to activity.loadLabel(context.packageManager).toString().take(100)
            }
            .distinctBy { it.first }
            .sortedBy { it.second.lowercase() }
            .take(150)
        val apps = JSONArray()
        matches.forEach { (packageName, label) ->
            apps.put(JSONObject().put("packageName", packageName).put("label", label))
        }
        send(JSONObject().apply {
            put("type", "phone:apps")
            put("payload", JSONObject().put("apps", apps))
        })
    }

    @Suppress("DEPRECATION")
    private fun queryLaunchableActivities(packageManager: PackageManager, intent: Intent): List<ResolveInfo> =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            packageManager.queryIntentActivities(intent, PackageManager.ResolveInfoFlags.of(0))
        } else {
            packageManager.queryIntentActivities(intent, 0)
        }

    private fun launchApp(context: Context, id: String, packageName: String) {
        if (id.isBlank() || packageName.isBlank()) return
        val launchIntent = context.packageManager.getLaunchIntentForPackage(packageName)
        if (launchIntent == null) {
            sendAppLaunchResult(id, packageName, false, "Application introuvable ou non ouvrable.")
            return
        }
        launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            if (MainActivity.isVisible) {
                context.startActivity(launchIntent)
                sendAppLaunchResult(id, packageName, true)
                return
            }

            val channelId = "sysnest_app_launch"
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val manager = context.getSystemService(android.app.NotificationManager::class.java)
                manager.createNotificationChannel(
                    android.app.NotificationChannel(
                        channelId,
                        "Ouverture d’applications",
                        android.app.NotificationManager.IMPORTANCE_HIGH,
                    ),
                )
            }
            val label = context.packageManager.getApplicationLabel(
                context.packageManager.getApplicationInfo(packageName, 0),
            ).toString()
            val pendingIntent = PendingIntent.getActivity(
                context,
                id.hashCode(),
                launchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            NotificationManagerCompat.from(context).notify(
                id.hashCode(),
                NotificationCompat.Builder(context, channelId)
                    .setSmallIcon(android.R.drawable.ic_menu_view)
                    .setContentTitle("Ouvrir $label")
                    .setContentText("Touchez cette notification pour ouvrir l’application.")
                    .setContentIntent(pendingIntent)
                    .setAutoCancel(true)
                    .build(),
            )
            sendAppLaunchResult(id, packageName, true, "Touchez la notification SysNest sur le téléphone pour ouvrir l’application.")
        } catch (error: Exception) {
            sendAppLaunchResult(id, packageName, false, error.message ?: "Android a refusé l’ouverture de l’application.")
        }
    }

    private fun sendAppLaunchResult(id: String, packageName: String, ok: Boolean, message: String = "") {
        send(JSONObject().apply {
            put("type", "phone:app-launch-result")
            put("payload", JSONObject().apply {
                put("id", id)
                put("packageName", packageName)
                put("ok", ok)
                put("error", message.take(300))
            })
        })
    }

    fun sendSmsCommand(context: Context, id: String, recipient: String, text: String) {
        if (id.isBlank() || recipient.isBlank() || text.isBlank()) {
            sendResult(id, false, "Numéro ou texte SMS invalide.")
            return
        }
        var messageUri: android.net.Uri? = null
        try {
            val manager = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                context.getSystemService(SmsManager::class.java)
            } else {
                @Suppress("DEPRECATION")
                SmsManager.getDefault()
            } ?: throw IllegalStateException("Service SMS indisponible.")
            val parts = manager.divideMessage(text)
            val sentAt = System.currentTimeMillis()
            val outboxUri = context.contentResolver.insert(
                Telephony.Sms.Outbox.CONTENT_URI,
                android.content.ContentValues().apply {
                    put(Telephony.Sms.ADDRESS, recipient)
                    put(Telephony.Sms.BODY, text)
                    put(Telephony.Sms.DATE, sentAt)
                    put(Telephony.Sms.READ, 1)
                    put(Telephony.Sms.TYPE, Telephony.Sms.MESSAGE_TYPE_QUEUED)
                },
            ) ?: throw IllegalStateException("Impossible de créer le SMS dans la boîte d’envoi.")
            messageUri = outboxUri
            val sentIntents = ArrayList<PendingIntent>(parts.size)
            parts.indices.forEach { index ->
                val sentIntent = Intent(context, SmsSentReceiver::class.java).apply {
                    action = SMS_SENT_ACTION
                    putExtra("command_id", id)
                    putExtra("segment_index", index)
                    putExtra("message_uri", outboxUri.toString())
                    putExtra("recipient", recipient)
                    putExtra("text", text)
                    putExtra("sent_at", sentAt)
                    putExtra("segment_count", parts.size)
                }
                sentIntents.add(
                    PendingIntent.getBroadcast(
                        context,
                        31 * id.hashCode() + index,
                        sentIntent,
                        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                    ),
                )
            }
            pendingSmsParts[id] = HashMap()
            manager.sendMultipartTextMessage(recipient, null, parts, sentIntents, null)
        } catch (error: Exception) {
            pendingSmsParts.remove(id)
            messageUri?.let {
                context.contentResolver.update(
                    it,
                    android.content.ContentValues().apply {
                        put(Telephony.Sms.TYPE, Telephony.Sms.MESSAGE_TYPE_FAILED)
                    },
                    null,
                    null,
                )
            }
            sendResult(id, false, error.message ?: "Android n’a pas pu démarrer l’envoi SMS.")
        }
    }

    fun onSmsSent(context: Context, intent: Intent, resultCode: Int) {
        val id = intent.getStringExtra("command_id") ?: return
        val ok = resultCode == android.app.Activity.RESULT_OK
        val index = intent.getIntExtra("segment_index", 0)
        val segmentCount = intent.getIntExtra("segment_count", 1)
        val results = pendingSmsParts[id] ?: return
        val allSegmentsReported = synchronized(results) {
            results[index] = ok
            results.size >= segmentCount
        }
        if (!allSegmentsReported) return
        pendingSmsParts.remove(id)
        val allSegmentsSent = synchronized(results) { results.values.all { it } }
        val messageUri = intent.getStringExtra("message_uri")
        if (messageUri != null) {
            context.contentResolver.update(
                android.net.Uri.parse(messageUri),
                android.content.ContentValues().apply {
                    put(
                        Telephony.Sms.TYPE,
                        if (allSegmentsSent) Telephony.Sms.MESSAGE_TYPE_SENT else Telephony.Sms.MESSAGE_TYPE_FAILED,
                    )
                    put(Telephony.Sms.DATE_SENT, System.currentTimeMillis())
                },
                null,
                null,
            )
        }
        sendResult(id, allSegmentsSent, if (allSegmentsSent) "" else "Android a signalé un échec d’envoi SMS.")
        if (allSegmentsSent) {
            val sourceId = messageUri?.substringAfterLast('/') ?: "sent-$id"
            sendSms(
                sourceId,
                intent.getStringExtra("recipient") ?: "",
                intent.getStringExtra("text") ?: "",
                intent.getLongExtra("sent_at", System.currentTimeMillis()),
                "outgoing",
            )
        }
    }

    private fun send(packet: JSONObject): Boolean {
        val current = socket ?: return false
        return current.send(packet.toString())
    }

    private fun sendSmsSnapshot(context: Context) {
        if (Telephony.Sms.getDefaultSmsPackage(context) != context.packageName) return
        try {
            val cursor = context.contentResolver.query(
                Telephony.Sms.CONTENT_URI,
                arrayOf(Telephony.Sms._ID, Telephony.Sms.ADDRESS, Telephony.Sms.BODY, Telephony.Sms.DATE, Telephony.Sms.TYPE),
                null,
                null,
                "${Telephony.Sms.DATE} DESC",
            ) ?: return
            cursor.use {
                var sent = 0
                while (it.moveToNext() && sent < 300) {
                    val id = it.getLong(0).toString()
                    val address = it.getString(1) ?: ""
                    val body = it.getString(2) ?: ""
                    val date = it.getLong(3)
                    val type = it.getInt(4)
                    val direction = if (
                        type == Telephony.Sms.MESSAGE_TYPE_SENT ||
                        type == Telephony.Sms.MESSAGE_TYPE_OUTBOX ||
                        type == Telephony.Sms.MESSAGE_TYPE_QUEUED ||
                        type == Telephony.Sms.MESSAGE_TYPE_FAILED
                    ) "outgoing" else "incoming"
                    sendSms(id, address, body, date, direction)
                    sent += 1
                }
            }
        } catch (error: SecurityException) {
            Log.w(TAG, "SMS history permission is not available.", error)
        }
    }

}
