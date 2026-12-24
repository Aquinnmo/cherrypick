package com.example.cherrypick

import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlinx.coroutines.test.runTest

class ApiTest {
    private val json = headersOf(HttpHeaders.ContentType, "application/json")

    private fun api(handler: suspend MockRequestHandleScope.(HttpRequestData) -> HttpResponseData) =
        CherrypickApi(HttpClient(MockEngine(handler)), "https://api.test", token = { "id-token" })

    @Test
    fun pick_sendsTheTokenAndAnExplicitNullToClear() = runTest {
        var sent: HttpRequestData? = null
        api { sent = it; respond("{}", headers = json) }.pick("ABC234", "2026020001", null)
        val request = checkNotNull(sent)
        assertEquals("https://api.test/leagues/ABC234/picks/2026020001", request.url.toString())
        assertEquals("Bearer id-token", request.headers[HttpHeaders.Authorization])
        assertEquals("""{"team":null}""", request.body.toByteArray().decodeToString())
    }

    @Test
    fun schedule_readsWhatTheServerSends() = runTest {
        val api = api {
            respond(
                """{"season":"20262027","currentWeek":13,"weeks":[{"number":13,"friday":"2026-12-25","games":[
                {"id":"2026020601","date":"2026-12-26","startTimeUtc":"2026-12-26T23:00:00Z","away":"TBL","home":"FLA",
                "awayScore":null,"homeScore":null,"venue":"Amerant Bank Arena","state":"scheduled","endedIn":null}]}]}""",
                headers = json,
            )
        }
        assertEquals("TBL", api.schedule().weeks.single().games.single().away)
    }

    @Test
    fun leagues_surviveAStatusThisVersionDoesNotKnow() = runTest {
        val api = api {
            respond(
                """{"leagues":[{"id":"A","name":"Pool","memberCount":2,"rank":1,"tied":true,"status":"new"}]}""",
                headers = json,
            )
        }
        assertEquals(PickStatus.NoGames, api.leagues().single().status)
    }

    @Test
    fun errors_carryTheServersMessage() = runTest {
        val refused = api { respond("""{"error":"That game has started."}""", HttpStatusCode.Conflict, json) }
        assertEquals("That game has started.", assertFailsWith<ApiException> { refused.me() }.message)

        val broken = api { respond("<html>", HttpStatusCode.BadGateway) }
        assertEquals("Something went wrong (502).", assertFailsWith<ApiException> { broken.me() }.message)

        val offline = api { throw IllegalStateException("no network") }
        assertEquals(
            "Can't reach Cherrypick. Check your connection and try again.",
            assertFailsWith<ApiException> { offline.me() }.message,
        )
    }
}
