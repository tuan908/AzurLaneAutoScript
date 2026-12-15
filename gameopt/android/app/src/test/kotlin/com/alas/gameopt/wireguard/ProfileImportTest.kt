package com.alas.gameopt.wireguard

import com.alas.gameopt.domain.ScopeViolation
import java.io.ByteArrayInputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Test

class ProfileImportTest {
    @Test fun emptyAndOversizedInputsAreRejectedBeforeParsing() {
        for (bytes in listOf(ByteArray(0), ByteArray(16 * 1024 + 1))) {
            val error = assertThrows(ScopeViolation::class.java) {
                Profiles.import(ByteArrayInputStream(bytes))
            }
            assertEquals("Choose a profile up to 16 KiB.", error.message)
        }
    }

    @Test fun malformedProfilesDoNotExposeInputInErrors() {
        val secret = "a-mistyped-private-value"
        val error = assertThrows(ScopeViolation::class.java) {
            Profiles.import("[Interface]\nPrivateKey = $secret\n".byteInputStream())
        }
        assertFalse(error.message.orEmpty().contains(secret))
    }
}
