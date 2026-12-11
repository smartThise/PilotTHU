package app.pilotthu.device

import android.Manifest
import android.app.Activity
import android.app.Dialog
import android.app.NotificationManager
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Insets
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.view.View
import android.view.WindowInsets
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import androidx.activity.result.ActivityResult
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

@TauriPlugin(permissions = [
    Permission(alias = "notification", strings = [Manifest.permission.POST_NOTIFICATIONS]),
    Permission(alias = "mic", strings = [Manifest.permission.RECORD_AUDIO]),
    Permission(alias = "location", strings = [Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION])
])
class PilotDevicePlugin(private val host: Activity) : Plugin(host) {
    private val prefs = host.getSharedPreferences("pilot_permission_requests", 0)
    private val campusVault = CampusCredentialVault(host)
    private val main = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null
    @Volatile private var transcript = ""

    override fun load(webView: WebView) {
        super.load(webView)
        host.runOnUiThread {
            val content = host.findViewById<View>(android.R.id.content)
            content.setOnApplyWindowInsetsListener { view, insets ->
                if (Build.VERSION.SDK_INT >= 30) {
                    val chrome = WindowInsets.Type.statusBars() or WindowInsets.Type.displayCutout()
                    val inset = insets.getInsets(chrome)
                    val keyboard = insets.getInsets(WindowInsets.Type.ime())
                    view.setPadding(inset.left, inset.top, inset.right, keyboard.bottom)
                    WindowInsets.Builder(insets)
                        .setInsets(chrome or WindowInsets.Type.ime(), Insets.NONE)
                        .build()
                } else {
                    @Suppress("DEPRECATION")
                    view.setPadding(0, insets.systemWindowInsetTop, 0, 0)
                    @Suppress("DEPRECATION")
                    insets.replaceSystemWindowInsets(insets.systemWindowInsetLeft, 0,
                        insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
                }
            }
            content.post { content.requestApplyInsets() }
        }
    }

    private fun copyBackendAsset(asset: String, destination: File) {
        val children = host.assets.list(asset).orEmpty()
        if (children.isEmpty()) {
            host.assets.open(asset).use { input ->
                destination.outputStream().use { output -> input.copyTo(output) }
            }
        } else {
            check(destination.isDirectory || destination.mkdirs())
            children.forEach { copyBackendAsset("$asset/$it", File(destination, it)) }
        }
    }

    @Command fun prepareBackend(invoke: Invoke) {
        Thread {
            try {
                val installedAt = host.packageManager.getPackageInfo(host.packageName, 0).lastUpdateTime
                val runtimeRoot = File(host.noBackupFilesDir, "pilot-runtime")
                val runtime = File(runtimeRoot, installedAt.toString())
                if (!File(runtime, ".ready").isFile) {
                    val staging = File(runtimeRoot, "$installedAt.pending")
                    staging.deleteRecursively()
                    copyBackendAsset("pilot_runtime", staging)
                    check(File(staging, ".ready").createNewFile())
                    check(staging.renameTo(runtime))
                }
                val node = File(host.applicationInfo.nativeLibraryDir, "libpilot_node.so")
                check(node.canExecute())
                invoke.resolve(JSObject().put("node", node.absolutePath).put("runtime", runtime.absolutePath))
            } catch (_: Exception) {
                invoke.reject("ANDROID_BACKEND_PREPARE_FAILED")
            }
        }.start()
    }

    private var serviceLogin: Dialog? = null
    private var loginService: String? = null

    @Command fun serviceWeb(invoke: Invoke) {
        val args = JSONObject(invoke.getRawArgs())
        val service = args.getString("service")
        val entry = when (service) {
            "cloud" -> "https://cloud.tsinghua.edu.cn/profile/"
            "yuketang" -> "https://pro.yuketang.cn/web"
            else -> { invoke.reject("SERVICE_WEB_INVALID"); return }
        }
        host.runOnUiThread {
            try {
                when (args.getString("action")) {
                    "open" -> {
                        serviceLogin?.dismiss()
                        val dialog = Dialog(host, android.R.style.Theme_Material_Light_NoActionBar)
                        val panel = LinearLayout(host).apply { orientation = LinearLayout.VERTICAL }
                        val page = WebView(host).apply {
                            settings.javaScriptEnabled = true
                            settings.domStorageEnabled = true
                            settings.allowFileAccess = false
                            settings.allowContentAccess = false
                            webViewClient = object : WebViewClient() {
                                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                                    val target = request.url
                                    val domain = target.host.orEmpty().lowercase()
                                    if (target.scheme != "https" || target.encodedUserInfo != null) return true
                                    return if (service == "cloud") {
                                        domain !in setOf("cloud.tsinghua.edu.cn", "id.tsinghua.edu.cn", "auth.tsinghua.edu.cn")
                                    } else {
                                        domain != "open.weixin.qq.com" && domain != "yuketang.cn" &&
                                            !domain.endsWith(".yuketang.cn") && domain != "xuetangx.com" &&
                                            !domain.endsWith(".xuetangx.com")
                                    }
                                }
                            }
                        }
                        panel.addView(Button(host).apply {
                            text = if (host.resources.configuration.locales[0].language == "zh") "返回 PilotTHU" else "Back to PilotTHU"
                            setOnClickListener { dialog.dismiss() }
                        })
                        panel.addView(page, LinearLayout.LayoutParams(-1, 0, 1f))
                        dialog.setContentView(panel)
                        dialog.setOnDismissListener {
                            page.stopLoading()
                            panel.removeView(page)
                            page.destroy()
                            if (serviceLogin === dialog) serviceLogin = null
                        }
                        serviceLogin = dialog
                        loginService = service
                        dialog.show()
                        page.loadUrl(entry)
                        invoke.resolve(JSObject().put("value", JSONObject.NULL))
                    }
                    "read" -> {
                        check(loginService == service)
                        val cookie = CookieManager.getInstance().getCookie(entry)
                        if (cookie.isNullOrBlank()) invoke.reject("SERVICE_WEB_SESSION_REQUIRED")
                        else invoke.resolve(JSObject().put("value", cookie))
                    }
                    "close" -> {
                        if (loginService == service) {
                            serviceLogin?.dismiss()
                            loginService = null
                        }
                        invoke.resolve(JSObject().put("value", JSONObject.NULL))
                    }
                    else -> invoke.reject("SERVICE_WEB_INVALID")
                }
            } catch (_: Exception) {
                invoke.reject("SERVICE_WEB_UNAVAILABLE")
            }
        }
    }

    @Command fun saveBackendFile(invoke: Invoke) = host.runOnUiThread {
        val args = JSONObject(invoke.getRawArgs())
        val name = args.getString("name").replace(Regex("""[/\\\p{Cntrl}]"""), "_").take(240)
        try {
            val picker = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "application/octet-stream"
                putExtra(Intent.EXTRA_TITLE, name)
            }
            startActivityForResult(invoke, picker, "saveBackendFileResult")
        } catch (_: Exception) {
            invoke.reject("ANDROID_FILE_PICKER_UNAVAILABLE")
        }
    }

    @ActivityCallback fun saveBackendFileResult(invoke: Invoke, activity: ActivityResult) {
        val destination = activity.data?.data
        if (activity.resultCode != Activity.RESULT_OK || destination == null) {
            invoke.resolve(JSObject().put("value", false))
            return
        }
        val url = JSONObject(invoke.getRawArgs()).getString("url")
        val cookie = CookieManager.getInstance().getCookie(url)
        Thread {
            val connection = URL(url).openConnection() as HttpURLConnection
            try {
                connection.instanceFollowRedirects = false
                connection.connectTimeout = 12000
                connection.readTimeout = 45000
                if (cookie != null) connection.setRequestProperty("Cookie", cookie)
                check(connection.responseCode in 200..299)
                connection.inputStream.use { source ->
                    checkNotNull(host.contentResolver.openOutputStream(destination, "w")).use { output ->
                        source.copyTo(output)
                    }
                }
                invoke.resolve(JSObject().put("value", true))
            } catch (_: Exception) {
                invoke.reject("ANDROID_FILE_SAVE_FAILED")
            } finally {
                connection.disconnect()
            }
        }.start()
    }

    @Command fun campusCredentials(invoke: Invoke) {
        try {
            val args = JSONObject(invoke.getRawArgs())
            val value = synchronized(campusVault) {
                when (args.getString("action")) {
                    "read" -> campusVault.read()
                    "write" -> { campusVault.write(args.getString("value")); null }
                    "clear" -> { campusVault.clear(); null }
                    else -> throw IllegalArgumentException()
                }
            }
            invoke.resolve(JSObject().put("value", value ?: JSONObject.NULL))
        } catch (_: Exception) {
            invoke.reject("ANDROID_CREDENTIAL_STORAGE_FAILED")
        }
    }

    private fun allowed(permission: String) = host.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED
    private fun status(invoke: Invoke, value: String) = invoke.resolve(JSObject().put("status", value))
    private fun value(invoke: Invoke, result: Any) = invoke.resolve(JSObject().put("value", result))
    private fun notificationStatus(): String {
        if (PilotSurfaces.notificationsAllowed(host)) return "granted"
        return if (Build.VERSION.SDK_INT >= 33 && !allowed(Manifest.permission.POST_NOTIFICATIONS) &&
            !prefs.getBoolean("notification", false)) "prompt" else "denied"
    }
    private fun locationAllowed() = allowed(Manifest.permission.ACCESS_COARSE_LOCATION) || allowed(Manifest.permission.ACCESS_FINE_LOCATION)
    private fun locationStatus(manager: LocationManager): String = when {
        Build.VERSION.SDK_INT >= 28 && !manager.isLocationEnabled -> "services-off"
        Build.VERSION.SDK_INT < 28 && manager.getProviders(true).none { it != LocationManager.PASSIVE_PROVIDER } -> "services-off"
        locationAllowed() -> "granted"
        prefs.getBoolean("location", false) -> "denied"
        else -> "prompt"
    }
    private fun request(invoke: Invoke, alias: String, callback: String) {
        host.runOnUiThread {
            prefs.edit().putBoolean(alias, true).apply()
            runCatching { requestPermissionForAliases(arrayOf(alias), invoke, callback) }
                .onFailure { invoke.reject("unavailable") }
        }
    }

    @Command fun notificationPermission(invoke: Invoke) {
        val current = notificationStatus()
        val shouldRequest = JSONObject(invoke.getRawArgs()).optBoolean("request")
        if (shouldRequest && current == "prompt") request(invoke, "notification", "afterNotification")
        else status(invoke, current)
    }
    @PermissionCallback fun afterNotification(invoke: Invoke) {
        // Android permits tapping outside the dialog. Keep first-request eligibility in that case.
        if (Build.VERSION.SDK_INT >= 33 && !allowed(Manifest.permission.POST_NOTIFICATIONS) &&
            !host.shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS)) {
            prefs.edit().remove("notification").apply()
        }
        status(invoke, if (PilotSurfaces.notificationsAllowed(host)) "granted" else "denied")
    }
    @Command fun notificationTest(invoke: Invoke) {
        value(invoke, PilotSurfaces.testNotification(host))
    }

    @Command fun locationStatus(invoke: Invoke) {
        status(invoke, locationStatus(host.getSystemService(LocationManager::class.java)))
    }
    @Command fun locationRead(invoke: Invoke) {
        val manager = host.getSystemService(LocationManager::class.java)
        when (val current = locationStatus(manager)) {
            "granted" -> host.runOnUiThread { locate(invoke, manager) }
            "prompt" -> request(invoke, "location", "afterLocation")
            else -> status(invoke, current)
        }
    }
    @PermissionCallback fun afterLocation(invoke: Invoke) {
        if (!locationAllowed()) { status(invoke, "denied"); return }
        host.runOnUiThread { locate(invoke, host.getSystemService(LocationManager::class.java)) }
    }
    private fun locate(invoke: Invoke, manager: LocationManager) {
        val preferred = if (allowed(Manifest.permission.ACCESS_FINE_LOCATION))
            listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)
            else listOf(LocationManager.NETWORK_PROVIDER, LocationManager.GPS_PROVIDER)
        val providers = preferred.filter { runCatching { manager.isProviderEnabled(it) }.getOrDefault(false) }
        var finished = false
        lateinit var listener: LocationListener
        val timeout = Runnable {
            if (!finished) {
                finished = true
                manager.removeUpdates(listener)
                status(invoke, "unavailable")
            }
        }
        fun deliver(position: Location) {
            if (finished) return
            finished = true
            main.removeCallbacks(timeout)
            manager.removeUpdates(listener)
            invoke.resolve(JSObject().put("status", "granted").put("position",
                org.json.JSONArray().put(position.latitude).put(position.longitude)))
        }
        listener = object : LocationListener {
            override fun onLocationChanged(location: Location) { deliver(location) }
            override fun onProviderEnabled(provider: String) {}
            override fun onProviderDisabled(provider: String) {}
            @Suppress("DEPRECATION")
            override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
        }
        val cached = providers.mapNotNull { runCatching { manager.getLastKnownLocation(it) }.getOrNull() }
            .filter { System.currentTimeMillis() - it.time in 0L..60_000L }.minByOrNull { it.accuracy }
        if (cached != null) { deliver(cached); return }
        val started = providers.map { runCatching { manager.requestLocationUpdates(it, 0L, 0f, listener, Looper.getMainLooper()) }.isSuccess }
        if (started.none { it }) status(invoke, "unavailable") else main.postDelayed(timeout, 12_000L)
    }

    @Command fun openSettings(invoke: Invoke) {
        val kind = JSONObject(invoke.getRawArgs()).optString("kind")
        val intent = when {
            kind == "capsule" && Build.VERSION.SDK_INT >= 36 -> Intent(Settings.ACTION_APP_NOTIFICATION_PROMOTION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, host.packageName)
            kind == "notification" || kind == "capsule" -> Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, host.packageName)
            kind == "location" && locationStatus(host.getSystemService(LocationManager::class.java)) == "services-off" ->
                Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)
            else -> Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", host.packageName, null))
        }
        value(invoke, runCatching { host.startActivity(intent); true }.getOrDefault(false))
    }

    @Command fun speechSupported(invoke: Invoke) = value(invoke, SpeechRecognizer.isRecognitionAvailable(host))
    @Command fun speechAuthorize(invoke: Invoke) {
        val mic = Manifest.permission.RECORD_AUDIO
        when {
            allowed(mic) -> status(invoke, "granted")
            prefs.getBoolean("mic", false) && !host.shouldShowRequestPermissionRationale(mic) -> status(invoke, "denied")
            else -> request(invoke, "mic", "afterMicrophone")
        }
    }
    @PermissionCallback fun afterMicrophone(invoke: Invoke) =
        status(invoke, if (allowed(Manifest.permission.RECORD_AUDIO)) "newly-granted" else "denied")

    @Command fun speechStart(invoke: Invoke) = host.runOnUiThread {
        if (!allowed(Manifest.permission.RECORD_AUDIO)) { value(invoke, false); return@runOnUiThread }
        transcript = ""
        recognizer?.destroy()
        recognizer = null
        val result = runCatching {
            val engine = SpeechRecognizer.createSpeechRecognizer(host)
            recognizer = engine
            fun receive(data: Bundle?) {
                if (recognizer === engine) data?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.let { transcript = it }
            }
            engine.setRecognitionListener(object : RecognitionListener {
                override fun onResults(results: Bundle?) = receive(results)
                override fun onPartialResults(results: Bundle?) = receive(results)
                override fun onReadyForSpeech(params: Bundle?) {}
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {}
                override fun onError(error: Int) {}
                override fun onEvent(eventType: Int, params: Bundle?) {}
            })
            engine.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, JSONObject(invoke.getRawArgs()).optString("language", "zh-CN"))
            })
        }
        value(invoke, result.isSuccess)
    }
    @Command fun speechPoll(invoke: Invoke) = value(invoke, transcript)
    @Command fun speechStop(invoke: Invoke) = host.runOnUiThread {
        val engine = recognizer
        runCatching { engine?.stopListening() }
        main.postDelayed({
            if (recognizer === engine) { recognizer?.destroy(); recognizer = null }
        }, 1_800L)
        invoke.resolve()
    }

    @Command fun syncSurfaces(invoke: Invoke) {
        PilotSurfaces.sync(host, JSONObject(invoke.getRawArgs()))
        invoke.resolve()
    }
    override fun onNewIntent(intent: Intent) { PilotSurfaces.rememberTarget(host, intent) }

    @Command fun takeTarget(invoke: Invoke) = host.runOnUiThread {
        PilotSurfaces.rememberTarget(host, host.intent)
        val target = PilotSurfaces.takeTarget(host)
        invoke.resolve(JSObject().put("target", target ?: JSONObject.NULL))
    }
    @Command fun capsuleStatus(invoke: Invoke) {
        val manager = host.getSystemService(NotificationManager::class.java)
        status(invoke, when {
            !PilotSurfaces.notificationsAllowed(host) -> "notifications-off"
            Build.VERSION.SDK_INT >= 36 && manager.canPostPromotedNotifications() -> "promoted"
            Build.VERSION.SDK_INT >= 36 -> "promotion-off"
            else -> "standard"
        })
    }
}
