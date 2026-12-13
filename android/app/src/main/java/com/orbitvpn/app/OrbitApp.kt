package com.orbitvpn.app

import android.app.Application
import com.wireguard.android.backend.GoBackend

class OrbitApp : Application() {
    override fun onCreate() {
        super.onCreate()
        // When Android's "Always-on VPN" starts the VPN by itself (for example after a reboot),
        // reconnect to the last server you used.
        GoBackend.setAlwaysOnCallback {
            Thread {
                try {
                    VpnEngine.get(this).reconnectLast()
                } catch (e: Exception) {
                    // Nothing to do here: the app shows "Not connected" next time it opens.
                }
            }.start()
        }
    }
}
