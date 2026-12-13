package com.sysnest.mobile

import android.content.Context
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.zip.ZipInputStream

data class WebBundleUpdate(
    val version: String,
    val downloadUrl: String,
    val checksumsUrl: String,
    val notes: String,
)

class WebBundleUpdater(private val context: Context) {
    val webRoot = File(context.filesDir, "web-ota-current")

    fun ensureInstalled() {
        if (File(webRoot, "index.html").isFile) return
        val stage = File(context.filesDir, "web-ota-initial")
        stage.deleteRecursively()
        copyAssetDirectory("web", stage)
        if (!File(stage, "index.html").isFile || !stage.renameTo(webRoot)) {
            stage.deleteRecursively()
            throw IllegalStateException("Le bundle Web SysNest intégré est incomplet.")
        }
    }

    fun currentVersion(): String {
        val manifest = File(webRoot, "web-version.json")
        if (!manifest.isFile) return "0.0.0"
        return JSONObject(manifest.readText()).optString("version", "0.0.0")
    }

    fun checkForUpdate(serverUrl: String): WebBundleUpdate? {
        val serverVersion = JSONObject(readText("$serverUrl/api/version")).optString("version")
        val release = JSONObject(readText("https://api.github.com/repos/Gavosta/SysNest/releases/latest"))
        val tag = release.optString("tag_name")
        if (!isNewer(tag, currentVersion()) || normalizeVersion(serverVersion) != normalizeVersion(tag)) {
            return null
        }

        val assets = release.optJSONArray("assets") ?: return null
        var bundleUrl: String? = null
        var checksumsUrl: String? = null
        for (index in 0 until assets.length()) {
            val asset = assets.getJSONObject(index)
            when (asset.optString("name")) {
                "SysNest-Web-OTA-$tag.zip" -> bundleUrl = asset.optString("browser_download_url")
                "SHA256SUMS.txt" -> checksumsUrl = asset.optString("browser_download_url")
            }
        }
        if (bundleUrl.isNullOrBlank() || checksumsUrl.isNullOrBlank()) return null
        return WebBundleUpdate(tag, bundleUrl, checksumsUrl, release.optString("body"))
    }

    fun apply(update: WebBundleUpdate) {
        val archive = File(context.cacheDir, "SysNest-Web-OTA-${update.version}.zip")
        val stage = File(context.filesDir, "web-ota-stage")
        val backup = File(context.filesDir, "web-ota-backup")
        try {
            download(update.downloadUrl, archive)
            val checksums = readText(update.checksumsUrl)
            val expected = checksums.lineSequence()
                .mapNotNull { line ->
                    val parts = line.trim().split(Regex("\\s+"), limit = 2)
                    if (parts.size == 2 && parts[1].trimStart('*') == archive.name) parts[0].lowercase() else null
                }
                .firstOrNull()
                ?: throw IllegalStateException("Le SHA-256 du bundle SysNest manque dans la release.")
            if (sha256(archive) != expected) {
                throw IllegalStateException("Le contrôle SHA-256 du bundle SysNest a échoué.")
            }

            stage.deleteRecursively()
            extractSafely(archive, stage)
            if (!File(stage, "index.html").isFile) {
                throw IllegalStateException("Le bundle OTA SysNest ne contient pas index.html.")
            }
            val manifestVersion = JSONObject(File(stage, "web-version.json").readText())
                .optString("version")
            if (normalizeVersion(manifestVersion) != normalizeVersion(update.version)) {
                throw IllegalStateException("La version du bundle OTA ne correspond pas à la release.")
            }

            backup.deleteRecursively()
            if (webRoot.exists() && !webRoot.renameTo(backup)) {
                throw IllegalStateException("Impossible de sauvegarder le bundle SysNest actuel.")
            }
            if (!stage.renameTo(webRoot)) {
                if (backup.exists()) backup.renameTo(webRoot)
                throw IllegalStateException("Impossible d’activer le nouveau bundle SysNest.")
            }
            backup.deleteRecursively()
        } finally {
            archive.delete()
            stage.deleteRecursively()
        }
    }

    private fun readText(url: String): String {
        val connection = (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = 15000
            readTimeout = 30000
            setRequestProperty("User-Agent", "SysNest-Android")
            setRequestProperty("Accept", "application/vnd.github+json")
        }
        try {
            if (connection.responseCode !in 200..299) {
                throw IllegalStateException("Échec de vérification OTA (HTTP ${connection.responseCode}).")
            }
            return connection.inputStream.bufferedReader().use { it.readText() }
        } finally {
            connection.disconnect()
        }
    }

    private fun download(url: String, destination: File) {
        val connection = (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = 15000
            readTimeout = 60000
            setRequestProperty("User-Agent", "SysNest-Android")
        }
        try {
            if (connection.responseCode !in 200..299) {
                throw IllegalStateException("Téléchargement OTA refusé (HTTP ${connection.responseCode}).")
            }
            val maxBytes = 250L * 1024L * 1024L
            if (connection.contentLengthLong > maxBytes) {
                throw IllegalStateException("Le bundle OTA SysNest dépasse la taille maximale autorisée.")
            }
            connection.inputStream.use { input ->
                FileOutputStream(destination).use { output ->
                    val buffer = ByteArray(16384)
                    var total = 0L
                    while (true) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        total += count
                        if (total > maxBytes) {
                            throw IllegalStateException("Le bundle OTA SysNest dépasse la taille maximale autorisée.")
                        }
                        output.write(buffer, 0, count)
                    }
                }
            }
        } finally {
            connection.disconnect()
        }
    }

    private fun extractSafely(archive: File, destination: File) {
        destination.mkdirs()
        val root = destination.canonicalPath + File.separator
        var totalBytes = 0L
        var entryCount = 0
        ZipInputStream(archive.inputStream().buffered()).use { input ->
            while (true) {
                val entry = input.nextEntry ?: break
                entryCount++
                if (entryCount > 10000) throw IllegalStateException("Le bundle OTA contient trop de fichiers.")
                val output = File(destination, entry.name).canonicalFile
                if (!output.path.startsWith(root)) {
                    throw IllegalStateException("Le bundle OTA contient un chemin de fichier invalide.")
                }
                if (entry.isDirectory) {
                    output.mkdirs()
                } else {
                    output.parentFile?.mkdirs()
                    FileOutputStream(output).use { stream ->
                        val buffer = ByteArray(16384)
                        while (true) {
                            val count = input.read(buffer)
                            if (count < 0) break
                            totalBytes += count
                            if (totalBytes > 500L * 1024L * 1024L) {
                                throw IllegalStateException("Le bundle OTA SysNest est trop volumineux une fois extrait.")
                            }
                            stream.write(buffer, 0, count)
                        }
                    }
                }
                input.closeEntry()
            }
        }
    }

    private fun copyAssetDirectory(assetPath: String, destination: File) {
        val children = context.assets.list(assetPath).orEmpty()
        if (children.isEmpty()) {
            destination.parentFile?.mkdirs()
            context.assets.open(assetPath).use { input ->
                FileOutputStream(destination).use { output -> input.copyTo(output) }
            }
            return
        }
        destination.mkdirs()
        for (child in children) {
            copyAssetDirectory("$assetPath/$child", File(destination, child))
        }
    }

    private fun sha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(16384)
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                digest.update(buffer, 0, count)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    private fun normalizeVersion(value: String): String =
        value.trim().removePrefix("v").removePrefix("V")

    private fun isNewer(candidate: String, current: String): Boolean {
        val candidateParts = normalizeVersion(candidate).split('.').map { it.toIntOrNull() ?: return false }
        val currentParts = normalizeVersion(current).split('.').map { it.toIntOrNull() ?: return false }
        if (candidateParts.size != 3 || currentParts.size != 3) return false
        for (index in 0..2) {
            if (candidateParts[index] != currentParts[index]) {
                return candidateParts[index] > currentParts[index]
            }
        }
        return false
    }
}
