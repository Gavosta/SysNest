package com.sysnest.mobile

import android.app.IntentService
import android.content.Intent
import android.net.Uri
import java.util.UUID

class RespondViaMessageService : IntentService("SysNestRespondViaMessage") {
    override fun onHandleIntent(intent: Intent?) {
        val request = intent ?: return
        val recipient = request.data?.schemeSpecificPart
            ?: request.getStringExtra("address")
            ?: return
        val body = request.getStringExtra(Intent.EXTRA_TEXT)
            ?: request.getStringExtra("sms_body")
            ?: return
        PhoneRelaySocket.sendSmsCommand(this, UUID.randomUUID().toString(), Uri.decode(recipient), body)
    }
}
