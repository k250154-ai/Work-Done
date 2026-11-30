package com.example.auth

import android.app.Activity
import android.app.PendingIntent
import android.content.Intent
import android.net.Uri
import android.util.Base64
import com.example.BuildConfig
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.common.api.CommonStatusCodes
import com.google.android.gms.common.api.Scope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.job
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.FormBody
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.InetAddress
import java.net.ServerSocket
import java.net.SocketException
import java.net.SocketTimeoutException
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume

sealed interface ClassroomAuthOutcome {
    data class Authorized(val accessToken: String) : ClassroomAuthOutcome
    data class NeedsConsent(val pendingIntent: PendingIntent) : ClassroomAuthOutcome
    data class Failure(val message: String, val isSetupError: Boolean = false) : ClassroomAuthOutcome
}

object GoogleClassroomAuthManager {

    const val DEBUG_SHA1 = "AE:CC:3B:7B:BD:A3:56:6C:BF:75:E9:D7:8F:5A:64:2D:52:77:49:C5"
    const val LOOPBACK_PORT = 8765
    const val LOOPBACK_REDIRECT_URI = "http://127.0.0.1:8765/callback"
    private const val PLACEHOLDER_SECRET = "MY_GOOGLE_OAUTH_CLIENT_SECRET"

    val CLASSROOM_SCOPE_STRINGS: List<String> = listOf(
        "openid",
        "https://www.googleapis.com/auth/userinfo.email",
        "https://www.googleapis.com/auth/userinfo.profile",
        "https://www.googleapis.com/auth/classroom.courses.readonly",
        "https://www.googleapis.com/auth/classroom.announcements.readonly",
        "https://www.googleapis.com/auth/classroom.coursework.me",
        "https://www.googleapis.com/auth/classroom.courseworkmaterials.readonly",
        "https://www.googleapis.com/auth/classroom.rosters.readonly"
    )

    val CLASSROOM_SCOPES: List<Scope> = CLASSROOM_SCOPE_STRINGS.map(::Scope)

    private val httpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .build()
    }

    /**
     * Requests Classroom OAuth authorization in a single Google Play Services flow.
     */
    suspend fun authorizeClassroomAccess(
        activity: Activity
    ): ClassroomAuthOutcome = suspendCancellableCoroutine { cont ->
        val authRequest = AuthorizationRequest.builder()
            .setRequestedScopes(CLASSROOM_SCOPES)
            .build()

        Identity.getAuthorizationClient(activity)
            .authorize(authRequest)
            .addOnSuccessListener { authorizationResult ->
                if (!cont.isActive) return@addOnSuccessListener
                val pendingIntent = authorizationResult.pendingIntent
                val token = authorizationResult.accessToken
                when {
                    authorizationResult.hasResolution() && pendingIntent != null -> {
                        cont.resume(ClassroomAuthOutcome.NeedsConsent(pendingIntent))
                    }
                    !token.isNullOrBlank() -> {
                        cont.resume(ClassroomAuthOutcome.Authorized(token))
                    }
                    else -> {
                        cont.resume(
                            ClassroomAuthOutcome.Failure(
                                message = "Google did not return a Classroom access token. Try 'Sign in via Browser' below.",
                                isSetupError = true
                            )
                        )
                    }
                }
            }
            .addOnFailureListener { e ->
                if (!cont.isActive) return@addOnFailureListener
                val code = (e as? ApiException)?.statusCode
                val isConfig = code == CommonStatusCodes.INTERNAL_ERROR ||
                    code == CommonStatusCodes.DEVELOPER_ERROR ||
                    code == CommonStatusCodes.SIGN_IN_REQUIRED
                val msg = when (code) {
                    CommonStatusCodes.INTERNAL_ERROR ->
                        "Google Play Services returned error 8. Try 'Sign in via Browser' below with your ClassroomBot OAuth client, or register an Android OAuth client in classroombot-514111."
                    CommonStatusCodes.DEVELOPER_ERROR ->
                        "Android OAuth configuration mismatch (code 10). Try 'Sign in via Browser' below."
                    CommonStatusCodes.SIGN_IN_REQUIRED ->
                        "No Google account is active on this device. Try 'Sign in via Browser' below."
                    else -> e.localizedMessage ?: "Classroom authorization failed."
                }
                cont.resume(ClassroomAuthOutcome.Failure(msg, isSetupError = isConfig))
            }
    }

    fun extractAuthorizationFromIntent(
        activity: Activity,
        resultCode: Int,
        data: Intent?
    ): ClassroomAuthOutcome {
        if (resultCode == Activity.RESULT_CANCELED && data == null) {
            return ClassroomAuthOutcome.Failure("Google sign-in was cancelled.")
        }
        return try {
            val result = Identity.getAuthorizationClient(activity)
                .getAuthorizationResultFromIntent(data)
            val token = result.accessToken
            if (!token.isNullOrBlank()) {
                ClassroomAuthOutcome.Authorized(token)
            } else {
                ClassroomAuthOutcome.Failure(
                    "Authorization finished without a Classroom token. Try 'Sign in via Browser' below.",
                    isSetupError = true
                )
            }
        } catch (e: ApiException) {
            val code = e.statusCode
            when (code) {
                CommonStatusCodes.CANCELED ->
                    ClassroomAuthOutcome.Failure("Google sign-in was cancelled.")
                CommonStatusCodes.INTERNAL_ERROR, CommonStatusCodes.DEVELOPER_ERROR ->
                    ClassroomAuthOutcome.Failure(
                        "Google Play Services failed (code $code). Try 'Sign in via Browser' below with your ClassroomBot OAuth client, or add an Android OAuth client in classroombot-514111.",
                        isSetupError = true
                    )
                else ->
                    ClassroomAuthOutcome.Failure(
                        "Authorization failed (code $code). Please try again.",
                        isSetupError = true
                    )
            }
        } catch (e: Exception) {
            ClassroomAuthOutcome.Failure(
                e.localizedMessage ?: "Failed to read Google authorization result.",
                isSetupError = true
            )
        }
    }

    /**
     * Browser OAuth 2.0 + PKCE loopback flow against accounts.google.com
     * (never uses developers.google.com, so Google Workspace accounts work).
     */
    suspend fun authorizeViaBrowserLoopback(
        activity: Activity,
        clientId: String
    ): ClassroomAuthOutcome = withContext(Dispatchers.IO) {
        val cleanClientId = clientId.trim()
        val clientSecret = BuildConfig.GOOGLE_OAUTH_CLIENT_SECRET.trim()
        if (cleanClientId.isBlank()) {
            return@withContext ClassroomAuthOutcome.Failure(
                "Missing OAuth client ID in app configuration.",
                isSetupError = true
            )
        }
        if (clientSecret.isBlank() || clientSecret == PLACEHOLDER_SECRET) {
            return@withContext ClassroomAuthOutcome.Failure(
                "Add GOOGLE_OAUTH_CLIENT_SECRET in the AI Studio Secrets panel to use Browser Sign-In with your Web OAuth client.",
                isSetupError = true
            )
        }

        val codeVerifier = generateRandomUrlSafeString(64)
        val codeChallenge = sha256Base64Url(codeVerifier)
        val expectedState = generateRandomUrlSafeString(24)

        val authUri = Uri.parse("https://accounts.google.com/o/oauth2/v2/auth")
            .buildUpon()
            .appendQueryParameter("client_id", cleanClientId)
            .appendQueryParameter("redirect_uri", LOOPBACK_REDIRECT_URI)
            .appendQueryParameter("response_type", "code")
            .appendQueryParameter("scope", CLASSROOM_SCOPE_STRINGS.joinToString(" "))
            .appendQueryParameter("code_challenge", codeChallenge)
            .appendQueryParameter("code_challenge_method", "S256")
            .appendQueryParameter("state", expectedState)
            .appendQueryParameter("access_type", "offline")
            .appendQueryParameter("prompt", "consent")
            .build()

        var serverSocket: ServerSocket? = null
        var cancellationHandle: kotlinx.coroutines.DisposableHandle? = null
        try {
            val socket = ServerSocket(
                LOOPBACK_PORT,
                4,
                InetAddress.getByName("127.0.0.1")
            ).apply {
                reuseAddress = true
                soTimeout = 150_000
            }
            serverSocket = socket
            cancellationHandle = coroutineContext.job.invokeOnCompletion {
                runCatching { socket.close() }
            }

            withContext(Dispatchers.Main) {
                val browserIntent = Intent(Intent.ACTION_VIEW, authUri)
                activity.startActivity(browserIntent)
            }

            val authCode = waitForLoopbackCallback(
                serverSocket = socket,
                expectedState = expectedState
            )

            exchangeAuthCodeForToken(
                code = authCode,
                clientId = cleanClientId,
                clientSecret = clientSecret,
                codeVerifier = codeVerifier
            )
        } catch (ce: CancellationException) {
            throw ce
        } catch (_: SocketTimeoutException) {
            ClassroomAuthOutcome.Failure(
                "Browser sign-in timed out. If Google showed redirect_uri_mismatch, add $LOOPBACK_REDIRECT_URI to Authorized redirect URIs in classroombot-514111.",
                isSetupError = true
            )
        } catch (_: SocketException) {
            ClassroomAuthOutcome.Failure("Browser sign-in was cancelled.")
        } catch (e: IllegalStateException) {
            ClassroomAuthOutcome.Failure(
                e.message ?: "Browser authorization was cancelled or rejected.",
                isSetupError = true
            )
        } catch (e: Exception) {
            ClassroomAuthOutcome.Failure(
                e.localizedMessage ?: "Browser OAuth flow failed.",
                isSetupError = true
            )
        } finally {
            cancellationHandle?.dispose()
            runCatching { serverSocket?.close() }
        }
    }

    private fun waitForLoopbackCallback(
        serverSocket: ServerSocket,
        expectedState: String
    ): String {
        while (true) {
            val socket = serverSocket.accept()
            socket.use { client ->
                val reader = BufferedReader(InputStreamReader(client.getInputStream()))
                val requestLine = reader.readLine() ?: ""
                val pathAndQuery = requestLine.split(" ").getOrNull(1) ?: "/"
                if (!pathAndQuery.startsWith("/callback")) {
                    writeHttpResponse(
                        client.getOutputStream(),
                        status = "404 Not Found",
                        body = "Not found"
                    )
                    return@use
                }

                val callbackUri = Uri.parse("http://127.0.0.1:$LOOPBACK_PORT$pathAndQuery")
                val errorParam = callbackUri.getQueryParameter("error")
                val stateParam = callbackUri.getQueryParameter("state")
                val codeParam = callbackUri.getQueryParameter("code")

                if (!errorParam.isNullOrBlank()) {
                    writeHttpResponse(
                        client.getOutputStream(),
                        status = "200 OK",
                        body = buildResultHtml(
                            title = "Sign-in cancelled",
                            subtitle = "Google returned: $errorParam. You can return to ClassSync."
                        )
                    )
                    throw IllegalStateException("Google OAuth returned error: $errorParam")
                }

                if (stateParam != expectedState || codeParam.isNullOrBlank()) {
                    writeHttpResponse(
                        client.getOutputStream(),
                        status = "400 Bad Request",
                        body = buildResultHtml(
                            title = "Verification failed",
                            subtitle = "Invalid OAuth state or missing authorization code."
                        )
                    )
                    throw IllegalStateException("Invalid OAuth state or missing authorization code.")
                }

                writeHttpResponse(
                    client.getOutputStream(),
                    status = "200 OK",
                    body = buildResultHtml(
                        title = "Connected to ClassSync",
                        subtitle = "Authorization complete! Switch back to the ClassSync app to sync your courses."
                    )
                )
                return codeParam
            }
        }
    }

    private fun exchangeAuthCodeForToken(
        code: String,
        clientId: String,
        clientSecret: String,
        codeVerifier: String
    ): ClassroomAuthOutcome {
        val formBody = FormBody.Builder()
            .add("code", code)
            .add("client_id", clientId)
            .add("client_secret", clientSecret)
            .add("redirect_uri", LOOPBACK_REDIRECT_URI)
            .add("grant_type", "authorization_code")
            .add("code_verifier", codeVerifier)
            .build()

        val request = Request.Builder()
            .url("https://oauth2.googleapis.com/token")
            .post(formBody)
            .build()

        httpClient.newCall(request).execute().use { response ->
            val rawBody = response.body?.string().orEmpty()
            val json = runCatching { JSONObject(rawBody) }.getOrNull()
            if (!response.isSuccessful) {
                val err = json?.optString("error_description")?.takeIf { it.isNotBlank() }
                    ?: json?.optString("error")?.takeIf { it.isNotBlank() }
                    ?: "HTTP ${response.code}"
                return ClassroomAuthOutcome.Failure(
                    "Token exchange failed: $err. Verify GOOGLE_OAUTH_CLIENT_SECRET in AI Studio Secrets and Authorized redirect URI $LOOPBACK_REDIRECT_URI.",
                    isSetupError = true
                )
            }
            val accessToken = json?.optString("access_token").orEmpty()
            return if (accessToken.isNotBlank()) {
                ClassroomAuthOutcome.Authorized(accessToken)
            } else {
                ClassroomAuthOutcome.Failure(
                    "Google token response did not contain an access_token.",
                    isSetupError = true
                )
            }
        }
    }

    private fun writeHttpResponse(
        output: java.io.OutputStream,
        status: String,
        body: String
    ) {
        val bytes = body.toByteArray(StandardCharsets.UTF_8)
        val headers = "HTTP/1.1 $status\r\n" +
            "Content-Type: text/html; charset=utf-8\r\n" +
            "Content-Length: ${bytes.size}\r\n" +
            "Connection: close\r\n\r\n"
        output.write(headers.toByteArray(StandardCharsets.UTF_8))
        output.write(bytes)
        output.flush()
    }

    private fun buildResultHtml(title: String, subtitle: String): String = """
        <!DOCTYPE html>
        <html>
        <head>
          <meta name="viewport" content="width=device-width, initial-scale=1.0" />
          <title>$title</title>
          <style>
            body { background:#0B0E11; color:#E8EEF2; font-family:sans-serif; display:flex; align-items:center; justify-content:center; min-height:100vh; margin:0; padding:24px; }
            .card { background:#13181E; border:1px solid #26303B; border-radius:20px; padding:28px; max-width:360px; text-align:center; }
            h1 { color:#7CD49A; font-size:20px; margin:0 0 10px 0; }
            p { color:#A7B4C0; font-size:14px; line-height:1.5; margin:0; }
          </style>
        </head>
        <body>
          <div class="card">
            <h1>$title</h1>
            <p>$subtitle</p>
          </div>
        </body>
        </html>
    """.trimIndent()

    private fun generateRandomUrlSafeString(byteLength: Int): String {
        val bytes = ByteArray(byteLength)
        SecureRandom().nextBytes(bytes)
        return Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    }

    private fun sha256Base64Url(input: String): String {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(input.toByteArray(StandardCharsets.US_ASCII))
        return Base64.encodeToString(digest, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    }
}
