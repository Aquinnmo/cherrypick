package com.example.cherrypick.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.FabPosition
import androidx.compose.material3.HorizontalFloatingToolbar
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.PrimaryScrollableTabRow
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.ToggleButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.example.cherrypick.ApiException
import com.example.cherrypick.CherrypickApi
import com.example.cherrypick.Game
import com.example.cherrypick.GameState
import com.example.cherrypick.LeaguePicks
import com.example.cherrypick.Schedule
import com.example.cherrypick.Standing
import com.example.cherrypick.dayLabel
import com.example.cherrypick.isOpen
import com.example.cherrypick.rankLabel
import com.example.cherrypick.summary
import com.example.cherrypick.winner
import kotlin.time.Clock
import kotlin.time.Instant
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

private enum class Dialog { Invite, Leave }

/** Loads the league, and keeps the schedule fresh so that locks and scores follow the games. */
@Composable
fun PicksScreen(api: CherrypickApi, leagueId: String, onBack: () -> Unit) {
    var league by remember { mutableStateOf<LeaguePicks?>(null) }
    var schedule by remember { mutableStateOf<Schedule?>(null) }
    var standings by remember { mutableStateOf<List<Standing>?>(null) }
    var now by remember { mutableStateOf(Clock.System.now()) }
    var error by remember { mutableStateOf<String?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    val snackbar = remember { SnackbarHostState() }
    val coroutineScope = rememberCoroutineScope()
    val saving = remember { Mutex() }

    RefreshEveryMinute(attempt) {
        now = Clock.System.now()
        try {
            // Loaded once: after that this screen's own picks are ahead of the server's.
            if (league == null) league = api.leaguePicks(leagueId)
            schedule = api.schedule()
            standings = api.standings(leagueId)
            error = null
        } catch (e: ApiException) {
            error = e.message
        }
    }

    fun pick(game: Game, team: String?) {
        val before = league ?: return
        league = before.copy(picks = if (team == null) before.picks - game.id else before.picks + (game.id to team))
        coroutineScope.launch {
            try {
                // One at a time, so the last tap wins, and to the end even if the player leaves the screen.
                withContext(NonCancellable) { saving.withLock { api.pick(leagueId, game.id, team) } }
            } catch (e: ApiException) {
                // The server decides. Show what it really has instead of a pick that isn't saved.
                try {
                    league = saving.withLock { api.leaguePicks(leagueId) }
                } catch (_: ApiException) {
                    league = league?.let { current ->
                        val old = before.picks[game.id]
                        current.copy(picks = if (old == null) current.picks - game.id else current.picks + (game.id to old))
                    }
                }
                snackbar.showSnackbar("Pick not saved. ${e.message}")
            }
        }
    }

    PicksContent(
        league = league,
        schedule = schedule,
        standings = standings,
        now = now,
        error = error,
        snackbar = snackbar,
        onRetry = { error = null; attempt++ },
        onPick = ::pick,
        onLeave = {
            coroutineScope.launch {
                try {
                    api.leaveLeague(leagueId)
                    onBack()
                } catch (e: ApiException) {
                    snackbar.showSnackbar(e.message.orEmpty())
                }
            }
        },
        onBack = onBack,
    )
}

// picks_schematic.jpg -- the most expressive-heavy screen.
// README constraints: header (TopAppBar + week tabs) is static, only the game
// list below it scrolls; grid lines stay implied via spacing, never drawn.
@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun PicksContent(
    league: LeaguePicks?,
    schedule: Schedule?,
    standings: List<Standing>?,
    now: Instant,
    error: String?,
    snackbar: SnackbarHostState,
    onRetry: () -> Unit,
    onPick: (Game, String?) -> Unit,
    onLeave: () -> Unit,
    onBack: () -> Unit,
) {
    val weeks = schedule?.weeks.orEmpty()
    val loaded = league != null && schedule != null
    // Keyed on loaded: the pager must be created with the current week, not moved to it later.
    val currentWeekIndex = weeks.indexOfFirst { it.number == schedule?.currentWeek }.coerceAtLeast(0)
    val standingsPage = weeks.size
    val pagerState = key(loaded) {
        rememberPagerState(initialPage = currentWeekIndex) { weeks.size + 1 }
    }
    val onStandings = pagerState.currentPage == standingsPage
    val coroutineScope = rememberCoroutineScope()
    var menuExpanded by remember { mutableStateOf(false) }
    var dialog by remember { mutableStateOf<Dialog?>(null) }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbar) },
        topBar = {
            Column {
                TopAppBar(
                    title = { Text(league?.name.orEmpty()) },
                    navigationIcon = {
                        IconButton(onClick = onBack) {
                            Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                        }
                    },
                    actions = {
                        if (league != null) {
                            TextButton(onClick = { dialog = Dialog.Invite }) { Text("Invite") }
                            IconButton(onClick = { menuExpanded = true }) {
                                Icon(Icons.Default.MoreVert, contentDescription = "More options")
                            }
                            DropdownMenu(expanded = menuExpanded, onDismissRequest = { menuExpanded = false }) {
                                DropdownMenuItem(
                                    text = { Text("Leave league") },
                                    onClick = { menuExpanded = false; dialog = Dialog.Leave },
                                )
                            }
                        }
                    },
                )
                AnimatedVisibility(visible = loaded && !onStandings) {
                    // Clamp: mid-swipe, currentPage reaches standingsPage while this row
                    // is still composed and animating out. Unclamped that's an out-of-range
                    // selectedTabIndex -- a crash that only reproduces mid-swipe.
                    PrimaryScrollableTabRow(
                        selectedTabIndex = pagerState.currentPage.coerceIn(0, weeks.lastIndex.coerceAtLeast(0)),
                    ) {
                        weeks.forEachIndexed { index, week ->
                            Tab(
                                selected = pagerState.currentPage == index,
                                onClick = { coroutineScope.launch { pagerState.animateScrollToPage(index) } },
                                text = { Text("Week ${week.number}") },
                            )
                        }
                    }
                }
            }
        },
        floatingActionButton = {
            // Segmented control, not two independent buttons -- this is a switcher between
            // two views of one league, not two actions. Selection derives from pagerState,
            // never its own remembered state, so a manual swipe and a tap can't disagree.
            // SegmentedButton over M3E ButtonGroup deliberately: ButtonGroup renders as
            // separate pills, the same shape language as the away/home ToggleButtons above,
            // which would read as "pick Standings to win".
            // View Game is deleted, not rehomed -- the README requirement is deferred.
            if (loaded && weeks.isNotEmpty()) {
                HorizontalFloatingToolbar(expanded = true) {
                    SingleChoiceSegmentedButtonRow {
                        SegmentedButton(
                            selected = !onStandings,
                            onClick = { coroutineScope.launch { pagerState.scrollToPage(currentWeekIndex) } },
                            shape = SegmentedButtonDefaults.itemShape(index = 0, count = 2),
                        ) { Text("Picks") }
                        SegmentedButton(
                            selected = onStandings,
                            // Not animated: from the current week that would fly past half a season.
                            onClick = { coroutineScope.launch { pagerState.scrollToPage(standingsPage) } },
                            shape = SegmentedButtonDefaults.itemShape(index = 1, count = 2),
                        ) { Text("Standings") }
                    }
                }
            }
        },
        floatingActionButtonPosition = FabPosition.Center,
    ) { padding ->
        when {
            !loaded && error != null -> Message(error, Modifier.padding(padding), onRetry)
            league == null || schedule == null -> Loading(Modifier.padding(padding))
            // verticalAlignment defaults to CenterVertically. A page shorter than the
            // viewport gets centered -- invisible on week pages (games overflow), but it
            // floated the standings table into the middle of the screen with ~650px of
            // dead space above and below. Top-align every page, not just standings.
            else -> HorizontalPager(
                state = pagerState,
                verticalAlignment = Alignment.Top,
                modifier = Modifier.fillMaxSize().padding(padding),
            ) { page ->
                when {
                    page < weeks.size -> WeekGameList(weeks[page].games, league.picks, now, onPick)
                    weeks.isEmpty() -> Message("The schedule isn't ready yet. Check back in a few minutes.")
                    standings != null -> StandingsList(standings)
                    error != null -> Message(error, onRetry = onRetry)
                    else -> Loading()
                }
            }
        }
    }

    when (dialog) {
        Dialog.Invite -> InviteDialog(code = league?.id.orEmpty(), onDismiss = { dialog = null })
        Dialog.Leave -> AlertDialog(
            onDismissRequest = { dialog = null },
            title = { Text("Leave ${league?.name}?") },
            text = { Text("You'll drop out of the standings. If you're the last member, the league closes for good.") },
            confirmButton = { TextButton(onClick = { dialog = null; onLeave() }) { Text("Leave") } },
            dismissButton = { TextButton(onClick = { dialog = null }) { Text("Cancel") } },
        )
        null -> Unit
    }
}

@Composable
private fun InviteDialog(code: String, onDismiss: () -> Unit) {
    val clipboard = LocalClipboardManager.current
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Invite friends") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                Text("They choose Join league and enter this code:")
                Text(
                    code,
                    style = MaterialTheme.typography.displaySmall,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        },
        confirmButton = {
            TextButton(onClick = { clipboard.setText(AnnotatedString(code)); onDismiss() }) { Text("Copy code") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Close") } },
    )
}

@Composable
private fun WeekGameList(
    games: List<Game>,
    picks: Map<String, String>,
    now: Instant,
    onPick: (Game, String?) -> Unit,
) {
    // Days are implied by spacing between groups, never a drawn rule.
    LazyColumn(
        // Extra bottom padding so the last row isn't hidden behind the FloatingToolbar.
        contentPadding = PaddingValues(top = 8.dp, bottom = 96.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        games.groupBy { it.date }.forEach { (date, dayGames) ->
            item {
                Text(
                    date.dayLabel(),
                    style = MaterialTheme.typography.titleMedium,
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
                )
            }
            items(dayGames, key = Game::id) { game ->
                GameRow(game, picks[game.id], now, onPick, modifier = Modifier.padding(horizontal = 16.dp))
            }
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun GameRow(
    game: Game,
    picked: String?,
    now: Instant,
    onPick: (Game, String?) -> Unit,
    modifier: Modifier = Modifier,
) {
    val open = game.isOpen(now)
    Column(modifier = modifier.fillMaxWidth().padding(vertical = 8.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(game.summary(now), modifier = Modifier.weight(1f))
            if (!open && game.state != GameState.Postponed) PickResult(game, picked)
        }
        Row(
            modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            listOf(game.away, game.home).forEach { team ->
                ToggleButton(
                    checked = picked == team,
                    onCheckedChange = { checked -> onPick(game, if (checked) team else null) },
                    enabled = open,
                    modifier = Modifier.weight(1f),
                ) {
                    Text(team)
                }
            }
        }
    }
}

/** Locked buttons are all grey, so say in words what was picked and how it went. */
@Composable
private fun PickResult(game: Game, picked: String?) {
    val winner = game.winner
    val (text, color) = when {
        picked == null -> "No pick" to MaterialTheme.colorScheme.onSurfaceVariant
        winner == null -> "Picked $picked" to MaterialTheme.colorScheme.onSurface
        picked == winner -> "✅ $picked" to Color(0xFF2E7D32)
        else -> "❌ $picked" to Color(0xFFC62828)
    }
    Text(text, color = color, fontWeight = FontWeight.Medium)
}

@Composable
private fun StandingsList(standings: List<Standing>) {
    LazyColumn(
        // Same 96dp bottom inset as WeekGameList so the last row clears the toolbar.
        contentPadding = PaddingValues(top = 8.dp, bottom = 96.dp),
    ) {
        item { StandingRow("", "Player", "Record", "Points", FontWeight.Medium) }
        items(standings) { standing ->
            StandingRow(
                rank = rankLabel(standing.rank, standing.tied),
                name = standing.name,
                record = "${standing.correct}-${standing.incorrect}",
                points = "${standing.points}",
                weight = if (standing.isMe) FontWeight.Bold else FontWeight.Normal,
                background = if (standing.isMe) MaterialTheme.colorScheme.secondaryContainer else Color.Transparent,
            )
        }
    }
}

@Composable
private fun StandingRow(
    rank: String,
    name: String,
    record: String,
    points: String,
    weight: FontWeight,
    background: Color = Color.Transparent,
) {
    Row(
        modifier = Modifier.fillMaxWidth().background(background).padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(rank, fontWeight = weight, modifier = Modifier.weight(0.8f))
        Text(name, fontWeight = weight, modifier = Modifier.weight(2f))
        Text(record, fontWeight = weight, modifier = Modifier.weight(1f), textAlign = TextAlign.End)
        Text(points, fontWeight = weight, modifier = Modifier.weight(1f), textAlign = TextAlign.End)
    }
}
