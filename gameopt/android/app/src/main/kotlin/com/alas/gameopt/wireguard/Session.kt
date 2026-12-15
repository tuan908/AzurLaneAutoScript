package com.alas.gameopt.wireguard

import android.content.Context
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import com.alas.gameopt.domain.ProfileSummary
import com.alas.gameopt.domain.ScopeViolation
import com.wireguard.android.backend.GoBackend
import com.wireguard.android.backend.Tunnel
import java.io.InputStream
import java.util.concurrent.Executors
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

// Process-owned session, not Activity state. No profile or permission is persisted by GameOpt.
// Invoke public methods on the main thread; all backend calls are serialized on one worker.
internal object Session {
    private const val IMPORT_TIMEOUT_MESSAGE = "Profile import timed out. Retry with a local file when Import is available."

    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private val importRequests = ImportRequests()
    private val importWorker = Executors.newFixedThreadPool(ImportRequests.MAX_OUTSTANDING)

    // Cancellation can invoke a remote Binder call. Dispatch it off the UI and backend
    // worker, and drop signals if both cancellation lanes are themselves blocked.
    private val importCancel = ThreadPoolExecutor(
        0, ImportRequests.MAX_OUTSTANDING, 30L, TimeUnit.SECONDS,
        SynchronousQueue(), ThreadPoolExecutor.DiscardPolicy(),
    )
    private var pendingImport: PendingImport? = null
    private val stateRevision = AtomicLong()

    private class PendingImport(
        val ticket: ImportRequests.Ticket,
        val signal: CancellationSignal,
        val timeout: Runnable,
    )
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
    val importing: Boolean get() = pendingImport != null
    val canImport: Boolean get() = !busy && !active && !awaitingConsent && importRequests.canStart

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

    fun load(open: (CancellationSignal) -> InputStream?) {
        if (!canImport) return
        val ticket = importRequests.start(SystemClock.elapsedRealtime()) ?: return
        val signal = CancellationSignal()
        val timeout = Runnable { expireImport() }
        val request = PendingImport(ticket, signal, timeout)
        pendingImport = request
        busy = true
        message = "Reading profile locally…"
        main.postDelayed(timeout, ImportRequests.TIMEOUT_MS)
        listener?.invoke()
        importWorker.execute {
            val result = runCatching {
                signal.throwIfCanceled()
                open(signal)?.use { input ->
                    signal.throwIfCanceled()
                    Profiles.import(input)
                } ?: throw ScopeViolation("Unable to open the chosen file.")
            }
            main.post { completeImport(request, result) }
        }
    }

    fun cancelImport() = abandonImport("Import canceled. Retry when Import is available.")

    // Android Handler delays use uptime. Also check elapsed realtime after resume and
    // on completion so deep sleep or main-thread delay cannot make a stale read eligible.
    fun expireImport() {
        val request = pendingImport ?: return
        if (SystemClock.elapsedRealtime() >= request.ticket.deadlineMs) abandonImport(IMPORT_TIMEOUT_MESSAGE)
    }

    private fun abandonImport(reason: String) {
        val request = pendingImport ?: return
        if (!importRequests.abandon(request.ticket)) return
        finishImport(request)
        message = reason
        listener?.invoke()
        importCancel.execute { runCatching { request.signal.cancel() } }
    }

    private fun finishImport(request: PendingImport) {
        main.removeCallbacks(request.timeout)
        pendingImport = null
        busy = false
    }

    private fun completeImport(request: PendingImport, result: Result<LoadedProfile>) {
        when (importRequests.complete(request.ticket, SystemClock.elapsedRealtime())) {
            ImportRequests.Completion.STALE -> Unit // Only worker capacity changed.
            ImportRequests.Completion.TIMED_OUT -> {
                finishImport(request)
                message = IMPORT_TIMEOUT_MESSAGE
            }
            ImportRequests.Completion.CURRENT -> {
                finishImport(request)
                val loaded = result.getOrNull()
                if (loaded != null) {
                    profile = loaded
                    message = "Review the package and relay, then connect."
                } else {
                    val reason = (result.exceptionOrNull() as? ScopeViolation)?.message ?: "Profile could not be read."
                    message = if (profile == null) reason else "$reason Previous profile retained."
                }
            }
        }
        listener?.invoke()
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
