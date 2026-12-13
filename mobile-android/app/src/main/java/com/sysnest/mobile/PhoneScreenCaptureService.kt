package com.sysnest.mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.app.Activity
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.util.DisplayMetrics
import android.util.Log
import android.view.WindowManager
import androidx.core.app.NotificationCompat
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.io.ByteArrayOutputStream
import java.util.concurrent.TimeUnit
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class PhoneScreenCaptureService : Service() {
    private val captureThread = HandlerThread("SysNestScreenCapture")
    private lateinit var captureHandler: Handler
    private var projection: MediaProjection? = null
    private var imageReader: ImageReader? = null
    private var virtualDisplay: VirtualDisplay? = null
    private val uploadInProgress = AtomicBoolean(false)
    private var lastUploadStartedAt = 0L
    private val uploadExecutor = Executors.newSingleThreadExecutor()
    private val httpClient = OkHttpClient.Builder()
        .callTimeout(5, TimeUnit.SECONDS)
        .build()

    private val projectionCallback = object : MediaProjection.Callback() {
        override fun onStop() {
            stopSelf()
        }
    }

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
        captureThread.start()
        captureHandler = Handler(captureThread.looper)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent == null) {
            stopSelf()
            return START_NOT_STICKY
        }

        val resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED)
        @Suppress("DEPRECATION")
        val resultData: Intent? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
        } else {
            intent.getParcelableExtra(EXTRA_RESULT_DATA)
        }
        if (resultCode != Activity.RESULT_OK || resultData == null) {
            stopSelf()
            return START_NOT_STICKY
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                buildNotification(),
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION,
            )
        } else {
            startForeground(NOTIFICATION_ID, buildNotification())
        }
        startCapture(resultCode, resultData)
        return START_NOT_STICKY
    }

    private fun startCapture(resultCode: Int, resultData: Intent) {
        try {
            val manager = getSystemService(MediaProjectionManager::class.java)
            projection = manager.getMediaProjection(resultCode, resultData).also {
                it.registerCallback(projectionCallback, captureHandler)
            }

            val metrics = DisplayMetrics()
            @Suppress("DEPRECATION")
            (getSystemService(WINDOW_SERVICE) as WindowManager).defaultDisplay.getRealMetrics(metrics)
            val scale = minOf(1f, 720f / metrics.widthPixels.toFloat())
            val width = (metrics.widthPixels * scale).toInt().coerceAtLeast(1)
            val height = (metrics.heightPixels * scale).toInt().coerceAtLeast(1)
            val densityDpi = (metrics.densityDpi * scale).toInt().coerceAtLeast(1)

            imageReader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2).also { reader ->
                reader.setOnImageAvailableListener({ source ->
                    val image = source.acquireLatestImage() ?: return@setOnImageAvailableListener
                    image.use { uploadFrame(it) }
                }, captureHandler)
            }
            virtualDisplay = projection?.createVirtualDisplay(
                "SysNestPhoneScreen",
                width,
                height,
                densityDpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                imageReader?.surface,
                null,
                captureHandler,
            )
        } catch (error: Exception) {
            Log.w(TAG, "Could not start screen capture.", error)
            stopSelf()
        }
    }

    private fun uploadFrame(image: Image) {
        val now = System.currentTimeMillis()
        if (now - lastUploadStartedAt < FRAME_INTERVAL_MS) return
        if (!uploadInProgress.compareAndSet(false, true)) return
        lastUploadStartedAt = now
        val jpeg = try {
            imageToJpeg(image)
        } catch (error: Exception) {
            uploadInProgress.set(false)
            Log.w(TAG, "Could not encode a screen frame.", error)
            return
        }

        if (jpeg.isEmpty() || jpeg.size > MAX_FRAME_BYTES) {
            uploadInProgress.set(false)
            return
        }

        uploadExecutor.execute {
            try {
                val token = SecureTokenStore.read(this) ?: return@execute
                val serverUrl = getSharedPreferences("sysnest_prefs", MODE_PRIVATE)
                    .getString("server_url", null) ?: return@execute
                val endpoint = serverUrl.toHttpUrlOrNull()
                    ?.newBuilder()
                    ?.encodedPath("/api/mobile/phone/display")
                    ?.query(null)
                    ?.build()
                    ?: return@execute
                val request = Request.Builder()
                    .url(endpoint)
                    .header("Authorization", "Bearer $token")
                    .post(jpeg.toRequestBody("image/jpeg".toMediaType()))
                    .build()
                httpClient.newCall(request).execute().use { response ->
                    if (!response.isSuccessful) {
                        Log.w(TAG, "Screen frame upload rejected with HTTP ${response.code}.")
                    }
                }
            } catch (error: Exception) {
                Log.w(TAG, "Screen frame upload failed.")
            } finally {
                uploadInProgress.set(false)
            }
        }
    }

    private fun imageToJpeg(image: Image): ByteArray {
        val plane = image.planes[0]
        val pixelStride = plane.pixelStride
        val rowStride = plane.rowStride
        val paddedWidth = image.width + (rowStride - pixelStride * image.width) / pixelStride
        val paddedBitmap = Bitmap.createBitmap(paddedWidth, image.height, Bitmap.Config.ARGB_8888)
        paddedBitmap.copyPixelsFromBuffer(plane.buffer)
        val croppedBitmap = if (paddedWidth == image.width) {
            paddedBitmap
        } else {
            Bitmap.createBitmap(paddedBitmap, 0, 0, image.width, image.height)
        }
        if (croppedBitmap !== paddedBitmap) paddedBitmap.recycle()

        return try {
            ByteArrayOutputStream().use { output ->
                croppedBitmap.compress(Bitmap.CompressFormat.JPEG, 45, output)
                output.toByteArray()
            }
        } finally {
            croppedBitmap.recycle()
        }
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Partage d’écran SysNest",
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = "Indique que l’écran Android est partagé avec SysNest."
        }
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
    }

    private fun buildNotification(): Notification =
        NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_menu_view)
            .setContentTitle("SysNest — partage d’écran")
            .setContentText("L’écran est transmis à votre session SysNest.")
            .setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .build()

    override fun onDestroy() {
        PhoneRelaySocket.sendScreenCaptureStopped()
        virtualDisplay?.release()
        imageReader?.close()
        projection?.unregisterCallback(projectionCallback)
        projection?.stop()
        captureThread.quitSafely()
        uploadExecutor.shutdownNow()
        httpClient.dispatcher.cancelAll()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } else {
            @Suppress("DEPRECATION")
            stopForeground(true)
        }
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        const val EXTRA_RESULT_CODE = "screen_result_code"
        const val EXTRA_RESULT_DATA = "screen_result_data"
        private const val TAG = "SysNestScreenCapture"
        private const val CHANNEL_ID = "sysnest_screen_capture"
        private const val NOTIFICATION_ID = 6433
        private const val MAX_FRAME_BYTES = 900_000
        private const val FRAME_INTERVAL_MS = 1_000L
    }
}
