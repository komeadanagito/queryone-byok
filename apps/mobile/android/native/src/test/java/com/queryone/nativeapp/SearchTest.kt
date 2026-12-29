//! Preserve original row identities when duplicate labels match.
package com.queryone.nativeapp
import org.junit.Test
import org.junit.Assert.assertEquals
class SearchTest {
    @Test fun duplicateTitlesKeepBothConversationIndexes() {
        val rows = listOf("first", "QueryOne 中文", "other", "QueryOne 中文")
        assertEquals(listOf(1,3), matches(rows, " queryone 中文 "))
        assertEquals(emptyList<Int>(), matches(rows, "missing"))
    }
}
