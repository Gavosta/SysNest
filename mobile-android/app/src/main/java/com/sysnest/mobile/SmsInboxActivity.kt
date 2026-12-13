package com.sysnest.mobile

import android.app.Activity
import android.content.ContentValues
import android.os.Bundle
import android.provider.Telephony
import android.view.Gravity
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import java.text.DateFormat
import java.util.Date
import java.util.UUID

class SmsInboxActivity : Activity() {
    private lateinit var numberInput: EditText
    private lateinit var bodyInput: EditText
    private lateinit var messageList: LinearLayout
    private lateinit var statusText: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(16, 16, 16, 16)
        }
        root.addView(TextView(this).apply {
            text = "Messages SMS"
            textSize = 20f
            setPadding(0, 0, 0, 12)
        })
        statusText = TextView(this).apply { text = "Les SMS restent sur le téléphone." }
        root.addView(statusText)

        numberInput = EditText(this).apply {
            hint = "Numéro de téléphone"
            inputType = android.text.InputType.TYPE_CLASS_PHONE
        }
        root.addView(numberInput)
        bodyInput = EditText(this).apply {
            hint = "Votre message"
            minLines = 2
            maxLines = 5
        }
        root.addView(bodyInput)
        numberInput.setText(intent.getStringExtra("recipient").orEmpty())
        bodyInput.setText(intent.getStringExtra(android.content.Intent.EXTRA_TEXT).orEmpty())
        root.addView(Button(this).apply {
            text = "Envoyer le SMS"
            setOnClickListener { sendMessage() }
        })

        val scrollView = ScrollView(this)
        messageList = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        scrollView.addView(messageList)
        root.addView(
            scrollView,
            LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f,
            ),
        )
        setContentView(root)
    }

    override fun onResume() {
        super.onResume()
        loadMessages()
    }

    private fun loadMessages() {
        messageList.removeAllViews()
        if (Telephony.Sms.getDefaultSmsPackage(this) != packageName) {
            statusText.text = "Définissez SysNest comme application SMS par défaut pour lire les messages."
            return
        }
        try {
            val cursor = contentResolver.query(
                Telephony.Sms.CONTENT_URI,
                arrayOf(Telephony.Sms.ADDRESS, Telephony.Sms.BODY, Telephony.Sms.DATE, Telephony.Sms.TYPE),
                null,
                null,
                "${Telephony.Sms.DATE} DESC",
            ) ?: return
            cursor.use {
                var count = 0
                while (it.moveToNext() && count < 300) {
                    val address = it.getString(0).orEmpty()
                    val body = it.getString(1).orEmpty()
                    val date = it.getLong(2)
                    val type = it.getInt(3)
                    addMessageCard(address, body, date, type == Telephony.Sms.MESSAGE_TYPE_SENT)
                    count += 1
                }
            }
        } catch (_: SecurityException) {
            statusText.text = "Définissez SysNest comme application SMS par défaut pour lire les messages."
        }
    }

    private fun addMessageCard(address: String, body: String, date: Long, outgoing: Boolean) {
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(12, 10, 12, 10)
            setBackgroundColor(0xFFF1F5F9.toInt())
        }
        card.addView(TextView(this).apply {
            text = "${if (outgoing) "Envoyé à" else "Reçu de"} $address · ${DateFormat.getDateTimeInstance().format(Date(date))}"
            textSize = 12f
        })
        card.addView(TextView(this).apply {
            text = body
            textSize = 15f
            setPadding(0, 6, 0, 0)
        })
        card.addView(Button(this).apply {
            text = "Répondre"
            gravity = Gravity.END
            setOnClickListener { numberInput.setText(address) }
        })
        val params = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply {
            bottomMargin = 10
        }
        messageList.addView(card, params)
    }

    private fun sendMessage() {
        val number = numberInput.text.toString().trim()
        val body = bodyInput.text.toString().trim()
        if (number.isEmpty() || body.isEmpty()) {
            Toast.makeText(this, "Saisissez un numéro et un message.", Toast.LENGTH_SHORT).show()
            return
        }
        PhoneRelaySocket.sendSmsCommand(this, UUID.randomUUID().toString(), number, body)
        bodyInput.text.clear()
        statusText.text = "SMS transmis au service Android."
        messageList.postDelayed({ loadMessages() }, 1500)
    }
}
