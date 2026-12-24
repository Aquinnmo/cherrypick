package com.example.cherrypick.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.example.cherrypick.ApiException
import com.example.cherrypick.CherrypickApi
import com.example.cherrypick.League
import com.example.cherrypick.rankLabel

private enum class Prompt { Create, Join, Rename }

// leagues_schematic.jpg -- README calls the AI mockup "pretty bad", schematic wins:
// name, place and pick status for each league, with a menu in the corner.
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LeaguesScreen(api: CherrypickApi, onLeagueClick: (String) -> Unit, onSignOut: () -> Unit) {
    var leagues by remember { mutableStateOf<List<League>?>(null) }
    var name by remember { mutableStateOf<String?>(null) }
    var nameMissing by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    var menuExpanded by remember { mutableStateOf(false) }
    var prompt by rememberSaveable { mutableStateOf<Prompt?>(null) }

    RefreshEveryMinute(attempt) {
        try {
            if (name == null) {
                name = api.me().name
                nameMissing = name == null
            }
            leagues = api.leagues()
            error = null
        } catch (e: ApiException) {
            error = e.message
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Your Leagues") },
                actions = {
                    IconButton(onClick = { menuExpanded = true }) {
                        Icon(Icons.Default.MoreVert, contentDescription = "More options")
                    }
                    DropdownMenu(expanded = menuExpanded, onDismissRequest = { menuExpanded = false }) {
                        DropdownMenuItem(
                            text = { Text("Change display name") },
                            onClick = { menuExpanded = false; prompt = Prompt.Rename },
                        )
                        DropdownMenuItem(
                            text = { Text("Sign out") },
                            onClick = { menuExpanded = false; onSignOut() },
                        )
                    }
                },
            )
        },
        bottomBar = {
            Row(
                modifier = Modifier.fillMaxWidth().navigationBarsPadding().padding(16.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                OutlinedButton(onClick = { prompt = Prompt.Join }, modifier = Modifier.weight(1f)) {
                    Text("Join league")
                }
                Button(onClick = { prompt = Prompt.Create }, modifier = Modifier.weight(1f)) {
                    Text("Create league")
                }
            }
        },
    ) { padding ->
        val loaded = leagues
        when {
            // A failed refresh keeps showing the leagues it already has.
            loaded == null && error != null ->
                Message(error.orEmpty(), Modifier.padding(padding), onRetry = { error = null; attempt++ })
            loaded == null -> Loading(Modifier.padding(padding))
            loaded.isEmpty() ->
                Message("You're not in a league yet. Create one, or join with a friend's code.", Modifier.padding(padding))
            else -> LazyColumn(
                modifier = Modifier.fillMaxSize().padding(padding),
                contentPadding = PaddingValues(vertical = 8.dp),
            ) {
                items(loaded, key = League::id) { league ->
                    LeagueCard(league = league, onClick = { onLeagueClick(league.id) })
                }
            }
        }
    }

    if (nameMissing) {
        TextPrompt(title = "What should we call you?", label = "display name", action = "Save") {
            name = api.setName(it).name
            nameMissing = false
        }
    } else {
        when (prompt) {
            Prompt.Create -> TextPrompt(
                title = "Create a league",
                label = "league name",
                action = "Create",
                onDismiss = { prompt = null },
            ) {
                val league = api.createLeague(it)
                prompt = null
                onLeagueClick(league.id)
            }
            Prompt.Join -> TextPrompt(
                title = "Join a league",
                label = "invite code",
                action = "Join",
                onDismiss = { prompt = null },
            ) {
                val league = api.joinLeague(it)
                prompt = null
                onLeagueClick(league.id)
            }
            Prompt.Rename -> TextPrompt(
                title = "Change display name",
                label = "display name",
                action = "Save",
                initial = name.orEmpty(),
                onDismiss = { prompt = null },
            ) {
                name = api.setName(it).name
                prompt = null
            }
            null -> Unit
        }
    }
}

@Composable
private fun LeagueCard(league: League, onClick: () -> Unit) {
    Card(
        onClick = onClick,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(16.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(league.name, style = MaterialTheme.typography.titleMedium)
                Text(
                    "${rankLabel(league.rank, league.tied)} place of ${league.memberCount}",
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
            Text("${league.status.emoji} ${league.status.label}", color = league.status.tint)
        }
    }
}
