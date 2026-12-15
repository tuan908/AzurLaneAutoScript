package com.alas.gameopt.domain

data class PeerScope(val endpoint: String?, val routes: Set<String>)
data class ProfileSummary(val packageName: String, val endpoint: String, val routeCount: Int)

class ScopeViolation(message: String) : IllegalArgumentException(message)

data class ProfileScope(
    val includedApplications: Set<String>,
    val excludedApplications: Set<String>,
    val addresses: Set<String>,
    val peers: List<PeerScope>,
    val customDns: Boolean,
) {
    fun validate(): ProfileSummary {
        val app = includedApplications.singleOrNull()?.takeIf { it.length <= 255 && PACKAGE.matches(it) }
            ?: throw ScopeViolation("Select one exact Android package in IncludedApplications.")
        if (excludedApplications.isNotEmpty() || customDns) {
            throw ScopeViolation("Excluded apps and custom DNS are not supported.")
        }
        val local = addresses.singleOrNull()?.let(::hostRoute)
            ?.takeIf { ip ->
                ip[0] == 10 || (ip[0] == 172 && ip[1] in 16..31) || (ip[0] == 192 && ip[1] == 168)
            } ?: throw ScopeViolation("The tunnel needs one private IPv4 /32 address.")
        val peer = peers.singleOrNull() ?: throw ScopeViolation("The profile must have one relay peer.")
        val endpoint = peer.endpoint ?: throw ScopeViolation("The relay needs an IPv4:port endpoint.")
        val ip = unicast(endpoint.substringBefore(':')) ?: throw ScopeViolation("The relay needs a literal unicast IPv4 endpoint.")
        val port = endpoint.substringAfter(':', "").toIntOrNull()
        if (port == null || port !in 1..65535 || ip == local) {
            throw ScopeViolation("The relay has an invalid endpoint or port.")
        }
        if (peer.routes.size !in 1..32 || peer.routes.any { route ->
                val destination = hostRoute(route)
                destination == null || destination == ip || destination == local
            }) {
            throw ScopeViolation("Use 1–32 explicit IPv4 /32 destinations, without the relay or local address.")
        }
        return ProfileSummary(app, endpoint, peer.routes.size)
    }

    private fun hostRoute(route: String): List<Int>? =
        if (route.endsWith("/32")) unicast(route.removeSuffix("/32")) else null

    private fun unicast(address: String): List<Int>? {
        val parts = address.split('.')
        if (parts.size != 4 || parts.any { !OCTET.matches(it) }) return null
        val numbers = parts.map(String::toInt)
        return numbers.takeIf { it.all { n -> n <= 255 } && it[0] in 1..223 && it[0] != 127 && !(it[0] == 169 && it[1] == 254) }
    }

    companion object {
        private val PACKAGE = Regex("[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+")
        private val OCTET = Regex("0|[1-9][0-9]{0,2}")
    }
}
