package com.alas.gameopt

import android.app.Activity
import android.content.Intent
import android.net.VpnService
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.alas.gameopt.wireguard.Session

// Uses platform file-picker and VPN activities. No credentials, deep links, or service controls
// arrive through incoming intents. The app only accepts a file after a user selection.
class MainActivity : Activity() {
    private lateinit var status: TextView
    private lateinit var summary: TextView
    private lateinit var importButton: Button
    private lateinit var cancelImportButton: Button
    private lateinit var connectButton: Button
    private lateinit var stopButton: Button
    private lateinit var clearButton: Button

    @Suppress("DEPRECATION") // Legacy inset getters cover Android 8+ including the MuMu guest.
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val spacing = (24 * resources.displayMetrics.density).toInt()
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(spacing, spacing, spacing, spacing)
        }
        val page = ScrollView(this).apply {
            addView(column)
            setOnApplyWindowInsetsListener { view, insets ->
                view.setPadding(insets.systemWindowInsetLeft, insets.systemWindowInsetTop,
                    insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
                insets
            }
        }
        setContentView(page)
        column.addView(TextView(this).apply {
            text = "GameOpt"
            textSize = 28f
            if (android.os.Build.VERSION.SDK_INT >= 28) isAccessibilityHeading = true
        })
        column.addView(TextView(this).apply {
            text = "Opt-in relay for one Android app. Other apps stay outside this tunnel. Disconnect any other VPN first."
            textSize = 16f
        })
        summary = TextView(this).also { column.addView(it) }
        status = TextView(this).also {
            it.accessibilityLiveRegion = android.view.View.ACCESSIBILITY_LIVE_REGION_POLITE
            column.addView(it)
        }
        importButton = column.button("Import local WireGuard profile") {
            try {
                startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                }, SELECT_PROFILE)
            } catch (_: RuntimeException) {
                status.text = "No local file picker is available."
            }
        }
        cancelImportButton = column.button("Cancel profile import") { Session.cancelImport() }
        connectButton = column.button("Connect relay") { connect() }
        stopButton = column.button("Disconnect relay") { Session.disconnect(this) }
        clearButton = column.button("Clear imported profile") { Session.clear() }
        render()
    }

    override fun onStart() {
        super.onStart()
        Session.expireImport()
        Session.listener = ::render
        render()
    }

    override fun onStop() {
        Session.listener = null
        super.onStop()
    }

    private fun LinearLayout.button(label: String, action: () -> Unit): Button =
        Button(context).also {
            it.text = label
            it.setOnClickListener { action() }
            addView(it, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        }

    private fun render() {
        val profile = Session.summary
        val ready = !Session.busy && !Session.awaitingConsent
        status.text = Session.message
        summary.text = if (profile == null) "No profile loaded" else
            "App: ${profile.packageName}\nRelay: ${profile.endpoint}\nIPv4 destinations: ${profile.routeCount}"
        importButton.isEnabled = Session.canImport
        cancelImportButton.visibility = if (Session.importing) View.VISIBLE else View.GONE
        connectButton.isEnabled = ready && profile != null && !Session.active
        stopButton.isEnabled = ready && Session.active
        clearButton.isEnabled = ready && profile != null && !Session.active
    }

    @Suppress("DEPRECATION") // No ActivityX dependency required for the two platform result flows.
    private fun connect() {
        Session.requestConsent()
        if (!Session.awaitingConsent) return
        try {
            val consent = VpnService.prepare(this)
            if (consent == null) Session.consentResult(this, true)
            else startActivityForResult(consent, VPN_CONSENT)
        } catch (_: RuntimeException) {
            Session.consentResult(this, false)
        }
    }

    @Deprecated("Legacy platform activity-result API; used without ActivityX.")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        when (requestCode) {
            VPN_CONSENT -> Session.consentResult(this, resultCode == RESULT_OK)
            SELECT_PROFILE -> if (resultCode == RESULT_OK) {
                val uri = data?.data ?: return
                if (uri.scheme != "content") return
                val resolver = applicationContext.contentResolver
                Session.load { cancellation ->
                    val descriptor = resolver.openAssetFileDescriptor(uri, "r", cancellation)
                    descriptor?.let {
                        try {
                            // The descriptor's AutoCloseInputStream owns it once created.
                            it.createInputStream()
                        } catch (error: Exception) {
                            runCatching { it.close() }
                            throw error
                        }
                    }
                }
            }
        }
    }

    private companion object {
        const val SELECT_PROFILE = 1
        const val VPN_CONSENT = 2
    }
}
