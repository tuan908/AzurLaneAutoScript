package com.alas.gameopt.wireguard

import com.alas.gameopt.domain.PeerScope
import com.alas.gameopt.domain.ProfileScope
import com.alas.gameopt.domain.ProfileSummary
import com.alas.gameopt.domain.ScopeViolation
import com.wireguard.config.Config
import java.io.ByteArrayInputStream
import java.io.InputStream

internal class LoadedProfile(val config: Config, val summary: ProfileSummary)

internal object Profiles {
    private const val MAX_BYTES = 16 * 1024

    fun import(input: InputStream): LoadedProfile {
        val bytes = ByteArray(MAX_BYTES + 1)
        try {
            var length = 0
            while (length < bytes.size) {
                val read = input.read(bytes, length, bytes.size - length)
                if (read < 0) break
                if (read == 0) throw ScopeViolation("The file provider returned an unreadable profile.")
                length += read
            }
            if (length == 0 || length > MAX_BYTES) throw ScopeViolation("Choose a profile up to 16 KiB.")
            val config = try {
                Config.parse(ByteArrayInputStream(bytes, 0, length))
            } catch (_: Exception) {
                // Manufacturer parser diagnostics can contain untrusted input, including key text.
                throw ScopeViolation("The file is not a supported WireGuard profile.")
            }
            val iface = config.getInterface()
            val verified = ProfileScope(
                includedApplications = iface.includedApplications,
                excludedApplications = iface.excludedApplications,
                addresses = iface.addresses.mapTo(mutableSetOf()) { it.toString() },
                peers = config.peers.map { peer ->
                    PeerScope(
                        peer.endpoint.orElse(null)?.toString(),
                        peer.allowedIps.mapTo(mutableSetOf()) { it.toString() },
                    )
                },
                customDns = iface.dnsServers.isNotEmpty() || iface.dnsSearchDomains.isNotEmpty(),
            ).validate()
            return LoadedProfile(config, verified)
        } finally {
            bytes.fill(0)
        }
    }
}
