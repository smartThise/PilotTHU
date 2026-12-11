package app.pilotthu.device

import com.sun.mail.imap.IMAPMessage
import org.json.JSONArray
import org.json.JSONObject
import java.util.Properties
import javax.mail.Address
import javax.mail.Folder
import javax.mail.Message
import javax.mail.Multipart
import javax.mail.Part
import javax.mail.SendFailedException
import javax.mail.Session
import javax.mail.UIDFolder
import javax.mail.internet.InternetAddress
import javax.mail.internet.MimeMessage
import javax.mail.search.FromStringTerm
import javax.mail.search.OrTerm
import javax.mail.search.SubjectTerm

internal object CampusMail {
    private const val MAX_MESSAGE = 10 * 1024 * 1024

    private fun list(addresses: Array<out Address>?): String =
        addresses?.joinToString(", ") { (it as? InternetAddress)?.toUnicodeString() ?: it.toString() } ?: ""

    private fun header(folder: UIDFolder, message: Message): JSONObject = JSONObject()
        .put("uid", folder.getUID(message)).put("subject", message.subject.orEmpty())
        .put("from", list(message.from)).put("dateMs", message.sentDate?.time ?: 0)
        .put("seen", message.isSet(javax.mail.Flags.Flag.SEEN))

    private fun message(folder: UIDFolder, mail: Message): JSONObject {
        if (mail.size > MAX_MESSAGE) throw MailFailure("MAIL_MESSAGE_TOO_LARGE")
        (mail as? IMAPMessage)?.setPeek(true)
        val text = StringBuilder()
        val html = StringBuilder()
        val attachments = JSONArray()
        fun collect(part: Part, depth: Int) {
            if (depth > 24 || part.size > MAX_MESSAGE) throw MailFailure("MAIL_MESSAGE_TOO_LARGE")
            if (part.fileName != null || part.disposition.equals(Part.ATTACHMENT, true)) {
                attachments.put(JSONObject().put("filename", part.fileName.orEmpty())
                    .put("contentType", part.contentType.substringBefore(';')).put("size", part.size.coerceAtLeast(0)))
                return
            }
            when {
                part.isMimeType("multipart/*") -> {
                    val parts = part.content as Multipart
                    for (i in 0 until parts.count) collect(parts.getBodyPart(i), depth + 1)
                }
                part.isMimeType("text/plain") -> text.append(part.content as? String ?: "")
                part.isMimeType("text/html") -> html.append(part.content as? String ?: "")
            }
            if (text.length + html.length > MAX_MESSAGE) throw MailFailure("MAIL_MESSAGE_TOO_LARGE")
        }
        collect(mail, 0)
        return header(folder, mail)
            .put("to", list(mail.getRecipients(Message.RecipientType.TO)))
            .put("text", text.toString()).put("html", if (html.isEmpty()) JSONObject.NULL else html.toString())
            .put("attachments", attachments).put("markedSeen", false)
            .removeSeen()
    }

    private fun JSONObject.removeSeen(): JSONObject = apply { remove("seen") }

    private class MailFailure(val code: String) : Exception()

    private fun send(session: Session, owner: String, secret: String, data: JSONObject): JSONObject {
        fun addresses(key: String): Array<Address> {
            val rows = data.getJSONArray(key)
            require(rows.length() <= 100)
            return Array(rows.length()) { index -> InternetAddress(rows.getString(index), true) }
        }
        val to = addresses("to")
        val cc = addresses("cc")
        require(to.isNotEmpty())
        val mail = MimeMessage(session).apply {
            setFrom(InternetAddress(owner, true))
            setRecipients(Message.RecipientType.TO, to)
            if (cc.isNotEmpty()) setRecipients(Message.RecipientType.CC, cc)
            setSubject(data.getString("subject"), "UTF-8")
            setText(data.getString("text"), "UTF-8")
            saveChanges()
        }
        session.getTransport("smtps").use { transport ->
            transport.connect("smtp.tsinghua.edu.cn", 465, owner, secret)
            try {
                transport.sendMessage(mail, mail.allRecipients)
                return JSONObject().put("sent", true).put("accepted", JSONArray((to + cc).map(Address::toString)))
                    .put("rejected", JSONArray()).put("messageId", mail.messageID)
            } catch (error: SendFailedException) {
                val accepted = error.validSentAddresses.orEmpty()
                if (accepted.isEmpty()) throw MailFailure("MAIL_SEND_OUTCOME_UNKNOWN")
                return JSONObject().put("sent", false)
                    .put("accepted", JSONArray(accepted.map(Address::toString)))
                    .put("rejected", JSONArray(((error.invalidAddresses ?: emptyArray()) +
                        (error.validUnsentAddresses ?: emptyArray())).map(Address::toString)))
                    .put("messageId", mail.messageID)
            } catch (_: Exception) {
                throw MailFailure("MAIL_SEND_OUTCOME_UNKNOWN")
            }
        }
    }

    fun execute(action: String, data: JSONObject): JSONObject {
        return try {
            val owner = data.getString("email")
            val secret = data.getString("authCode")
            require(owner.matches(Regex("""[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:mails\.)?tsinghua\.edu\.cn""", RegexOption.IGNORE_CASE)))
            require(secret.isNotEmpty() && secret.length <= 16384)
            val timeout = data.optLong("timeoutMs", 30000).coerceIn(250, 30000).toString()
            val props = Properties().apply {
                for (protocol in listOf("imaps", "smtps")) {
                    setProperty("mail.$protocol.ssl.checkserveridentity", "true")
                    setProperty("mail.$protocol.connectiontimeout", timeout)
                    setProperty("mail.$protocol.timeout", timeout)
                    setProperty("mail.$protocol.writetimeout", timeout)
                }
                setProperty("mail.imaps.peek", "true")
                setProperty("mail.smtps.auth", "true")
            }
            val session = Session.getInstance(props)
            val value = if (action == "send") send(session, owner, secret, data)
            else session.getStore("imaps").use { store ->
                store.connect("mails.tsinghua.edu.cn", 993, owner, secret)
                when (action) {
                    "verify" -> true
                    "folders" -> JSONArray(store.defaultFolder.list("*").map { folder ->
                        JSONObject().put("path", folder.fullName).put("name", folder.name)
                    })
                    "list", "search", "read" -> {
                        val folder = store.getFolder(data.getString("folder"))
                        folder.open(Folder.READ_ONLY)
                        try {
                            val uid = folder as UIDFolder
                            if (action == "read") message(uid, uid.getMessageByUID(data.getLong("uid")) ?: throw MailFailure("MAIL_NOT_FOUND"))
                            else {
                                val count: Int
                                val mails: List<Message>
                                if (action == "list") {
                                    count = folder.messageCount
                                    val limit = data.getInt("limit").coerceIn(1, 200)
                                    mails = if (count == 0) emptyList() else folder.getMessages((count - limit + 1).coerceAtLeast(1), count).toList()
                                } else {
                                    val query = data.getString("query").trim()
                                    val found = if (query.isEmpty()) emptyArray() else folder.search(OrTerm(SubjectTerm(query), FromStringTerm(query)))
                                    count = found.size
                                    mails = found.takeLast(200)
                                }
                                JSONObject().put("mails", JSONArray(mails.asReversed().map { header(uid, it) }))
                                    .put("total", count).put("complete", mails.size == count)
                            }
                        } finally { folder.close(false) }
                    }
                    else -> throw MailFailure("MAIL_INVALID_OPERATION")
                }
            }
            JSONObject().put("ok", true).put("value", value)
        } catch (error: MailFailure) {
            JSONObject().put("ok", false).put("code", error.code)
        } catch (_: Exception) {
            JSONObject().put("ok", false).put("code", if (action == "send") "MAIL_SEND_FAILED" else "MAIL_REQUEST_FAILED")
        }
    }
}
