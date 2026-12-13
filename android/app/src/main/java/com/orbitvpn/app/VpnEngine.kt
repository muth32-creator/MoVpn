package com.orbitvpn.app

import android.content.Context
import com.wireguard.android.backend.BackendException
import com.wireguard.android.backend.GoBackend
import com.wireguard.android.backend.Tunnel
import com.wireguard.config.BadConfigException
import com.wireguard.config.Config
import org.json.JSONObject
import java.io.ByteArrayInputStream

/**
 * Runs the VPN with the official WireGuard engine (GoBackend).
 * One tunnel at a time; connecting to another server switches over.
 */
class VpnEngine private constructor(context: Context) {

    private val app = context.applicationContext
    private val backend = GoBackend(app)
    private val tunnel = OrbitTunnel()
    private val prefs = app.getSharedPreferences("orbit_engine", Context.MODE_PRIVATE)

    @Volatile private var serverId: String? = prefs.getString("server_id", null)
    @Volatile private var since: Long = prefs.getLong("since", 0L)

    private class OrbitTunnel : Tunnel {
        @Volatile var state: Tunnel.State = Tunnel.State.DOWN
        override fun getName(): String = "orbit"
        override fun onStateChange(newState: Tunnel.State) {
            state = newState
        }
    }

    /** Start (or switch) the tunnel. Blocking: call it from a background thread. */
    @Synchronized
    fun connect(configText: String, serverId: String?) {
        val config = Config.parse(ByteArrayInputStream(configText.toByteArray(Charsets.UTF_8)))
        backend.setState(tunnel, Tunnel.State.UP, config)
        this.serverId = serverId
        this.since = System.currentTimeMillis()
        // Remembered so "Always-on VPN" can reconnect by itself after a reboot.
        prefs.edit()
            .putString("last_config", configText)
            .putString("server_id", serverId)
            .putLong("since", since)
            .apply()
    }

    @Synchronized
    fun disconnect() {
        if (isUp()) backend.setState(tunnel, Tunnel.State.DOWN, null)
        serverId = null
    }

    /** Used by Android's Always-on VPN: reconnect to the last server. */
    @Synchronized
    fun reconnectLast() {
        val last = prefs.getString("last_config", null) ?: return
        connect(last, prefs.getString("server_id", null))
    }

    fun isUp(): Boolean = try {
        backend.getState(tunnel) == Tunnel.State.UP
    } catch (e: Exception) {
        false
    }

    fun status(): JSONObject {
        val json = JSONObject()
        if (!isUp()) {
            return json.put("state", "down").put("rx", 0).put("tx", 0)
        }
        var rx = 0L
        var tx = 0L
        try {
            val stats = backend.getStatistics(tunnel)
            rx = stats.totalRx()
            tx = stats.totalTx()
        } catch (e: Exception) {
            // Counters are not ready yet in the first moment after connecting.
        }
        return json.put("state", "up")
            .put("rx", rx)
            .put("tx", tx)
            .put("serverId", serverId ?: JSONObject.NULL)
            .put("since", since)
    }

    companion object {
        @Volatile private var instance: VpnEngine? = null

        fun get(context: Context): VpnEngine =
            instance ?: synchronized(this) {
                instance ?: VpnEngine(context).also { instance = it }
            }

        /** Turn engine errors into sentences a person can act on. */
        fun explain(e: Throwable): String = when (e) {
            is BadConfigException -> "This config has a mistake (" + (e.message ?: "unreadable") + "). Add it again from your server."
            // Compared by name so this keeps compiling if the library adds or renames reasons.
            is BackendException -> when (e.reason.name) {
                "VPN_NOT_AUTHORIZED" -> "VPN permission was not given. Tap Connect and choose OK."
                "UNABLE_TO_START_VPN" -> "Android could not start the VPN. If another VPN app is on, turn it off and try again."
                "TUN_CREATION_ERROR" -> "Android refused to create the VPN connection. Restart the phone and try again."
                "DNS_RESOLUTION_FAILURE" -> "Could not find the server's address. Check your internet connection."
                "GO_ACTIVATION_ERROR_CODE" -> "The WireGuard engine could not start this config. Add it again from your server."
                else -> "The VPN could not start (" + e.reason.name + ")."
            }
            else -> e.message ?: e.javaClass.simpleName
        }
    }
}
