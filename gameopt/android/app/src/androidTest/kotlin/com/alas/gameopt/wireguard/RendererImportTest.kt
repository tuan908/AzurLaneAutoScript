package com.alas.gameopt.wireguard

import org.junit.Assert.assertEquals
import org.junit.Test

// The vendor parser uses Android InetAddresses. Exercise it on a guest/device, not JVM stubs.
class RendererImportTest {
    @Test fun importsTheRustRenderersOneAppOnePeerShape() {
        // Deterministic fixture keys; never usable as production secrets.
        val profile = """
            [Interface]
            PrivateKey = AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA=
            Address = 10.66.0.2/32
            IncludedApplications = com.YoStarEN.AzurLane

            [Peer]
            PublicKey = ISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0+P0A=
            AllowedIPs = 198.51.100.22/32, 192.0.2.17/32
            Endpoint = 203.0.113.1:51820
            PersistentKeepalive = 25
        """.trimIndent()
        val summary = Profiles.import(profile.byteInputStream()).summary
        assertEquals("com.YoStarEN.AzurLane", summary.packageName)
        assertEquals("203.0.113.1:51820", summary.endpoint)
        assertEquals(2, summary.routeCount)
    }
}
