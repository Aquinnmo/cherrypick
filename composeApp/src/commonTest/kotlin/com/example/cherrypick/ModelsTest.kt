package com.example.cherrypick

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.seconds
import kotlin.time.Instant
import kotlinx.datetime.LocalDate
import kotlinx.datetime.TimeZone

class ModelsTest {
    private val start = Instant.parse("2026-10-08T23:00:00Z")
    private val newYork = TimeZone.of("America/New_York")
    private val game = Game(
        id = "1",
        date = LocalDate(2026, 10, 8),
        startTimeUtc = start,
        away = "TOR",
        home = "MTL",
        venue = "Bell Centre",
        state = GameState.Scheduled,
    )

    @Test
    fun startTime_isShownInTheLocalZone() {
        // America/New_York is UTC-4 in October (EDT) -> 23:00 UTC == 7:00 PM local.
        assertEquals("7:00 PM", game.localStartLabel(newYork))
        assertEquals("12:00 AM", game.localStartLabel(TimeZone.of("Europe/London")))
    }

    @Test
    fun picks_closeAtTheStartTime() {
        assertTrue(game.isOpen(start - 1.seconds))
        assertFalse(game.isOpen(start))
        assertFalse(game.copy(state = GameState.Live).isOpen(start - 1.seconds))
    }

    @Test
    fun summary_followsTheGame() {
        val scored = game.copy(awayScore = 3, homeScore = 2)
        assertEquals("7:00 PM · Bell Centre", game.summary(start - 1.seconds, newYork))
        assertEquals("Starting · Bell Centre", game.summary(start, newYork))
        assertEquals("Live · TOR 3, MTL 2", scored.copy(state = GameState.Live).summary(start))
        assertEquals("Final · TOR 3, MTL 2", scored.copy(state = GameState.Final, endedIn = "REG").summary(start))
        assertEquals("Final/SO · TOR 3, MTL 2", scored.copy(state = GameState.Final, endedIn = "SO").summary(start))
    }

    @Test
    fun labels_matchTheSchematics() {
        assertEquals("Saturday, Dec 26", LocalDate(2026, 12, 26).dayLabel())
        assertEquals(
            listOf("1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "T10th"),
            listOf(1, 2, 3, 4, 11, 12, 13, 21).map { rankLabel(it, tied = false) } + rankLabel(10, tied = true),
        )
    }
}
