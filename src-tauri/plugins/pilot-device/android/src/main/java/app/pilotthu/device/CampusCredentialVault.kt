package app.pilotthu.device

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal class CampusCredentialVault(context: Context) {
    private val store = context.getSharedPreferences("pilot_campus_vault", Context.MODE_PRIVATE)
    private val alias = "pilot-campus-v1"
    private val keys get() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun key(create: Boolean): SecretKey? {
        (keys.getKey(alias, null) as? SecretKey)?.let { return it }
        if (!create) return null
        val params = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(params)
            generateKey()
        }
    }

    fun read(): String? {
        val saved = store.getString("credentials", null) ?: return null
        val parts = saved.split('.', limit = 2)
        if (parts.size != 2) return null
        val secret = key(false) ?: return null
        return Cipher.getInstance("AES/GCM/NoPadding").run {
            init(Cipher.DECRYPT_MODE, secret, GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)))
            doFinal(Base64.decode(parts[1], Base64.NO_WRAP)).toString(Charsets.UTF_8)
        }
    }

    fun write(value: String) {
        require(value.length in 1..18000)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key(true))
        val nonce = Base64.encodeToString(cipher.iv, Base64.NO_WRAP)
        val data = Base64.encodeToString(cipher.doFinal(value.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP)
        check(store.edit().putString("credentials", "$nonce.$data").commit())
    }

    fun clear() {
        check(store.edit().remove("credentials").commit())
    }
}
