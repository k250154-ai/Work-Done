package com.example.util

import java.util.Calendar
import java.util.TimeZone

/** A semester bucket; [order] sorts newest first (higher = newer). */
data class Semester(val label: String, val order: Int)

private val NAME_PATTERN = Regex("""\b(spring|summer|fall|autumn)\s*[-'’]?\s*(\d{4}|\d{2})\b""", RegexOption.IGNORE_CASE)

private fun term(season: String, year: Int): Semester {
    val (name, idx) = when (season.lowercase()) {
        "spring" -> "Spring" to 0
        "summer" -> "Summer" to 1
        else -> "Fall" to 2
    }
    return Semester("$name $year", year * 3 + idx)
}

/**
 * Semester from the course name ("... - Spring 2026") or else from its Classroom creation time.
 * ponytail: Pakistani-university calendar heuristic (Dec–May Spring, Jun–Jul Summer, Aug–Nov Fall;
 * a December-created class belongs to next year's Spring). Teachers who reuse old classes land in
 * the old semester — pinning keeps those visible.
 */
fun semesterOf(name: String, section: String, createdAtMillis: Long): Semester {
    NAME_PATTERN.find("$name $section")?.let { m ->
        val y = m.groupValues[2].toInt()
        return term(m.groupValues[1], if (y < 100) 2000 + y else y)
    }
    val cal = Calendar.getInstance(TimeZone.getTimeZone("Asia/Karachi")).apply { timeInMillis = createdAtMillis }
    val year = cal.get(Calendar.YEAR)
    return when (cal.get(Calendar.MONTH)) {
        Calendar.DECEMBER -> term("spring", year + 1)
        in Calendar.JANUARY..Calendar.MAY -> term("spring", year)
        Calendar.JUNE, Calendar.JULY -> term("summer", year)
        else -> term("fall", year)
    }
}
