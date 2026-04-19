package com.neurax.uniride.drivertracking

import com.google.firebase.auth.FirebaseAuth
import java.io.BufferedReader
import java.io.InputStream
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.concurrent.atomic.AtomicReference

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
            )
        }

        val idToken =
            try {
                FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
            } catch (_: Throwable) {
                null
            }
        if (idToken.isNullOrBlank()) {
            return DriverLocationPostResult.AuthFailure(
                message = "Native driver tracking could not get a Firebase auth token.",
            )
        }

        val connection =
            runCatching { endpoint.openConnection() as HttpURLConnection }.getOrElse {
                return DriverLocationPostResult.Delayed(
                    message = "Native driver tracking could not open its backend connection.",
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
                    )
                } else {
                    DriverLocationPostResult.Delayed(
                        message = "Native driver tracking location was rejected by the server.",
                        responseCode = responseCode,
                    )
                }
            } else {
                val ack = DriverTrackingAck.tryParse(responseBody, location)
                if (ack == null) {
                    DriverLocationPostResult.Delayed(
                        message = "Native driver tracking received an invalid server acknowledgement.",
                        responseCode = responseCode,
                    )
                } else {
                    DriverLocationPostResult.Success(
                        ack = ack,
                        responseCode = responseCode,
                    )
                }
            }
        } catch (_: Throwable) {
            DriverLocationPostResult.Delayed(
                message = "Native driver tracking could not reach the server.",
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
