package com.example.cherrypick

import dev.gitlive.firebase.Firebase
import dev.gitlive.firebase.auth.auth
import io.ktor.client.HttpClient
import io.ktor.client.call.body
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.client.request.HttpRequestBuilder
import io.ktor.client.request.bearerAuth
import io.ktor.client.request.request
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.http.ContentType
import io.ktor.http.HttpMethod
import io.ktor.http.contentType
import io.ktor.http.isSuccess
import io.ktor.serialization.kotlinx.json.json
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * Where the Worker in /server is deployed. `npm run deploy` prints the address.
 * For a local API from the Android emulator, use "http://10.0.2.2:8787".
 */
const val API_BASE_URL = "https://cherrypick-api.example.workers.dev"

/** [message] is written for the player and can be shown as it is. */
class ApiException(message: String, cause: Throwable? = null) : Exception(message, cause)

@Serializable private data class ErrorBody(val error: String)
@Serializable private data class NameBody(val name: String)
@Serializable private data class CodeBody(val code: String)
@Serializable private data class PickBody(val team: String?)
@Serializable private data class LeaguesBody(val leagues: List<League>)
@Serializable private data class StandingsBody(val standings: List<Standing>)

private suspend fun firebaseToken(): String =
    Firebase.auth.currentUser?.getIdToken(false) ?: throw ApiException("Sign in first.")

class CherrypickApi(
    client: HttpClient = HttpClient(),
    private val baseUrl: String = API_BASE_URL,
    private val token: suspend () -> String = ::firebaseToken,
) {
    private val client = client.config {
        install(ContentNegotiation) {
            // Lets the server add fields and statuses without breaking installed apps.
            json(Json { ignoreUnknownKeys = true; coerceInputValues = true })
        }
        install(HttpTimeout) { requestTimeoutMillis = 15_000 }
    }

    suspend fun me(): User = call(HttpMethod.Get, "me").body()

    suspend fun setName(name: String): User = call(HttpMethod.Put, "me", NameBody(name)).body()

    suspend fun schedule(): Schedule = call(HttpMethod.Get, "schedule").body()

    suspend fun leagues(): List<League> =
        call(HttpMethod.Get, "leagues").body<LeaguesBody>().leagues

    suspend fun createLeague(name: String): LeagueRef =
        call(HttpMethod.Post, "leagues", NameBody(name)).body()

    suspend fun joinLeague(code: String): LeagueRef =
        call(HttpMethod.Post, "leagues/join", CodeBody(code)).body()

    suspend fun leaveLeague(leagueId: String) {
        call(HttpMethod.Delete, "leagues/$leagueId/membership")
    }

    suspend fun leaguePicks(leagueId: String): LeaguePicks =
        call(HttpMethod.Get, "leagues/$leagueId").body()

    suspend fun standings(leagueId: String): List<Standing> =
        call(HttpMethod.Get, "leagues/$leagueId/standings").body<StandingsBody>().standings

    /** A null [team] clears the pick. */
    suspend fun pick(leagueId: String, gameId: String, team: String?) {
        call(HttpMethod.Put, "leagues/$leagueId/picks/$gameId", PickBody(team))
    }

    private suspend inline fun call(method: HttpMethod, path: String): HttpResponse =
        send(method, path) {}

    private suspend inline fun <reified T : Any> call(method: HttpMethod, path: String, body: T): HttpResponse =
        send(method, path) {
            contentType(ContentType.Application.Json)
            setBody(body)
        }

    private suspend fun send(
        method: HttpMethod,
        path: String,
        configure: HttpRequestBuilder.() -> Unit,
    ): HttpResponse {
        val response = try {
            val idToken = token()
            client.request("$baseUrl/$path") {
                this.method = method
                bearerAuth(idToken)
                configure()
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiException) {
            throw e
        } catch (e: Exception) {
            throw ApiException("Can't reach Cherrypick. Check your connection and try again.", e)
        }
        if (response.status.isSuccess()) return response
        val message = runCatching { response.body<ErrorBody>().error }.getOrNull()
        throw ApiException(message ?: "Something went wrong (${response.status.value}).")
    }
}
