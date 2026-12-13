package com.orbitvpn.app

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.net.VpnService
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * The whole app is one screen: the shared Orbit interface (ui/www) in a WebView,
 * plus a small bridge that lets the interface use the VPN, the QR scanner and files.
 */
class MainActivity : Activity() {

    private lateinit var root: FrameLayout
    private lateinit var web: WebView
    private lateinit var prefs: SharedPreferences
    private lateinit var engine: VpnEngine
    private val io: ExecutorService = Executors.newCachedThreadPool()

    private var pendingConnect: PendingConnect? = null
    private var pendingFileId: Int? = null

    private class PendingConnect(val id: Int, val config: String, val serverId: String?)

    @SuppressLint("SetJavaScriptEnabled", "AddJavascriptInterface")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = getSharedPreferences("orbit", Context.MODE_PRIVATE)
        engine = VpnEngine.get(this)

        root = FrameLayout(this)
        web = WebView(this)
        root.addView(web, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(root)
        setupEdgeToEdge()
        applyTheme(isSystemDark())

        val settings = web.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.allowFileAccess = false      // the app's own files in assets still load
        settings.allowContentAccess = false
        settings.setSupportZoom(false)

        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                if (url.scheme == "file") return false
                // Links to websites open in the browser, never inside the app.
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, url))
                } catch (e: Exception) {
                    // No browser installed: ignore.
                }
                return true
            }
        }
        web.webChromeClient = WebChromeClient()
        web.addJavascriptInterface(Bridge(), "OrbitAndroid")
        web.loadUrl("file:///android_asset/www/index.html")
    }

    // ------------------------------------------------------------------ bridge --
    inner class Bridge {
        @JavascriptInterface
        fun call(method: String, argsJson: String, id: Int) {
            val args = try {
                JSONArray(argsJson)
            } catch (e: Exception) {
                JSONArray()
            }
            when (method) {
                // These need the screen (permission prompts, scanner, file picker).
                "connect" -> runOnUiThread { startConnect(id, args.optString(0), stringOrNull(args, 1)) }
                "scanQr" -> runOnUiThread { scanQr(id) }
                "pickFile" -> runOnUiThread { pickFile(id) }
                "vpnSettings" -> runOnUiThread { openVpnSettings(id) }
                "theme" -> runOnUiThread {
                    applyTheme(args.optString(0) == "night")
                    resolve(id, "true")
                }
                "copy" -> runOnUiThread { copy(id, args.optString(0)) }
                "openUrl" -> runOnUiThread { openUrl(id, args.optString(0)) }
                else -> io.execute { handle(method, args, id) }
            }
        }
    }

    private fun stringOrNull(args: JSONArray, index: Int): String? =
        if (index >= args.length() || args.isNull(index)) null else args.optString(index)

    private fun handle(method: String, args: JSONArray, id: Int) {
        try {
            val result: Any? = when (method) {
                "platform" -> JSONObject()
                    .put("os", "android")
                    .put("appVersion", appVersion())
                    .put("dark", isSystemDark())
                    .put("features", JSONObject()
                        .put("scan", true)
                        .put("file", true)
                        .put("homeAccess", false)
                        .put("vpnSettings", true))
                "load" -> prefs.getString("k_" + args.optString(0), null)
                "save" -> {
                    prefs.edit().putString("k_" + args.optString(0), args.optString(1)).apply()
                    true
                }
                "disconnect" -> {
                    engine.disconnect()
                    JSONObject().put("ok", true)
                }
                "status" -> engine.status()
                "ping" -> JSONObject().put("ms", Net.ping(args.optString(0)) ?: JSONObject.NULL)
                "tcpCheck" -> {
                    val list = args.optJSONArray(1) ?: JSONArray()
                    val ports = (0 until list.length()).map { list.optInt(it) }.filter { it in 1..65535 }
                    JSONObject().put("reachable", Net.tcpCheck(args.optString(0), ports))
                }
                "ipinfo" -> Net.ipinfo()
                "speedtest" -> Net.speedtest()
                "homeStatus" -> JSONObject().put("on", false)
                else -> throw IllegalArgumentException("The app cannot do \"$method\" yet.")
            }
            resolve(id, toJson(result))
        } catch (e: Exception) {
            reject(id, e.message ?: e.javaClass.simpleName)
        }
    }

    private fun toJson(value: Any?): String = when (value) {
        null -> "null"
        is JSONObject, is JSONArray -> value.toString()
        is Boolean, is Number -> value.toString()
        else -> JSONObject.quote(value.toString())
    }

    private fun resolve(id: Int, json: String) = deliver(id, json, null)

    private fun reject(id: Int, message: String) = deliver(id, null, message)

    private fun deliver(id: Int, json: String?, error: String?) {
        val script = "window.__orbitNative && window.__orbitNative.resolve(" + id + ", " +
            (if (json == null) "null" else JSONObject.quote(json)) + ", " +
            (if (error == null) "null" else JSONObject.quote(error)) + ")"
        runOnUiThread {
            if (!isDestroyed) web.evaluateJavascript(script, null)
        }
    }

    // -------------------------------------------------------------- VPN start --
    private fun startConnect(id: Int, config: String, serverId: String?) {
        val consent: Intent? = try {
            VpnService.prepare(this)
        } catch (e: Exception) {
            reject(id, "Android could not prepare the VPN: " + (e.message ?: "unknown error"))
            return
        }
        if (consent != null) {
            // First time only: Android asks "Orbit VPN wants to set up a VPN connection".
            pendingConnect = PendingConnect(id, config, serverId)
            try {
                startActivityForResult(consent, REQUEST_VPN)
            } catch (e: Exception) {
                pendingConnect = null
                reject(id, "Android could not show the VPN permission prompt.")
            }
            return
        }
        io.execute { doConnect(id, config, serverId) }
    }

    private fun doConnect(id: Int, config: String, serverId: String?) {
        try {
            engine.connect(config, serverId)
            resolve(id, JSONObject().put("ok", true).toString())
        } catch (e: Exception) {
            reject(id, VpnEngine.explain(e))
        }
    }

    @Deprecated("Uses the classic result callback on purpose: no extra libraries needed.")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        when (requestCode) {
            REQUEST_VPN -> {
                val pending = pendingConnect ?: return
                pendingConnect = null
                if (resultCode == RESULT_OK) {
                    io.execute { doConnect(pending.id, pending.config, pending.serverId) }
                } else {
                    reject(pending.id, "VPN permission was not given. Tap Connect and choose OK.")
                }
            }
            REQUEST_FILE -> {
                val fileId = pendingFileId ?: return
                pendingFileId = null
                val uri = data?.data
                if (resultCode != RESULT_OK || uri == null) {
                    resolve(fileId, JSONObject().put("cancelled", true).toString())
                    return
                }
                io.execute { readFile(fileId, uri) }
            }
        }
    }

    // ------------------------------------------------------------- add server --
    private fun scanQr(id: Int) {
        val options = GmsBarcodeScannerOptions.Builder()
            .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
            .enableAutoZoom()
            .build()
        GmsBarcodeScanning.getClient(this, options).startScan()
            .addOnSuccessListener { barcode ->
                resolve(id, JSONObject().put("text", barcode.rawValue ?: "").toString())
            }
            .addOnCanceledListener {
                resolve(id, JSONObject().put("cancelled", true).toString())
            }
            .addOnFailureListener { e ->
                reject(id, "The QR scanner did not open (" + (e.message ?: "Google Play services needed") + "). Use Paste config instead.")
            }
    }

    private fun pickFile(id: Int) {
        pendingFileId = id
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT)
        intent.addCategory(Intent.CATEGORY_OPENABLE)
        intent.type = "*/*"
        try {
            startActivityForResult(intent, REQUEST_FILE)
        } catch (e: Exception) {
            pendingFileId = null
            reject(id, "This phone has no file picker. Use Paste config instead.")
        }
    }

    private fun readFile(id: Int, uri: Uri) {
        try {
            val text = contentResolver.openInputStream(uri)?.use { input ->
                val buffer = ByteArray(MAX_CONFIG_BYTES + 1)
                var total = 0
                while (total < buffer.size) {
                    val n = input.read(buffer, total, buffer.size - total)
                    if (n < 0) break
                    total += n
                }
                if (total > MAX_CONFIG_BYTES) throw IOException("That file is too big to be a WireGuard config.")
                String(buffer, 0, total, Charsets.UTF_8)
            } ?: throw IOException("Could not open that file.")
            resolve(id, JSONObject().put("text", text).toString())
        } catch (e: Exception) {
            reject(id, e.message ?: "Could not read that file.")
        }
    }

    // ------------------------------------------------------------------ extras --
    private fun openVpnSettings(id: Int) {
        try {
            startActivity(Intent(Settings.ACTION_VPN_SETTINGS))
            resolve(id, "true")
        } catch (e: Exception) {
            reject(id, "Open Settings > Network > VPN on your phone.")
        }
    }

    private fun copy(id: Int, text: String) {
        val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        clipboard.setPrimaryClip(ClipData.newPlainText("Orbit VPN", text))
        resolve(id, "true")
    }

    private fun openUrl(id: Int, url: String) {
        if (!url.startsWith("https://") && !url.startsWith("http://")) {
            reject(id, "Only web links can be opened.")
            return
        }
        try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
            resolve(id, "true")
        } catch (e: Exception) {
            reject(id, "No browser found.")
        }
    }

    private fun appVersion(): String = try {
        @Suppress("DEPRECATION")
        packageManager.getPackageInfo(packageName, 0).versionName ?: "1.0.0"
    } catch (e: Exception) {
        "1.0.0"
    }

    private fun isSystemDark(): Boolean =
        (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES

    // ------------------------------------------------------------- appearance --
    private fun setupEdgeToEdge() {
        if (Build.VERSION.SDK_INT >= 30) {
            // Draw behind the status and navigation bars and pad the content ourselves.
            window.setDecorFitsSystemWindows(false)
            @Suppress("DEPRECATION")
            window.statusBarColor = Color.TRANSPARENT
            @Suppress("DEPRECATION")
            window.navigationBarColor = Color.TRANSPARENT
            window.isNavigationBarContrastEnforced = false
            root.setOnApplyWindowInsetsListener { view, insets ->
                val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                val ime = insets.getInsets(WindowInsets.Type.ime())
                view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
                insets
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun applyTheme(night: Boolean) {
        val background = Color.parseColor(if (night) "#16222A" else "#EEF1EC")
        root.setBackgroundColor(background)
        web.setBackgroundColor(background)
        if (Build.VERSION.SDK_INT >= 30) {
            val light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            window.insetsController?.setSystemBarsAppearance(if (night) 0 else light, light)
        } else {
            window.statusBarColor = background
            window.navigationBarColor = background
            var flags = 0
            if (!night) {
                flags = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
                if (Build.VERSION.SDK_INT >= 26) flags = flags or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
            }
            window.decorView.systemUiVisibility = flags
        }
    }

    // -------------------------------------------------------------- lifecycle --
    @Deprecated("Back is handled by the interface first (closes open panels).")
    override fun onBackPressed() {
        web.evaluateJavascript("window.orbitBack ? window.orbitBack() : false") { result ->
            if (result != "true") finish()
        }
    }

    override fun onResume() {
        super.onResume()
        web.onResume()
        web.resumeTimers()
    }

    override fun onPause() {
        // Pausing the interface saves battery; the VPN itself keeps running.
        web.onPause()
        web.pauseTimers()
        super.onPause()
    }

    override fun onDestroy() {
        io.shutdown()
        web.destroy()
        super.onDestroy()
    }

    companion object {
        private const val REQUEST_VPN = 41
        private const val REQUEST_FILE = 42
        private const val MAX_CONFIG_BYTES = 64 * 1024
    }
}
