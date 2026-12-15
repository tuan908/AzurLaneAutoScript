package com.alas.gameopt.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class ProfileScopeTest {
    private val scoped = ProfileScope(
        includedApplications = setOf("com.YoStarEN.AzurLane"),
        excludedApplications = emptySet(),
        addresses = setOf("10.77.0.2/32"),
        peers = listOf(PeerScope("203.0.113.7:51820", setOf("10.77.0.1/32", "198.51.100.8/32"))),
        customDns = false,
    )

    @Test fun acceptsTheRustRendererScope() {
        assertEquals("com.YoStarEN.AzurLane", scoped.validate().packageName)
        assertEquals(2, scoped.validate().routeCount)
    }

    @Test fun rejectsWiderAppScopes() {
        for (scope in listOf(
            scoped.copy(includedApplications = emptySet()),
            scoped.copy(includedApplications = setOf("a.b", "b.c")),
            scoped.copy(excludedApplications = setOf("a.b")),
            scoped.copy(includedApplications = setOf("a.b\nother")),
        )) assertThrows(ScopeViolation::class.java) { scope.validate() }
    }

    @Test fun rejectsDefaultRoutesDnsAndMultiplePeers() {
        for (route in listOf("0.0.0.0/0", "::/0", "198.51.100.0/24", "224.0.0.1/32", "203.0.113.7/32")) {
            assertThrows(ScopeViolation::class.java) {
                scoped.copy(peers = listOf(scoped.peers.single().copy(routes = setOf(route)))).validate()
            }
        }
        for (scope in listOf(
            scoped.copy(customDns = true),
            scoped.copy(peers = scoped.peers + scoped.peers),
            scoped.copy(peers = emptyList()),
            scoped.copy(addresses = setOf("10.77.0.2/24")),
            scoped.copy(peers = listOf(scoped.peers.single().copy(endpoint = "example.test:51820"))),
        )) assertThrows(ScopeViolation::class.java) { scope.validate() }
    }
}
