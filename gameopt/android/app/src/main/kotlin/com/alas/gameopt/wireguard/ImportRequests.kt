package com.alas.gameopt.wireguard

// Main-thread-owned validity and capacity. An abandoned worker still occupies its slot
// until it actually returns; retries cannot accumulate behind a hung document provider.
internal class ImportRequests {
    class Ticket(val deadlineMs: Long)
    enum class Completion { CURRENT, TIMED_OUT, STALE }

    private val outstanding = mutableSetOf<Ticket>()
    private var active: Ticket? = null
    val canStart: Boolean get() = active == null && outstanding.size < MAX_OUTSTANDING

    fun start(nowMs: Long): Ticket? {
        if (!canStart) return null
        return Ticket(nowMs + TIMEOUT_MS).also {
            outstanding.add(it)
            active = it
        }
    }

    fun abandon(ticket: Ticket): Boolean {
        if (active !== ticket) return false
        active = null
        return true
    }

    fun complete(ticket: Ticket, nowMs: Long): Completion {
        if (!outstanding.remove(ticket) || active !== ticket) return Completion.STALE
        active = null
        return if (nowMs >= ticket.deadlineMs) Completion.TIMED_OUT else Completion.CURRENT
    }

    companion object {
        const val MAX_OUTSTANDING = 2
        const val TIMEOUT_MS = 15_000L
    }
}
