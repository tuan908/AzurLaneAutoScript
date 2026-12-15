package com.alas.gameopt.wireguard

import android.content.Context
import android.os.Handler
import android.os.Looper
import com.alas.gameopt.domain.ProfileSummary
import com.alas.gameopt.domain.ScopeViolation
import com.wireguard.android.backend.GoBackend
import com.wireguard.android.backend.Tunnel
import java.io.InputStream
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong

// Process-owned session, not Activity state. No profile or permission is persisted by GameOpt.
// Invoke public methods on the main thread; all backend calls are serialized on one worker.
internal object Session {
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private val stateRevision = AtomicLong()
    private var backend: GoBackend? = null
    private var profile: LoadedProfile? = null

    var listener: (() -> Unit)? = null
    var busy = false
        private set
    var active = false
        private set
    var awaitingConsent = false
        private set
    var message = "Import a scoped WireGuard profile."
        private set
    val summary: ProfileSummary? get() = profile?.summary

    private val tunnel = object : Tunnel {
        override fun getName() = "GameOpt"
        override fun onStateChange(newState: Tunnel.State) {
            val revision = stateRevision.incrementAndGet()
            main.post {
                if (revision != stateRevision.get()) return@post
                active = newState == Tunnel.State.UP
                if (!busy) {
                    message = if (active) "Relay enabled. Handshake not verified." else "Relay disabled. Direct route restored unless another VPN is active."
                }
                listener?.invoke()
            }
        }
    }

    fun load(open: () -> InputStream?) {
        if (busy || active || awaitingConsent) return
        profile = null
        busy = true
        message = "Reading profile locally…"
        listener?.invoke()
        worker.execute {
            val result = runCatching { open()?.use(Profiles::import) ?: throw ScopeViolation("Unable to open the chosen file.") }
            main.post {
                busy = false
                profile = result.getOrNull()
                message = if (profile != null) "Review the package and relay, then connect." else
                    (result.exceptionOrNull() as? ScopeViolation)?.message ?: "Profile could not be read."
                listener?.invoke()
            }
        }
    }

    fun clear() {
        if (busy || active || awaitingConsent) return
        profile = null
        message = "Import a scoped WireGuard profile."
        listener?.invoke()
    }

    fun requestConsent() {
        if (!busy && !active && profile != null) {
            awaitingConsent = true
            listener?.invoke()
        }
    }

    fun consentResult(context: Context, granted: Boolean) {
        if (!awaitingConsent) return
        awaitingConsent = false
        if (granted) switch(context, true)
        else {
            message = "VPN permission not granted. No routing was changed."
            listener?.invoke()
        }
    }

    fun disconnect(context: Context) = switch(context, false)

    private fun switch(context: Context, start: Boolean) {
        val loaded = profile ?: return
        if (busy || start == active) return
        val app = context.applicationContext
        busy = true
        message = if (start) "Connecting…" else "Disconnecting…"
        listener?.invoke()
        worker.execute {
            val result = runCatching {
                val engine = backend ?: GoBackend(app).also { backend = it }
                engine.setState(tunnel, if (start) Tunnel.State.UP else Tunnel.State.DOWN, if (start) loaded.config else null)
            }
            val revision = stateRevision.get()
            val actual = runCatching { backend?.getState(tunnel) }.getOrNull()
            main.post {
                busy = false
                if (actual != null && revision == stateRevision.get()) active = actual == Tunnel.State.UP
                message = when {
                    result.isFailure -> if (start) "Could not connect. Verify the package is installed, VPN consent, and relay setup." else "Could not confirm disconnect. Check Android VPN settings."
                    active -> "Relay enabled. Handshake not verified."
                    else -> "Relay disabled. Direct route restored unless another VPN is active."
                }
                listener?.invoke()
            }
        }
    }
}
