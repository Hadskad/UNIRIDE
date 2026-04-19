package com.neurax.uniride.drivertracking

import android.os.Bundle

internal fun Bundle.toMap(): Map<String, Any?> {
    @Suppress("DEPRECATION")
    return keySet().associateWith { key ->
        get(key)
    }
}

internal fun Map<String, Any?>.toBundle(): Bundle {
    return Bundle().also { bundle ->
        for ((key, value) in this) {
            when (value) {
                null -> bundle.putString(key, null)
                is String -> bundle.putString(key, value)
                is Boolean -> bundle.putBoolean(key, value)
                is Int -> bundle.putInt(key, value)
                is Long -> bundle.putLong(key, value)
                is Double -> bundle.putDouble(key, value)
                is Float -> bundle.putFloat(key, value)
                else -> bundle.putString(key, value.toString())
            }
        }
    }
}
