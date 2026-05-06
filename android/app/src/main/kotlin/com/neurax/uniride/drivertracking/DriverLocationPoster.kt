package com.neurax.uniride.drivertracking

import com.google.firebase.auth.FirebaseAuth
import java.io.BufferedReader
import java.io.IOException
import java.io.InputStream
import java.io.InputStreamReader
import java.net.ConnectException
import java.net.HttpURLConnection
import java.net.NoRouteToHostException
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.URI
import java.net.UnknownHostException
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.concurrent.atomic.AtomicReference
import javax.net.ssl.SSLException
import javax.net.ssl.SSLHandshakeException

internal class DriverLocationPoster {
    private val latestConfig = AtomicReference(DriverLocationPosterConfig())

    fun updateAuthContext(authContext: Map<String, Any?>?) {
        latestConfig.set(DriverLocationPosterConfig.fromAuthContext(authContext))
    }

    fun clearAuthContext() {
        latestConfig.set(DriverLocationPosterConfig())
    }

    fun currentAuthContext(): Map<String, Any?> {
        return latestConfig.get().toMap()
    }

    suspend fun postLocation(location: DriverTrackingLocationSample): DriverLocationPostResult {
        val config = latestConfig.get()
        val endpoint = config.driverLocationEndpoint
        if (endpoint == null) {
            return DriverLocationPostResult.Delayed(
                message = "Native driver tracking is missing its API base URL.",
                failureReason = DriverLocationFailureReason.API_BASE_URL_UNAVAILABLE.wireValue,
            )
        }

        var idTokenFailure: Throwable? = null
        val idToken =
            try {
                FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
            } catch (error: Throwable) {
                idTokenFailure = error
                null
            }
        if (idToken.isNullOrBlank()) {
            return DriverLocationPostResult.AuthFailure(
                message = "Native driver tracking could not get a Firebase auth token.",
                failureReason = DriverLocationFailureReason.AUTH_TOKEN_UNAVAILABLE.wireValue,
                exceptionClass = idTokenFailure?.javaClass?.simpleName,
            )
        }

        val connection =
            runCatching { endpoint.openConnection() as HttpURLConnection }.getOrElse { error ->
                return DriverLocationPostResult.Delayed(
                    message = "Native driver tracking could not open its backend connection.",
                    failureReason = DriverLocationFailureReason.CONNECTION_OPEN_FAILED.wireValue,
                    exceptionClass = error.javaClass.simpleName,
                    endpointHost = endpoint.safeHost(),
                )
            }

        return try {
            connection.requestMethod = "POST"
            connection.doOutput = true
            connection.connectTimeout = 8_000
            connection.readTimeout = 12_000
            connection.useCaches = false
            connection.instanceFollowRedirects = false
            connection.setRequestProperty("Content-Type", "application/json")
            connection.setRequestProperty("Authorization", "Bearer $idToken")

            val payload = location.toJsonString().toByteArray(StandardCharsets.UTF_8)
            connection.outputStream.use { output ->
                output.write(payload)
                output.flush()
            }

            val responseCode = connection.responseCode
            val responseBody =
                readBody(
                    if (responseCode in 200..299) {
                        connection.inputStream
                    } else {
                        connection.errorStream ?: connection.inputStream
                    },
                )

            if (responseCode !in 200..299) {
                if (responseCode == HttpURLConnection.HTTP_UNAUTHORIZED ||
                    responseCode == HttpURLConnection.HTTP_FORBIDDEN
                ) {
                    DriverLocationPostResult.AuthFailure(
                        message = "Native driver tracking auth was rejected by the server.",
                        responseCode = responseCode,
                        failureReason = DriverLocationFailureReason.AUTH_REJECTED.wireValue,
                        endpointHost = endpoint.safeHost(),
                    )
                } else {
                    DriverLocationPostResult.Delayed(
                        message = "Native driver tracking location was rejected by the server.",
                        responseCode = responseCode,
                        failureReason = DriverLocationFailureReason.SERVER_REJECTED.wireValue,
                        endpointHost = endpoint.safeHost(),
                    )
                }
            } else {
                val ack = DriverTrackingAck.tryParse(responseBody, location)
                if (ack == null) {
                    DriverLocationPostResult.Delayed(
                        message = "Native driver tracking received an invalid server acknowledgement.",
                        responseCode = responseCode,
                        failureReason = DriverLocationFailureReason.INVALID_SERVER_ACK.wireValue,
                        endpointHost = endpoint.safeHost(),
                    )
                } else {
                    DriverLocationPostResult.Success(
                        ack = ack,
                        responseCode = responseCode,
                    )
                }
            }
        } catch (error: Throwable) {
            val failure = classifyTransportFailure(error, endpoint)
            DriverLocationPostResult.Delayed(
                message = "Native driver tracking could not reach the server.",
                failureReason = failure.reason.wireValue,
                exceptionClass = failure.exceptionClass,
                endpointHost = failure.endpointHost,
            )
        } finally {
            connection.disconnect()
        }
    }

    private fun readBody(stream: InputStream?): String {
        if (stream == null) return ""
        return stream.use { input ->
            BufferedReader(InputStreamReader(input, StandardCharsets.UTF_8)).use { reader ->
                buildString {
                    while (true) {
                        val line = reader.readLine() ?: break
                        append(line)
                    }
                }
            }
        }
    }
}

private enum class DriverLocationFailureReason(
    val wireValue: String,
) {
    API_BASE_URL_UNAVAILABLE("api_base_url_unavailable"),
    AUTH_TOKEN_UNAVAILABLE("auth_token_unavailable"),
    CONNECTION_OPEN_FAILED("connection_open_failed"),
    AUTH_REJECTED("auth_rejected"),
    SERVER_REJECTED("server_rejected"),
    INVALID_SERVER_ACK("invalid_server_ack"),
    DNS_FAILURE("dns_failure"),
    TLS_HANDSHAKE_FAILED("tls_handshake_failed"),
    TLS_FAILURE("tls_failure"),
    SOCKET_TIMEOUT("socket_timeout"),
    CONNECTION_REFUSED("connection_refused"),
    HOST_UNREACHABLE("host_unreachable"),
    SOCKET_FAILURE("socket_failure"),
    IO_FAILURE("io_failure"),
    UNEXPECTED_FAILURE("unexpected_failure"),
}

private data class DriverLocationFailure(
    val reason: DriverLocationFailureReason,
    val exceptionClass: String? = null,
    val endpointHost: String? = null,
)

private fun classifyTransportFailure(
    error: Throwable,
    endpoint: URL?,
): DriverLocationFailure {
    val matchedError =
        error.findCause<UnknownHostException>()
            ?: error.findCause<SSLHandshakeException>()
            ?: error.findCause<SSLException>()
            ?: error.findCause<SocketTimeoutException>()
            ?: error.findCause<ConnectException>()
            ?: error.findCause<NoRouteToHostException>()
            ?: error.findCause<SocketException>()
            ?: error.findCause<IOException>()
            ?: error
    val reason =
        when (matchedError) {
            is UnknownHostException -> DriverLocationFailureReason.DNS_FAILURE
            is SSLHandshakeException -> DriverLocationFailureReason.TLS_HANDSHAKE_FAILED
            is SSLException -> DriverLocationFailureReason.TLS_FAILURE
            is SocketTimeoutException -> DriverLocationFailureReason.SOCKET_TIMEOUT
            is ConnectException -> DriverLocationFailureReason.CONNECTION_REFUSED
            is NoRouteToHostException -> DriverLocationFailureReason.HOST_UNREACHABLE
            is SocketException -> DriverLocationFailureReason.SOCKET_FAILURE
            is IOException -> DriverLocationFailureReason.IO_FAILURE
            else -> DriverLocationFailureReason.UNEXPECTED_FAILURE
        }
    return DriverLocationFailure(
        reason = reason,
        exceptionClass = matchedError.javaClass.simpleName,
        endpointHost = endpoint.safeHost(),
    )
}

private inline fun <reified T : Throwable> Throwable.findCause(): T? {
    var current: Throwable? = this
    while (current != null) {
        if (current is T) return current
        current = current.cause
    }
    return null
}

private fun URL?.safeHost(): String? {
    return this?.host?.trim()?.ifEmpty { null }
}

private data class DriverLocationPosterConfig(
    val apiBaseUrl: String? = null,
) {
    val driverLocationEndpoint: URL?
        get() {
            val raw = apiBaseUrl?.trim().orEmpty()
            if (raw.isEmpty()) return null
            val baseUri = runCatching { URI(raw) }.getOrNull() ?: return null
            val path =
                if (baseUri.path.endsWith("/")) {
                    "${baseUri.path}driver-location"
                } else {
                    "${baseUri.path}/driver-location"
                }
            return runCatching {
                baseUri.resolve(path).toURL()
            }.getOrNull()
        }

    fun toMap(): Map<String, Any?> {
        return mapOf("apiBaseUrl" to apiBaseUrl)
    }

    companion object {
        fun fromAuthContext(authContext: Map<String, Any?>?): DriverLocationPosterConfig {
            val apiBaseUrl =
                authContext?.get("apiBaseUrl")?.toString()?.trim()?.ifEmpty { null }
            return DriverLocationPosterConfig(apiBaseUrl = apiBaseUrl)
        }
    }
}
