package com.sysnest.mobile

import android.annotation.SuppressLint
import android.content.Intent
import android.net.Uri
import android.app.role.RoleManager
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.provider.Telephony
import android.provider.Settings
import android.webkit.CookieManager
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewAssetLoader
import androidx.appcompat.app.AlertDialog
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.app.NotificationManagerCompat
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONObject
import java.io.File
import java.net.UnknownHostException
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var urlInput: EditText
    private lateinit var userInput: EditText
    private lateinit var passwordInput: EditText
    private lateinit var relayStatus: TextView
    private lateinit var webBundleUpdater: WebBundleUpdater
    private lateinit var webAssetLoader: WebViewAssetLoader
    private var localBundleAvailable = false
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var pairingPermissionsPending = false
    private var awaitingNotificationSettings = false
    private var notificationPermissionRequested = false
    private var smsRoleRequestCompleted = false
    private val loginExecutor = Executors.newSingleThreadExecutor()

    private val smsRoleLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) {
        updateSmsRoleStatus()
        if (pairingPermissionsPending) {
            smsRoleRequestCompleted = true
            continuePairingPermissions()
        }
    }

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) {
        notificationPermissionRequested = true
        if (pairingPermissionsPending) continuePairingPermissions()
    }

    private val screenCaptureLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        val data = result.data
        if (result.resultCode == RESULT_OK && data != null) {
            val captureIntent = Intent(this, PhoneScreenCaptureService::class.java).apply {
                putExtra(PhoneScreenCaptureService.EXTRA_RESULT_CODE, result.resultCode)
                putExtra(PhoneScreenCaptureService.EXTRA_RESULT_DATA, data)
            }
            ContextCompat.startForegroundService(this, captureIntent)
            relayStatus.text = "Partage d’écran actif. Vous pouvez revenir à SysNest."
        } else {
            relayStatus.text = "Autorisation de partage d’écran refusée."
        }
    }

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val results = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
        filePathCallback?.onReceiveValue(results)
        filePathCallback = null
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        webView = findViewById(R.id.webView)
        urlInput = findViewById(R.id.urlInput)
        userInput = findViewById(R.id.userInput)
        passwordInput = findViewById(R.id.passwordInput)
        relayStatus = findViewById(R.id.relayStatus)
        webBundleUpdater = WebBundleUpdater(this)
        try {
            webBundleUpdater.ensureInstalled()
            localBundleAvailable = true
        } catch (_: Exception) {
            localBundleAvailable = false
        }
        webAssetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/ota/", WebViewAssetLoader.InternalStoragePathHandler(this, webBundleUpdater.webRoot))
            .build()
        val connectButton: Button = findViewById(R.id.connectButton)
        val smsInboxButton: Button = findViewById(R.id.smsInboxButton)
        val loginButton: Button = findViewById(R.id.loginButton)
        val smsRoleButton: Button = findViewById(R.id.smsRoleButton)
        val notificationAccessButton: Button = findViewById(R.id.notificationAccessButton)
        val relayLogoutButton: Button = findViewById(R.id.relayLogoutButton)
        val screenShareButton: Button = findViewById(R.id.screenShareButton)
        val stopScreenShareButton: Button = findViewById(R.id.stopScreenShareButton)

        val prefs = getSharedPreferences("sysnest_prefs", MODE_PRIVATE)
        val storedUrl = prefs.getString("server_url", "").orEmpty()
        val savedHost = storedUrl.toHttpUrlOrNull()?.host
        val savedUrl = if (savedHost.equals("sysnest-windows.tailnet-home.ts.net", ignoreCase = true)) {
            prefs.edit().remove("server_url").apply()
            ""
        } else {
            storedUrl
        }
        urlInput.setText(savedUrl)
        userInput.setText(prefs.getString("sysnest_username", "").orEmpty())

        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(webView, true)

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            userAgentString = "$userAgentString SysNestMobile/1.0"
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest?,
            ): android.webkit.WebResourceResponse? {
                val url = request?.url ?: return null
                return webAssetLoader.shouldInterceptRequest(url)
            }

            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                return false
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: android.webkit.WebResourceError?,
            ) {
                super.onReceivedError(view, request, error)
                if (request?.isForMainFrame != true) return
                val host = request.url.host.orEmpty()
                relayStatus.text = if (error?.errorCode == WebViewClient.ERROR_HOST_LOOKUP) {
                    "Serveur introuvable : $host. Vérifiez le nom Tailscale et que Windows et Android sont connectés au même réseau Tailscale."
                } else {
                    "Impossible de joindre SysNest à $host. Vérifiez l’adresse et la connexion réseau."
                }
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                CookieManager.getInstance().flush()
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                this@MainActivity.filePathCallback?.onReceiveValue(null)
                this@MainActivity.filePathCallback = filePathCallback
                val intent = fileChooserParams?.createIntent() ?: Intent(Intent.ACTION_GET_CONTENT).apply {
                    type = "*/*"
                    addCategory(Intent.CATEGORY_OPENABLE)
                }
                fileChooserLauncher.launch(intent)
                return true
            }
        }

        connectButton.setOnClickListener {
            val normalized = normalizeSecureServerUrl(urlInput.text.toString())
            if (normalized == null) {
                relayStatus.text = "Saisissez l’adresse HTTPS exacte affichée dans SysNest sur Windows ou dans Tailscale."
                return@setOnClickListener
            }
            val oldUrl = prefs.getString("server_url", null)
            if (oldUrl != null && oldUrl != normalized) {
                SecureTokenStore.clear(this)
                stopService(Intent(this, PhoneScreenCaptureService::class.java))
                stopService(Intent(this, PhoneRelayService::class.java))
                PhoneRelaySocket.disconnect()
            }
            prefs.edit().putString("server_url", normalized).apply()
            urlInput.setText(normalized)
            relayStatus.text = "Adresse enregistrée. Connexion à SysNest…"
            loadAppWebUi()
            checkForWebUpdate(normalized)
        }

        loginButton.setOnClickListener { loginPhoneRelay() }
        smsInboxButton.setOnClickListener { startActivity(Intent(this, SmsInboxActivity::class.java)) }
        smsRoleButton.setOnClickListener { requestSmsRole() }
        notificationAccessButton.setOnClickListener {
            awaitingNotificationSettings = true
            startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
        }
        relayLogoutButton.setOnClickListener {
            SecureTokenStore.clear(this)
            stopService(Intent(this, PhoneScreenCaptureService::class.java))
            stopService(Intent(this, PhoneRelayService::class.java))
            PhoneRelaySocket.disconnect()
            relayStatus.text = "Relais téléphone déconnecté"
        }
        screenShareButton.setOnClickListener {
            if (SecureTokenStore.read(this) == null) {
                relayStatus.text = "Connectez d’abord le relais SysNest avant le partage d’écran."
                return@setOnClickListener
            }
            val manager = getSystemService(MediaProjectionManager::class.java)
            screenCaptureLauncher.launch(manager.createScreenCaptureIntent())
        }
        stopScreenShareButton.setOnClickListener {
            stopService(Intent(this, PhoneScreenCaptureService::class.java))
            relayStatus.text = "Partage d’écran arrêté."
        }
        if (SecureTokenStore.read(this) != null) {
            relayStatus.text = "Connexion mémorisée. Reconnexion automatique au relais SysNest."
            ContextCompat.startForegroundService(this, Intent(this, PhoneRelayService::class.java))
        } else {
            updateSmsRoleStatus()
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) webView.goBack() else finish()
            }
        })

        if (savedUrl.isNotBlank()) {
            loadAppWebUi()
            checkForWebUpdate(savedUrl)
        }
        else relayStatus.text = "Entrez l’adresse HTTPS exacte de SysNest sur Windows pour connecter ce téléphone."
        if (intent.action == Intent.ACTION_SENDTO) {
            val recipient = intent.data?.schemeSpecificPart
            startActivity(
                Intent(this, SmsInboxActivity::class.java)
                    .putExtra("recipient", recipient)
                    .putExtra(Intent.EXTRA_TEXT, intent.getStringExtra(Intent.EXTRA_TEXT)),
            )
        }
    }

    private fun loginPhoneRelay() {
        val normalizedServerUrl = normalizeSecureServerUrl(urlInput.text.toString())
        val base = normalizedServerUrl?.toHttpUrlOrNull()
        if (base == null) {
            relayStatus.text = "Le relais SMS exige une URL HTTPS (ex. Tailscale)."
            return
        }
        val username = userInput.text.toString().trim()
        val password = passwordInput.text.toString()
        if (username.isEmpty() || password.isEmpty()) {
            relayStatus.text = "Saisissez votre compte SysNest et son mot de passe."
            return
        }

        val prefs = getSharedPreferences("sysnest_prefs", MODE_PRIVATE)
        if (prefs.getString("server_url", null)?.trimEnd('/') != normalizedServerUrl) {
            SecureTokenStore.clear(this)
            stopService(Intent(this, PhoneScreenCaptureService::class.java))
            stopService(Intent(this, PhoneRelayService::class.java))
            PhoneRelaySocket.disconnect()
        }
        prefs.edit().putString("server_url", normalizedServerUrl).apply()
        loadAppWebUi()
        relayStatus.text = "Connexion sécurisée à SysNest…"
        val loginUrl = base.newBuilder().encodedPath("/api/auth/login").query(null).build()
        val requestBody = JSONObject()
            .put("username", username)
            .put("password", password)
            .put("platform", "Mobile")
            .toString()
            .toRequestBody("application/json; charset=utf-8".toMediaType())
        loginExecutor.execute {
            try {
                val response = OkHttpClient().newCall(
                    Request.Builder().url(loginUrl).post(requestBody).build(),
                ).execute()
                val payload = response.body?.string().orEmpty()
                val parsed = JSONObject(payload)
                if (!response.isSuccessful) {
                    throw IllegalStateException(parsed.optString("error", "Connexion refusée."))
                }
                val token = parsed.optString("token")
                if (token.isBlank()) throw IllegalStateException("Le serveur n’a pas renvoyé de session.")
                SecureTokenStore.save(this, token)
                runOnUiThread {
                    prefs.edit().putString("sysnest_username", username).apply()
                    passwordInput.text.clear()
                    ContextCompat.startForegroundService(this, Intent(this, PhoneRelayService::class.java))
                    relayStatus.text = "Connexion mémorisée. Autorisez les accès Android demandés pour activer SMS et notifications."
                    Toast.makeText(this, "Téléphone connecté à SysNest.", Toast.LENGTH_SHORT).show()
                    requestPhoneAccessAfterPairing()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    relayStatus.text = connectionErrorMessage(error, normalizedServerUrl)
                }
            }
        }
    }

    private fun normalizeSecureServerUrl(raw: String): String? {
        val value = raw.trim()
        if (value.isEmpty()) return null
        val candidate = if (value.startsWith("https://", ignoreCase = true)) value else "https://$value"
        val parsed = candidate.toHttpUrlOrNull() ?: return null
        if (parsed.scheme != "https" || parsed.host.isBlank()) return null
        return parsed.newBuilder().encodedPath("/").query(null).fragment(null).build().toString().trimEnd('/')
    }

    private fun loadAppWebUi() {
        val serverUrl = getSharedPreferences("sysnest_prefs", MODE_PRIVATE)
            .getString("server_url", "")
            .orEmpty()
            .trimEnd('/')
        if (!localBundleAvailable) {
            if (serverUrl.isNotBlank()) webView.loadUrl(serverUrl)
            return
        }
        val indexFile = File(webBundleUpdater.webRoot, "index.html")
        if (!indexFile.isFile) {
            relayStatus.text = "L’interface SysNest intégrée est introuvable. Réinstallez l’application."
            return
        }
        if (serverUrl.isBlank()) return

        val appAssetBase = "https://appassets.androidplatform.net/ota/"
        val escapedServerUrl = serverUrl.replace("&", "&amp;").replace("\"", "&quot;")
        val originalHtml = indexFile.readText()
        val withServerBase = originalHtml.replaceFirst(
            Regex("<head([^>]*)>"),
            "<head$1><base href=\"$escapedServerUrl/\">",
        )
        val localAssets = withServerBase
            .replace("src=\"./assets/", "src=\"${appAssetBase}assets/")
            .replace("href=\"./assets/", "href=\"${appAssetBase}assets/")
            .replace("src=\"/assets/", "src=\"${appAssetBase}assets/")
            .replace("href=\"/assets/", "href=\"${appAssetBase}assets/")
        webView.loadDataWithBaseURL(appAssetBase, localAssets, "text/html", "UTF-8", null)
    }

    private fun checkForWebUpdate(serverUrl: String) {
        if (!localBundleAvailable) return
        loginExecutor.execute {
            try {
                val update = webBundleUpdater.checkForUpdate(serverUrl.trimEnd('/'))
                if (update != null) {
                    runOnUiThread {
                        AlertDialog.Builder(this)
                            .setTitle("Mise à jour SysNest disponible")
                            .setMessage("Mettre à jour l’interface vers ${update.version} ?\n\n${update.notes.take(700)}")
                            .setNegativeButton("Plus tard", null)
                            .setPositiveButton("Mettre à jour") { _, _ ->
                                relayStatus.text = "Téléchargement de l’interface SysNest ${update.version}…"
                                loginExecutor.execute {
                                    try {
                                        webBundleUpdater.apply(update)
                                        runOnUiThread {
                                            relayStatus.text = "Interface SysNest mise à jour en ${update.version}."
                                            loadAppWebUi()
                                        }
                                    } catch (error: Exception) {
                                        runOnUiThread {
                                            relayStatus.text = error.message ?: "Échec de la mise à jour OTA SysNest."
                                        }
                                    }
                                }
                            }
                            .show()
                    }
                }
            } catch (error: Exception) {
                runOnUiThread {
                    relayStatus.text = error.message ?: "Vérification de la mise à jour SysNest impossible."
                }
            }
        }
    }

    private fun connectionErrorMessage(error: Exception, serverUrl: String): String {
        val unknownHost = generateSequence(error as Throwable?) { it.cause }
            .filterIsInstance<UnknownHostException>()
            .firstOrNull()
        if (unknownHost != null) {
            val host = serverUrl.toHttpUrlOrNull()?.host.orEmpty()
            return "Serveur introuvable : $host. Vérifiez l’adresse Tailscale de Windows et que les deux appareils sont connectés au même réseau Tailscale."
        }
        return error.message ?: "Connexion au relais impossible."
    }

    private fun requestPhoneAccessAfterPairing() {
        pairingPermissionsPending = true
        notificationPermissionRequested = false
        smsRoleRequestCompleted = false
        continuePairingPermissions()
    }

    private fun continuePairingPermissions() {
        if (!pairingPermissionsPending) return
        if (Telephony.Sms.getDefaultSmsPackage(this) != packageName && !smsRoleRequestCompleted) {
            requestSmsRole()
            return
        }
        if (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) !=
            android.content.pm.PackageManager.PERMISSION_GRANTED &&
            !notificationPermissionRequested
        ) {
            notificationPermissionLauncher.launch(android.Manifest.permission.POST_NOTIFICATIONS)
            return
        }
        if (!hasNotificationAccess()) {
            AlertDialog.Builder(this)
                .setTitle("Autoriser les notifications")
                .setMessage("Pour afficher les notifications du téléphone dans SysNest sur Windows, activez l’accès aux notifications pour SysNest dans les réglages Android.")
                .setPositiveButton("Ouvrir les réglages") { _, _ ->
                    awaitingNotificationSettings = true
                    startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
                }
                .setNegativeButton("Plus tard") { _, _ ->
                    finishPairingPermissions("Connexion mémorisée. L’accès aux notifications peut être activé plus tard.")
                }
                .setOnCancelListener {
                    finishPairingPermissions("Connexion mémorisée. L’accès aux notifications peut être activé plus tard.")
                }
                .show()
            return
        }
        finishPairingPermissions("Téléphone connecté. Connexion mémorisée et relais actif.")
    }

    private fun finishPairingPermissions(message: String) {
        pairingPermissionsPending = false
        val smsNote = if (Telephony.Sms.getDefaultSmsPackage(this) == packageName) {
            ""
        } else {
            " Les SMS nécessitent SysNest comme application SMS par défaut."
        }
        relayStatus.text = message + smsNote
    }

    private fun hasNotificationAccess(): Boolean =
        NotificationManagerCompat.getEnabledListenerPackages(this).contains(packageName)

    private fun requestSmsRole() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val roleManager = getSystemService(RoleManager::class.java)
            if (roleManager == null || !roleManager.isRoleAvailable(RoleManager.ROLE_SMS)) {
                val message = "Le rôle SMS n’est pas disponible sur cet appareil."
                if (pairingPermissionsPending) {
                    smsRoleRequestCompleted = true
                    continuePairingPermissions()
                } else {
                    relayStatus.text = message
                }
                return
            }
            if (!roleManager.isRoleHeld(RoleManager.ROLE_SMS)) {
                smsRoleLauncher.launch(roleManager.createRequestRoleIntent(RoleManager.ROLE_SMS))
            } else {
                relayStatus.text = "SysNest est l’application SMS par défaut. Pour changer, utilisez Réglages Android > Applications par défaut > SMS."
            }
        } else {
            try {
                @Suppress("DEPRECATION")
                smsRoleLauncher.launch(
                    Intent(Telephony.Sms.Intents.ACTION_CHANGE_DEFAULT)
                        .putExtra(Telephony.Sms.Intents.EXTRA_PACKAGE_NAME, packageName),
                )
            } catch (error: Exception) {
                val message = error.message ?: "Impossible de demander le rôle SMS."
                if (pairingPermissionsPending) {
                    smsRoleRequestCompleted = true
                    continuePairingPermissions()
                } else {
                    relayStatus.text = message
                }
            }
        }
    }

    private fun updateSmsRoleStatus() {
        val isDefault = Telephony.Sms.getDefaultSmsPackage(this) == packageName
        val access = if (isDefault) "SMS autorisés." else "Autorisez SysNest comme application SMS par défaut."
        val remembered = if (SecureTokenStore.read(this) != null) "Connexion SysNest mémorisée. " else ""
        relayStatus.text = "$remembered$access"
    }

    override fun onDestroy() {
        loginExecutor.shutdown()
        super.onDestroy()
    }

    override fun onResume() {
        super.onResume()
        isVisible = true
        if (awaitingNotificationSettings) {
            awaitingNotificationSettings = false
            if (hasNotificationAccess()) {
                if (pairingPermissionsPending) continuePairingPermissions()
                else updateSmsRoleStatus()
            } else if (pairingPermissionsPending) {
                finishPairingPermissions("Connexion mémorisée. Activez l’accès aux notifications dans Réglages > Accès aux notifications.")
            } else {
                updateSmsRoleStatus()
            }
        }
    }

    override fun onPause() {
        isVisible = false
        super.onPause()
    }

    companion object {
        @Volatile
        var isVisible = false
            private set
    }
}
