package com.example.cherrypick

import androidx.compose.ui.graphics.Color
import kotlin.time.Instant
import kotlinx.datetime.LocalDate
import kotlinx.datetime.TimeZone
import kotlinx.datetime.toLocalDateTime
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

// What the API sends. The rules behind these numbers live in server/src.

@Serializable
enum class PickStatus(val emoji: String, val label: String, val tint: Color) {
    @SerialName("allPicksMade") AllPicksMade("✅", "All picks made", Color(0xFF2E7D32)),
    @SerialName("makePicksNow") MakePicksNow("❎", "Make picks now", Color(0xFFC62828)),
    @SerialName("pickedLate") PickedLate("🫠", "Picked late", Color(0xFF9A6700)),
    @SerialName("missedPicks") MissedPicks("😢", "Missed picks", Color(0xFF1565C0)),
    @SerialName("gamesStarted") GamesStarted("😲", "Games Started!", Color(0xFFBF4F00)),
    @SerialName("noGames") NoGames("🏒", "No games", Color(0xFF616161)),
}

@Serializable
data class User(val uid: String, val name: String? = null)

@Serializable
data class League(
    val id: String,
    val name: String,
    val memberCount: Int,
    val rank: Int,
    val tied: Boolean,
    val status: PickStatus = PickStatus.NoGames,
)

@Serializable
data class LeagueRef(val id: String, val name: String)

/** One league from the signed-in user's side: [picks] maps a game id to a team. */
@Serializable
data class LeaguePicks(val id: String, val name: String, val picks: Map<String, String>)

@Serializable
data class Schedule(val season: String?, val currentWeek: Int?, val weeks: List<Week>)

@Serializable
data class Week(val number: Int, val games: List<Game>)

@Serializable
enum class GameState {
    @SerialName("scheduled") Scheduled,
    @SerialName("live") Live,
    @SerialName("final") Final,
    @SerialName("postponed") Postponed,
}

@Serializable
data class Game(
    val id: String,
    val date: LocalDate,
    val startTimeUtc: Instant,
    val away: String,
    val home: String,
    val awayScore: Int? = null,
    val homeScore: Int? = null,
    val venue: String,
    val state: GameState,
    val endedIn: String? = null,
)

@Serializable
data class Standing(
    val name: String,
    val rank: Int,
    val tied: Boolean,
    val points: Int,
    val correct: Int,
    val incorrect: Int,
    val perfectWeeks: Int,
    val isMe: Boolean,
)

/** The API enforces this too. Here it only decides whether the buttons are enabled. */
fun Game.isOpen(now: Instant): Boolean = state == GameState.Scheduled && now < startTimeUtc

val Game.winner: String?
    get() {
        val away = awayScore ?: return null
        val home = homeScore ?: return null
        return if (state != GameState.Final || away == home) null else if (away > home) this.away else this.home
    }

/** "7:00 PM · Bell Centre", "Live · TOR 2, MTL 1", "Final/OT · TOR 2, MTL 1" or "Postponed". */
fun Game.summary(now: Instant, timeZone: TimeZone = TimeZone.currentSystemDefault()): String {
    val score = if (awayScore != null && homeScore != null) " · $away $awayScore, $home $homeScore" else ""
    return when (state) {
        GameState.Postponed -> "Postponed"
        GameState.Live -> "Live$score"
        GameState.Final -> "Final" + (endedIn?.takeIf { it != "REG" }?.let { "/$it" } ?: "") + score
        GameState.Scheduled ->
            if (isOpen(now)) "${localStartLabel(timeZone)} · $venue" else "Starting · $venue"
    }
}

// README: "times should be set to the user's local time."
fun Game.localStartLabel(timeZone: TimeZone = TimeZone.currentSystemDefault()): String {
    val local = startTimeUtc.toLocalDateTime(timeZone)
    val hour = if (local.hour % 12 == 0) 12 else local.hour % 12
    return "$hour:${local.minute.toString().padStart(2, '0')} ${if (local.hour < 12) "AM" else "PM"}"
}

/** "Saturday, Dec 26" */
fun LocalDate.dayLabel(): String {
    fun String.capitalized() = lowercase().replaceFirstChar(Char::uppercase)
    return "${dayOfWeek.name.capitalized()}, ${month.name.take(3).capitalized()} $day"
}

/** "1st", or "T10th" for a shared rank. */
fun rankLabel(rank: Int, tied: Boolean): String {
    val suffix = when {
        rank % 100 in 11..13 -> "th"
        rank % 10 == 1 -> "st"
        rank % 10 == 2 -> "nd"
        rank % 10 == 3 -> "rd"
        else -> "th"
    }
    return (if (tied) "T" else "") + rank + suffix
}
