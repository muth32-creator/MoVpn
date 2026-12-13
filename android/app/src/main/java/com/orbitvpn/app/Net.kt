package com.orbitvpn.app

import org.json.JSONObject
import java.io.IOException
import java.net.ConnectException
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URI
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** Small network measurements for the interface. Everything here blocks: call from a background thread. */
object Net {
    private const val UA = "OrbitVPN/1.0"
    private const val SPEED_HOST = "speed.cloudflare.com"

    /** Round trip to a server in ms: TCP to port 22 first (works on almost every VPS), then ICMP ping. */
    fun ping(host: String): Long? = tcpMs(host, 22, 2000) ?: icmpMs(host)

    private fun tcpMs(host: String, port: Int, timeoutMs: Int): Long? = try {
        val address = InetSocketAddress(host, port)
        val start = System.nanoTime()
        Socket().use { it.connect(address, timeoutMs) }
        (System.nanoTime() - start) / 1_000_000
    } catch (e: Exception) {
        null
    }

    private fun icmpMs(host: String): Long? = try {
        val process = ProcessBuilder("/system/bin/ping", "-c", "1", "-W", "2", host).redirectErrorStream(true).start()
        val output = process.inputStream.bufferedReader().use { it.readText() }
        process.waitFor()
        Regex("time[=<]([0-9.]+)").find(output)?.groupValues?.get(1)?.toDouble()?.toLong()
    } catch (e: Exception) {
        null
    }

    /** Is a PC reachable? Connected or "connection refused" both mean it answered. */
    fun tcpCheck(host: String, ports: List<Int>): Boolean {
        if (ports.isEmpty()) return false
        val pool = Executors.newFixedThreadPool(ports.size.coerceAtMost(8))
        try {
            val futures = ports.map { port -> pool.submit(Callable { probe(host, port) }) }
            return futures.any { future ->
                try {
                    future.get(3, TimeUnit.SECONDS)
                } catch (e: Exception) {
                    false
                }
            }
        } finally {
            pool.shutdownNow()
        }
    }

    private fun probe(host: String, port: Int): Boolean = try {
        Socket().use { it.connect(InetSocketAddress(host, port), 1500) }
        true
    } catch (e: ConnectException) {
        val message = e.message ?: ""
        message.contains("ECONNREFUSED") || message.contains("refused", ignoreCase = true)
    } catch (e: Exception) {
        false
    }

    private fun open(url: String, timeoutMs: Int): HttpURLConnection {
        val c = URI(url).toURL().openConnection() as HttpURLConnection
        c.connectTimeout = timeoutMs
        c.readTimeout = timeoutMs
        c.setRequestProperty("User-Agent", UA)
        return c
    }

    fun ipinfo(): JSONObject {
        val c = open("https://ipinfo.io/json", 6000)
        try {
            val body = c.inputStream.bufferedReader().use { it.readText() }
            val j = JSONObject(body)
            return JSONObject()
                .put("ip", j.optString("ip"))
                .put("country", j.optString("country"))
                .put("city", j.optString("city"))
                .put("loc", j.optString("loc"))
        } finally {
            c.disconnect()
        }
    }

    /** Cloudflare speed test: 3 parallel downloads for 8 s, then uploads of growing size. Mbit/s. */
    fun speedtest(): JSONObject {
        val pings = (1..3).mapNotNull { tcpMs(SPEED_HOST, 443, 3000) }
        if (pings.isEmpty()) throw IOException("Could not reach the speed test server.")

        val pool = Executors.newFixedThreadPool(3)
        val results = try {
            (1..3).map { pool.submit(Callable { download(8000L) }) }.map { it.get(25, TimeUnit.SECONDS) }
        } finally {
            pool.shutdownNow()
        }
        val bytes = results.sumOf { it.first }
        val seconds = results.maxOf { it.second }.coerceAtLeast(0.1)
        val down = bytes * 8 / seconds / 1e6

        var up = 0.0
        for (size in intArrayOf(1_000_000, 4_000_000, 12_000_000)) {
            val took = upload(size).coerceAtLeast(0.05)
            up = size * 8 / took / 1e6
            if (took > 4) break
        }
        return JSONObject()
            .put("down", Math.round(down * 10) / 10.0)
            .put("up", Math.round(up * 10) / 10.0)
            .put("ping", pings.minOrNull() ?: 0L)
    }

    private fun download(limitMs: Long): Pair<Long, Double> {
        val c = open("https://$SPEED_HOST/__down?bytes=100000000", 10000)
        val start = System.nanoTime()
        var got = 0L
        try {
            c.inputStream.use { input ->
                val buffer = ByteArray(64 * 1024)
                while ((System.nanoTime() - start) / 1_000_000 < limitMs) {
                    val n = input.read(buffer)
                    if (n < 0) break
                    got += n
                }
            }
        } finally {
            c.disconnect()
        }
        return Pair(got, (System.nanoTime() - start) / 1e9)
    }

    private fun upload(size: Int): Double {
        val c = open("https://$SPEED_HOST/__up", 30000)
        c.requestMethod = "POST"
        c.doOutput = true
        c.setFixedLengthStreamingMode(size)
        c.setRequestProperty("Content-Type", "application/octet-stream")
        val start = System.nanoTime()
        try {
            c.outputStream.use { out ->
                val buffer = ByteArray(64 * 1024)
                var left = size
                while (left > 0) {
                    val n = minOf(left, buffer.size)
                    out.write(buffer, 0, n)
                    left -= n
                }
            }
            c.inputStream.use { it.readBytes() }
        } finally {
            c.disconnect()
        }
        return (System.nanoTime() - start) / 1e9
    }
}
