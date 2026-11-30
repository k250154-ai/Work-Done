package com.example

import com.example.util.semesterOf
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Calendar
import java.util.TimeZone

class SemesterTest {
    private fun at(y: Int, m: Int) = Calendar.getInstance(TimeZone.getTimeZone("Asia/Karachi"))
        .apply { set(y, m, 15, 12, 0) }.timeInMillis

    @Test
    fun semesters() {
        assertEquals("Spring 2026", semesterOf("Expository Writing (Lab) - Spring 2026", "", at(2025, Calendar.DECEMBER)).label)
        assertEquals("Fall 2025", semesterOf("PF Fall'25", "", 0).label)
        assertEquals("Spring 2026", semesterOf("BAI", "3A", at(2025, Calendar.DECEMBER)).label)
        assertEquals("Summer 2026", semesterOf("BAI", "", at(2026, Calendar.JULY)).label)
        assertEquals("Fall 2026", semesterOf("Linear Algebra", "BAI-3A", at(2026, Calendar.AUGUST)).label)
        assertTrue(semesterOf("x", "", at(2026, Calendar.AUGUST)).order > semesterOf("Spring 2026", "", 0).order)
    }
}
