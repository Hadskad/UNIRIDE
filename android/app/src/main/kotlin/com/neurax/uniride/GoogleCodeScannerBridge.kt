package com.neurax.uniride

import android.app.Activity
import android.os.Handler
import android.os.Looper
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.android.gms.common.moduleinstall.InstallStatusListener
import com.google.android.gms.common.moduleinstall.ModuleInstall
import com.google.android.gms.common.moduleinstall.ModuleInstallClient
import com.google.android.gms.common.moduleinstall.ModuleInstallRequest
import com.google.android.gms.common.moduleinstall.ModuleInstallStatusUpdate
import com.google.mlkit.common.MlKitException
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScanner
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel

internal class GoogleCodeScannerBridge(
    private val activity: Activity,
    messenger: BinaryMessenger,
) : MethodChannel.MethodCallHandler {
    companion object {
        private const val CHANNEL_NAME = "com.neurax.uniride/google_code_scanner"
        private const val ON_DEMAND_MODULE_INSTALL_TIMEOUT_MS = 30_000L
    }

    private val channel = MethodChannel(messenger, CHANNEL_NAME)
    private val googleApiAvailability = GoogleApiAvailability.getInstance()
    private val mainHandler = Handler(Looper.getMainLooper())
    private val moduleInstallClient: ModuleInstallClient by lazy {
        ModuleInstall.getClient(activity)
    }
    private val scanner: GmsBarcodeScanner by lazy {
        val options =
            GmsBarcodeScannerOptions.Builder()
                .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
                .enableAutoZoom()
                .build()
        GmsBarcodeScanning.getClient(activity, options)
    }

    private var scanInProgress = false
    private var modulePreparationInProgress = false
    private var resolutionInProgress = false
    private var moduleInstallListener: InstallStatusListener? = null
    private var moduleInstallTimeout: Runnable? = null
    private var disposed = false

    init {
        channel.setMethodCallHandler(this)
    }

    override fun onMethodCall(
        call: MethodCall,
        result: MethodChannel.Result,
    ) {
        when (call.method) {
            "prepareScanner" -> prepareScanner(result)
            "scanQrCode" -> scanQrCode(result)
            "makePlayServicesAvailable" -> makePlayServicesAvailable(result)
            else -> result.notImplemented()
        }
    }

    fun dispose() {
        disposed = true
        modulePreparationInProgress = false
        clearModuleInstallTracking()
        channel.setMethodCallHandler(null)
    }

    fun requestDeferredModuleInstall() {
        if (disposed) return
        if (googleApiAvailability.isGooglePlayServicesAvailable(activity) != ConnectionResult.SUCCESS) {
            return
        }

        val scannerClient =
            try {
                scanner
            } catch (_: Throwable) {
                return
            }
        val availabilityTask =
            try {
                moduleInstallClient.areModulesAvailable(scannerClient)
            } catch (_: Throwable) {
                return
            }
        availabilityTask.addOnSuccessListener { response ->
            if (disposed || response.areModulesAvailable() || modulePreparationInProgress) {
                return@addOnSuccessListener
            }

            try {
                // Deferred delivery is best effort and must never delay app startup.
                moduleInstallClient.deferredInstall(scannerClient)
            } catch (_: Throwable) {
                // The foreground preparation path will retry and report actionable errors.
            }
        }
    }

    private fun prepareScanner(result: MethodChannel.Result) {
        if (modulePreparationInProgress || scanInProgress) {
            result.error(
                "scanner_busy",
                "The Google scanner is already being prepared or used.",
                mapOf("resolvable" to false),
            )
            return
        }

        val playServicesStatus = googleApiAvailability.isGooglePlayServicesAvailable(activity)
        if (playServicesStatus != ConnectionResult.SUCCESS) {
            result.error(
                playServicesErrorCode(playServicesStatus),
                "Google Play services is unavailable.",
                mapOf(
                    "playServicesStatus" to playServicesStatus,
                    "resolvable" to googleApiAvailability.isUserResolvableError(playServicesStatus),
                ),
            )
            return
        }

        modulePreparationInProgress = true
        val scannerClient =
            try {
                scanner
            } catch (error: Throwable) {
                completeModulePreparationWithError(result, error)
                return
            }
        val availabilityTask =
            try {
                moduleInstallClient.areModulesAvailable(scannerClient)
            } catch (error: Throwable) {
                completeModulePreparationWithError(result, error)
                return
            }
        availabilityTask
            .addOnSuccessListener { response ->
                if (response.areModulesAvailable()) {
                    completeModulePreparation(result) { result.success(true) }
                } else {
                    installScannerModule(scannerClient, result)
                }
            }
            .addOnCanceledListener {
                completeModulePreparation(result) { result.success(false) }
            }
            .addOnFailureListener { error ->
                completeModulePreparationWithError(result, error)
            }
    }

    private fun installScannerModule(
        scannerClient: GmsBarcodeScanner,
        result: MethodChannel.Result,
    ) {
        if (!modulePreparationInProgress) return

        val listener =
            InstallStatusListener { update ->
                when (update.installState) {
                    ModuleInstallStatusUpdate.InstallState.STATE_COMPLETED ->
                        completeModulePreparation(result) { result.success(true) }

                    ModuleInstallStatusUpdate.InstallState.STATE_CANCELED ->
                        completeModulePreparation(result) { result.success(false) }

                    ModuleInstallStatusUpdate.InstallState.STATE_FAILED ->
                        completeModulePreparation(result) {
                            result.error(
                                "scanner_module_unavailable",
                                "The Google scanner module could not be installed.",
                                mapOf(
                                    "moduleInstallErrorCode" to update.errorCode,
                                    "resolvable" to false,
                                ),
                            )
                        }
                }
            }
        moduleInstallListener = listener

        val request =
            ModuleInstallRequest.newBuilder()
                .addApi(scannerClient)
                .setListener(listener)
                .build()
        val timeout =
            Runnable {
                completeModulePreparation(result) {
                    result.error(
                        "scanner_module_unavailable",
                        "Timed out while preparing the Google scanner module.",
                        mapOf(
                            "moduleInstallTimedOut" to true,
                            "resolvable" to false,
                        ),
                    )
                }
            }
        moduleInstallTimeout = timeout
        mainHandler.postDelayed(timeout, ON_DEMAND_MODULE_INSTALL_TIMEOUT_MS)

        val installTask =
            try {
                moduleInstallClient.installModules(request)
            } catch (error: Throwable) {
                completeModulePreparationWithError(result, error)
                return
            }
        installTask
            .addOnSuccessListener { response ->
                if (response.areModulesAlreadyInstalled()) {
                    completeModulePreparation(result) { result.success(true) }
                }
            }
            .addOnCanceledListener {
                completeModulePreparation(result) { result.success(false) }
            }
            .addOnFailureListener { error ->
                completeModulePreparationWithError(result, error)
            }
    }

    private fun scanQrCode(result: MethodChannel.Result) {
        if (scanInProgress) {
            result.error(
                "scanner_busy",
                "A scanner task is already in progress.",
                mapOf("resolvable" to false),
            )
            return
        }

        val playServicesStatus = googleApiAvailability.isGooglePlayServicesAvailable(activity)
        if (playServicesStatus != ConnectionResult.SUCCESS) {
            result.error(
                playServicesErrorCode(playServicesStatus),
                "Google Play services is unavailable.",
                mapOf(
                    "playServicesStatus" to playServicesStatus,
                    "resolvable" to googleApiAvailability.isUserResolvableError(playServicesStatus),
                ),
            )
            return
        }

        scanInProgress = true
        val scanTask =
            try {
                scanner.startScan()
            } catch (error: Throwable) {
                completeScan(result) { completeWithScannerError(result, error) }
                return
            }
        scanTask
            .addOnSuccessListener { barcode ->
                completeScan(result) {
                    val value = barcode.rawValue?.trim()
                    if (value.isNullOrEmpty()) {
                        result.error(
                            "scanner_empty_result",
                            "The scanner returned an empty QR value.",
                            mapOf("resolvable" to false),
                        )
                    } else {
                        result.success(value)
                    }
                }
            }
            .addOnCanceledListener {
                completeScan(result) { result.success(null) }
            }
            .addOnFailureListener { error ->
                completeScan(result) { completeWithScannerError(result, error) }
            }
    }

    private fun makePlayServicesAvailable(result: MethodChannel.Result) {
        if (resolutionInProgress) {
            result.error(
                "scanner_busy",
                "A Google Play services resolution is already in progress.",
                mapOf("resolvable" to false),
            )
            return
        }

        val status = googleApiAvailability.isGooglePlayServicesAvailable(activity)
        if (status == ConnectionResult.SUCCESS) {
            result.success(true)
            return
        }
        if (!googleApiAvailability.isUserResolvableError(status)) {
            result.error(
                playServicesErrorCode(status),
                "Google Play services cannot be resolved on this device.",
                mapOf(
                    "playServicesStatus" to status,
                    "resolvable" to false,
                ),
            )
            return
        }

        resolutionInProgress = true
        val resolutionTask =
            try {
                googleApiAvailability.makeGooglePlayServicesAvailable(activity)
            } catch (error: Throwable) {
                completeResolution(result) {
                    result.error(
                        "play_services_unavailable",
                        "Google Play services could not be made available.",
                        mapOf(
                            "resolvable" to false,
                            "exceptionType" to error.javaClass.simpleName,
                        ),
                    )
                }
                return
            }
        resolutionTask
            .addOnSuccessListener {
                completeResolution(result) {
                    val resolvedStatus =
                        googleApiAvailability.isGooglePlayServicesAvailable(activity)
                    result.success(resolvedStatus == ConnectionResult.SUCCESS)
                }
            }
            .addOnCanceledListener {
                completeResolution(result) { result.success(false) }
            }
            .addOnFailureListener { error ->
                completeResolution(result) {
                    result.error(
                        "play_services_unavailable",
                        "Google Play services could not be made available.",
                        mapOf(
                            "resolvable" to false,
                            "exceptionType" to error.javaClass.simpleName,
                        ),
                    )
                }
            }
    }

    private fun completeWithScannerError(
        result: MethodChannel.Result,
        error: Throwable,
    ) {
        if (error is MlKitException && error.errorCode == MlKitException.CODE_SCANNER_CANCELLED) {
            result.success(null)
            return
        }

        val mlKitErrorCode = (error as? MlKitException)?.errorCode
        val code = scannerErrorCode(mlKitErrorCode)
        val resolvable =
            mlKitErrorCode == MlKitException.CODE_SCANNER_GOOGLE_PLAY_SERVICES_VERSION_TOO_OLD
        result.error(
            code,
            "Google Code Scanner failed.",
            mapOf(
                "mlKitErrorCode" to mlKitErrorCode,
                "resolvable" to resolvable,
                "exceptionType" to error.javaClass.simpleName,
            ),
        )
    }

    private fun completeModulePreparationWithError(
        result: MethodChannel.Result,
        error: Throwable,
    ) {
        completeModulePreparation(result) {
            result.error(
                "scanner_module_unavailable",
                "The Google scanner module could not be prepared.",
                mapOf(
                    "resolvable" to false,
                    "exceptionType" to error.javaClass.simpleName,
                ),
            )
        }
    }

    private fun completeModulePreparation(
        result: MethodChannel.Result,
        completion: () -> Unit,
    ) {
        if (!modulePreparationInProgress) return
        modulePreparationInProgress = false
        clearModuleInstallTracking()
        if (!disposed) completion()
    }

    private fun clearModuleInstallTracking() {
        moduleInstallTimeout?.let(mainHandler::removeCallbacks)
        moduleInstallTimeout = null
        moduleInstallListener?.let { listener ->
            try {
                moduleInstallClient.unregisterListener(listener)
            } catch (_: Throwable) {
                // The bridge is already completing; listener cleanup is best effort.
            }
        }
        moduleInstallListener = null
    }

    private fun completeScan(
        result: MethodChannel.Result,
        completion: () -> Unit,
    ) {
        if (!scanInProgress) return
        scanInProgress = false
        if (!disposed) completion()
    }

    private fun completeResolution(
        result: MethodChannel.Result,
        completion: () -> Unit,
    ) {
        if (!resolutionInProgress) return
        resolutionInProgress = false
        if (!disposed) completion()
    }

    private fun playServicesErrorCode(status: Int): String {
        return if (status == ConnectionResult.SERVICE_VERSION_UPDATE_REQUIRED) {
            "play_services_update_required"
        } else {
            "play_services_unavailable"
        }
    }

    private fun scannerErrorCode(errorCode: Int?): String {
        return when (errorCode) {
            MlKitException.CODE_SCANNER_UNAVAILABLE,
            MlKitException.NETWORK_ISSUE,
            MlKitException.NOT_ENOUGH_SPACE,
            MlKitException.UNAVAILABLE,
            -> "scanner_module_unavailable"

            MlKitException.CODE_SCANNER_CAMERA_PERMISSION_NOT_GRANTED,
            MlKitException.PERMISSION_DENIED,
            -> "scanner_permission_denied"

            MlKitException.CODE_SCANNER_TASK_IN_PROGRESS -> "scanner_busy"
            MlKitException.CODE_SCANNER_PIPELINE_INITIALIZATION_ERROR,
            MlKitException.CODE_SCANNER_PIPELINE_INFERENCE_ERROR,
            -> "scanner_pipeline_failure"

            MlKitException.CODE_SCANNER_GOOGLE_PLAY_SERVICES_VERSION_TOO_OLD ->
                "play_services_update_required"

            MlKitException.UNSUPPORTED,
            MlKitException.UNIMPLEMENTED,
            -> "scanner_unsupported"

            else -> "scanner_unknown"
        }
    }
}
