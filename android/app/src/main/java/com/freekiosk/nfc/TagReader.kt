package com.freekiosk.nfc

import android.app.Activity
import android.nfc.NfcAdapter
import android.nfc.NdefRecord
import android.nfc.Tag
import android.nfc.tech.Ndef
import android.nfc.tech.NdefFormatable
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject

/** Android has one reader mode per activity, even with several dashboard tiles mounted. */
internal class TagReader {
    private var owner: WebNfcBridge? = null
    private var adapter: NfcAdapter? = null

    fun start(activity: Activity, client: WebNfcBridge, callback: (JSONObject) -> Unit): String? {
        if (owner === client) return null
        val nfc = NfcAdapter.getDefaultAdapter(activity) ?: return "NotSupportedError"
        if (!nfc.isEnabled) return "NotReadableError"
        val flags = NfcAdapter.FLAG_READER_NFC_A or NfcAdapter.FLAG_READER_NFC_B or
            NfcAdapter.FLAG_READER_NFC_F or NfcAdapter.FLAG_READER_NFC_V
        // Keep the platform NDEF check. The discovery callback already has the cached message,
        // so no blocking I/O or second connection to a tag leaving the field is necessary.
        nfc.enableReaderMode(activity, { tag ->
            val event = runCatching { reading(tag) }.getOrElse {
                JSONObject().put("type", "readingerror")
            }
            activity.runOnUiThread { callback(event) }
        }, flags, null)
        owner = client
        adapter = nfc
        return null
    }

    fun stop(activity: Activity, client: WebNfcBridge) {
        if (owner !== client) return
        owner = null
        runCatching { adapter?.disableReaderMode(activity) }
        adapter = null
    }

    private fun reading(tag: Tag): JSONObject {
        val ndef = Ndef.get(tag)
        require(ndef != null || NdefFormatable.get(tag) != null)
        val records = JSONArray()
        ndef?.cachedNdefMessage?.records?.forEach { records.put(record(it)) }
        return JSONObject().put("type", "reading")
            .put("serialNumber", (tag.id ?: byteArrayOf()).joinToString(":") { "%02x".format(it) })
            .put("records", records)
    }

    private fun record(record: NdefRecord): JSONObject {
        val result = JSONObject()
            .put("tnf", record.tnf.toInt())
            .put("type", String(record.type, Charsets.UTF_8))
            .put("id", String(record.id, Charsets.UTF_8))
            .put("payload", Base64.encodeToString(record.payload, Base64.NO_WRAP))
        if (record.tnf == NdefRecord.TNF_WELL_KNOWN && record.type.contentEquals(NdefRecord.RTD_URI)) {
            result.put("url", requireNotNull(record.toUri()).toString())
        }
        return result
    }
}
