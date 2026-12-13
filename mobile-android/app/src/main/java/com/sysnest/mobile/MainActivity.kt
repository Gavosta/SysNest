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
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONObject
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var urlInput: EditText
    private lateinit var userInput: EditText
    private lateinit var passwordInput: EditText
    private lateinit var relayStatus: TextView
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private val loginExecutor = Executors.newSingleThreadExecutor()

    private val smsRoleLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) {
        updateSmsRoleStatus()
    }

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { }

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
        val connectButton: Button = findViewById(R.id.connectButton)
        val smsInboxButton: Button = findViewById(R.id.smsInboxButton)
        val loginButton: Button = findViewById(R.id.loginButton)
        val smsRoleButton: Button = findViewById(R.id.smsRoleButton)
        val notificationAccessButton: Button = findViewById(R.id.notificationAccessButton)
        val relayLogoutButton: Button = findViewById(R.id.relayLogoutButton)
        val screenShareButton: Button = findViewById(R.id.screenShareButton)
        val stopScreenShareButton: Button = findViewById(R.id.stopScreenShareButton)

        val prefs = getSharedPreferences("sysnest_prefs", MODE_PRIVATE)
        val savedUrl = prefs.getString("server_url", "https://sysnest-windows.tailnet-home.ts.net")
            ?: "https://sysnest-windows.tailnet-home.ts.net"
        urlInput.setText(savedUrl)

        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(webView, true)

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            userAgentString = "$userAgentString SysNestMobile/1.0"
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                return false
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
            val raw = urlInput.text.toString().trim()
            val normalized = when {
                raw.startsWith("https://") || raw.startsWith("http://") -> raw
                raw.isNotEmpty() -> "https://$raw"
                else -> ""
            }
            if (normalized.isEmpty()) {
                Toast.makeText(this, "Saisissez l'URL Tailscale ou IP locale Windows.", Toast.LENGTH_SHORT).show()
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
            webView.loadUrl(normalized)
        }

        loginButton.setOnClickListener { loginPhoneRelay() }
        smsInboxButton.setOnClickListener { startActivity(Intent(this, SmsInboxActivity::class.java)) }
        smsRoleButton.setOnClickListener { requestSmsRole() }
        notificationAccessButton.setOnClickListener {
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
        updateSmsRoleStatus()
        if (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) !=
            android.content.pm.PackageManager.PERMISSION_GRANTED
        ) {
            notificationPermissionLauncher.launch(android.Manifest.permission.POST_NOTIFICATIONS)
        }
        if (SecureTokenStore.read(this) != null) {
            ContextCompat.startForegroundService(this, Intent(this, PhoneRelayService::class.java))
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) webView.goBack() else finish()
            }
        })

        webView.loadUrl(savedUrl)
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
        val rawUrl = urlInput.text.toString().trim()
        val base = rawUrl.toHttpUrlOrNull()
        if (base == null || base.scheme != "https") {
            relayStatus.text = "Le relais SMS exige une URL HTTPS (ex. Tailscale)."
            return
        }
        val username = userInput.text.toString().trim()
        val password = passwordInput.text.toString()
        if (username.isEmpty() || password.isEmpty()) {
            relayStatus.text = "Saisissez votre compte SysNest et son mot de passe."
            return
        }

        val normalizedServerUrl = base.toString().trimEnd('/')
        val prefs = getSharedPreferences("sysnest_prefs", MODE_PRIVATE)
        if (prefs.getString("server_url", null)?.trimEnd('/') != normalizedServerUrl) {
            SecureTokenStore.clear(this)
            stopService(Intent(this, PhoneScreenCaptureService::class.java))
            stopService(Intent(this, PhoneRelayService::class.java))
            PhoneRelaySocket.disconnect()
        }
        prefs.edit().putString("server_url", normalizedServerUrl).apply()
        webView.loadUrl(normalizedServerUrl)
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
                ContextCompat.startForegroundService(this, Intent(this, PhoneRelayService::class.java))
                runOnUiThread {
                    passwordInput.text.clear()
                    relayStatus.text = "Session active. Activez App SMS et Alertes pour autoriser le relais."
                    Toast.makeText(this, "Téléphone connecté à SysNest.", Toast.LENGTH_SHORT).show()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    relayStatus.text = error.message ?: "Connexion au relais impossible."
                }
            }
        }
    }

    private fun requestSmsRole() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val roleManager = getSystemService(RoleManager::class.java)
            if (roleManager == null || !roleManager.isRoleAvailable(RoleManager.ROLE_SMS)) {
                relayStatus.text = "Le rôle SMS n’est pas disponible sur cet appareil."
                return
            }
            if (!roleManager.isRoleHeld(RoleManager.ROLE_SMS)) {
                smsRoleLauncher.launch(roleManager.createRequestRoleIntent(RoleManager.ROLE_SMS))
            } else {
                relayStatus.text = "SysNest est l’application SMS par défaut. Pour changer, utilisez Réglages Android > Applications par défaut > SMS."
            }
        } else {
            @Suppress("DEPRECATION")
            smsRoleLauncher.launch(
                Intent(Telephony.Sms.Intents.ACTION_CHANGE_DEFAULT)
                    .putExtra(Telephony.Sms.Intents.EXTRA_PACKAGE_NAME, packageName),
            )
        }
    }

    private fun updateSmsRoleStatus() {
        val isDefault = Telephony.Sms.getDefaultSmsPackage(this) == packageName
        if (isDefault) {
            relayStatus.text = "SysNest est l’application SMS par défaut."
        } else {
            relayStatus.text = "Autorisez SysNest comme application SMS par défaut pour répondre aux SMS."
        }
    }

    override fun onDestroy() {
        loginExecutor.shutdown()
        super.onDestroy()
    }

    override fun onResume() {
        super.onResume()
        isVisible = true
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
