package com.alas.gameopt.wireguard

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ImportRequestsTest {
    @Test fun abandonedCompletionCannotReplaceActiveRetryOrReleaseItsSlot() {
        val requests = ImportRequests()
        val abandoned = checkNotNull(requests.start(100))
        assertTrue(requests.abandon(abandoned))
        val retry = checkNotNull(requests.start(100))
        assertEquals(ImportRequests.Completion.STALE, requests.complete(abandoned, 101))
        assertNull(requests.start(101))
        assertFalse(requests.abandon(abandoned))
        assertEquals(ImportRequests.Completion.CURRENT, requests.complete(retry, 102))
        assertTrue(requests.canStart)
    }

    @Test fun twoUncooperativeReadsAreBoundedUntilAWorkerReturns() {
        val requests = ImportRequests()
        val first = checkNotNull(requests.start(100))
        assertTrue(requests.abandon(first))
        val second = checkNotNull(requests.start(101))
        assertTrue(requests.abandon(second))
        assertFalse(requests.canStart)
        assertNull(requests.start(102))

        assertEquals(ImportRequests.Completion.STALE, requests.complete(first, 103))
        val retry = checkNotNull(requests.start(104))
        assertEquals(ImportRequests.Completion.STALE, requests.complete(first, 105))
        assertEquals(ImportRequests.Completion.CURRENT, requests.complete(retry, 106))
        assertEquals(ImportRequests.Completion.STALE, requests.complete(second, 107))
        assertTrue(requests.canStart)
    }

    @Test fun completionAfterDeadlineIsRejectedEvenBeforeTimeoutCallback() {
        val requests = ImportRequests()
        val slow = checkNotNull(requests.start(100))
        assertEquals(15_100L, slow.deadlineMs)
        assertEquals(ImportRequests.Completion.TIMED_OUT, requests.complete(slow, 15_100))
        assertTrue(requests.canStart)
        val prompt = checkNotNull(requests.start(16_000))
        assertEquals(ImportRequests.Completion.CURRENT, requests.complete(prompt, 30_999))
    }
}
