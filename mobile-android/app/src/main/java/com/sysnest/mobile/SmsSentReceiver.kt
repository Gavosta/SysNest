package com.sysnest.mobile

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class SmsSentReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        PhoneRelaySocket.onSmsSent(context, intent, resultCode)
    }
}
