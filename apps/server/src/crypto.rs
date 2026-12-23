use base64::Engine as _;
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM};
use ring::rand::{SecureRandom, SystemRandom};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::config::Config;
use crate::models::Fragment;

const PREFIX: &str = "enc:v1:";
const BYTE_MAGIC: &[u8] = b"GENC1";

/// 私密碎片的字段级加密（AES-256-GCM）
#[derive(Clone)]
pub struct FieldCipher {
    key: [u8; 32],
}

impl FieldCipher {
    pub fn from_config(cfg: &Config) -> Self {
        let material = if cfg.data_encryption_key.trim().is_empty() {
            format!("grainever-private-fallback:{}", cfg.jwt_secret)
        } else {
            cfg.data_encryption_key.trim().to_string()
        };
        let digest = Sha256::digest(material.as_bytes());
        let mut key = [0u8; 32];
        key.copy_from_slice(&digest);
        Self { key }
    }

    fn seal(&self, plain: &str) -> Option<String> {
        let mut nonce_bytes = [0u8; 12];
        SystemRandom::new().fill(&mut nonce_bytes).ok()?;
        let unbound = UnboundKey::new(&AES_256_GCM, &self.key).ok()?;
        let key = LessSafeKey::new(unbound);
        let nonce = Nonce::assume_unique_for_key(nonce_bytes);
        let mut out = plain.as_bytes().to_vec();
        key.seal_in_place_append_tag(nonce, Aad::empty(), &mut out).ok()?;
        let mut combined = nonce_bytes.to_vec();
        combined.extend(out);
        Some(format!(
            "{PREFIX}{}",
            base64::engine::general_purpose::STANDARD.encode(combined)
        ))
    }

    fn open(&self, stored: &str) -> Option<String> {
        let b64 = stored.strip_prefix(PREFIX)?;
        let raw = base64::engine::general_purpose::STANDARD.decode(b64).ok()?;
        if raw.len() < 12 + 16 {
            return None;
        }
        let (nonce_slice, ct) = raw.split_at(12);
        let nonce_arr: [u8; 12] = nonce_slice.try_into().ok()?;
        let unbound = UnboundKey::new(&AES_256_GCM, &self.key).ok()?;
        let key = LessSafeKey::new(unbound);
        let nonce = Nonce::assume_unique_for_key(nonce_arr);
        let mut buf = ct.to_vec();
        let plain = key.open_in_place(nonce, Aad::empty(), &mut buf).ok()?;
        Some(String::from_utf8_lossy(plain).to_string())
    }

    /// 二进制大对象加密（用于 MinIO 中的音频/图片等附件）
    pub fn encrypt_bytes(&self, plain: &[u8]) -> Option<Vec<u8>> {
        if plain.starts_with(BYTE_MAGIC) {
            return Some(plain.to_vec());
        }
        let mut nonce_bytes = [0u8; 12];
        SystemRandom::new().fill(&mut nonce_bytes).ok()?;
        let unbound = UnboundKey::new(&AES_256_GCM, &self.key).ok()?;
        let key = LessSafeKey::new(unbound);
        let nonce = Nonce::assume_unique_for_key(nonce_bytes);
        let mut out = plain.to_vec();
        key.seal_in_place_append_tag(nonce, Aad::empty(), &mut out).ok()?;
        let mut combined = Vec::with_capacity(BYTE_MAGIC.len() + 12 + out.len());
        combined.extend_from_slice(BYTE_MAGIC);
        combined.extend_from_slice(&nonce_bytes);
        combined.extend_from_slice(&out);
        Some(combined)
    }

    /// 解密二进制对象；不是加密格式时返回 None
    pub fn decrypt_bytes(&self, stored: &[u8]) -> Option<Vec<u8>> {
        if !stored.starts_with(BYTE_MAGIC) {
            return None;
        }
        let raw = &stored[BYTE_MAGIC.len()..];
        if raw.len() < 12 + 16 {
            return None;
        }
        let (nonce_slice, ct) = raw.split_at(12);
        let nonce_arr: [u8; 12] = nonce_slice.try_into().ok()?;
        let unbound = UnboundKey::new(&AES_256_GCM, &self.key).ok()?;
        let key = LessSafeKey::new(unbound);
        let nonce = Nonce::assume_unique_for_key(nonce_arr);
        let mut buf = ct.to_vec();
        let plain = key.open_in_place(nonce, Aad::empty(), &mut buf).ok()?;
        Some(plain.to_vec())
    }

    pub fn encrypt_str(&self, plain: &str) -> String {
        if plain.starts_with(PREFIX) {
            return plain.to_string();
        }
        self.seal(plain).unwrap_or_else(|| plain.to_string())
    }

    pub fn decrypt_str(&self, stored: &str) -> String {
        if !stored.starts_with(PREFIX) {
            return stored.to_string();
        }
        self.open(stored).unwrap_or_else(|| "[私密内容解密失败]".to_string())
    }
}

pub fn is_encrypted_text(s: &str) -> bool {
    s.starts_with(PREFIX)
}

pub fn is_encrypted_bytes(data: &[u8]) -> bool {
    data.starts_with(BYTE_MAGIC)
}

/// 把 Fragment 的敏感字段加密成入库形态（仅 is_private=true）
pub fn encrypt_fragment(cipher: &FieldCipher, f: &mut Fragment) {
    if !f.is_private {
        return;
    }
    f.content = cipher.encrypt_str(&f.content);
    f.raw_text = cipher.encrypt_str(&f.raw_text);
    if let Some(s) = f.summary.take() {
        f.summary = Some(cipher.encrypt_str(&s));
    }
    let already = matches!(&f.meta, Value::String(s) if is_encrypted_text(s));
    if !already {
        let meta_json = serde_json::to_string(&f.meta).unwrap_or_else(|_| "{}".to_string());
        f.meta = Value::String(cipher.encrypt_str(&meta_json));
    }
}

/// 把从数据库读出的 Fragment 解密成接口/前端使用的明文形态
pub fn decrypt_fragment(cipher: &FieldCipher, f: &mut Fragment) {
    f.content = cipher.decrypt_str(&f.content);
    f.raw_text = cipher.decrypt_str(&f.raw_text);
    if let Some(s) = f.summary.as_ref() {
        if is_encrypted_text(s) {
            f.summary = Some(cipher.decrypt_str(s));
        }
    }
    if let Value::String(s) = &f.meta {
        if is_encrypted_text(s) {
            let plain = cipher.decrypt_str(s);
            if let Ok(v) = serde_json::from_str::<Value>(&plain) {
                f.meta = v;
            }
        }
    }
}

/// 返回用于入库的加密字符串/JSON
pub fn encrypt_text(cipher: &FieldCipher, plain: &str) -> String {
    cipher.encrypt_str(plain)
}

pub fn encrypt_json(cipher: &FieldCipher, value: &Value) -> Value {
    let json = serde_json::to_string(value).unwrap_or_else(|_| "{}".to_string());
    Value::String(cipher.encrypt_str(&json))
}


/// 启动时把历史遗留的明文私密碎片加密（新写入已经直接加密）
pub async fn encrypt_existing_private_fragments(
    pool: &sqlx::PgPool,
    cipher: &FieldCipher,
) -> anyhow::Result<u64> {
    let mut rows = sqlx::query_as::<_, Fragment>(
        "SELECT * FROM fragments
         WHERE is_private = TRUE
           AND deleted_at IS NULL
           AND content NOT LIKE 'enc:v1:%'",
    )
    .fetch_all(pool)
    .await?;
    let mut changed = 0u64;
    for mut f in rows.drain(..) {
        encrypt_fragment(cipher, &mut f);
        sqlx::query(
            "UPDATE fragments SET content = $2, raw_text = $3, summary = $4, meta = $5
             WHERE id = $1 AND is_private = TRUE",
        )
        .bind(f.id)
        .bind(&f.content)
        .bind(&f.raw_text)
        .bind(&f.summary)
        .bind(&f.meta)
        .execute(pool)
        .await?;
        changed += 1;
    }
    Ok(changed)
}


#[cfg(test)]
mod tests {
    use super::*;

    fn test_cipher() -> FieldCipher {
        let mut cfg = crate::config::test_config();
        cfg.jwt_secret = "unit-test-secret".into();
        FieldCipher::from_config(&cfg)
    }

    #[test]
    fn bytes_roundtrip_and_tamper_detection() {
        let cipher = test_cipher();
        let plain = b"hello private attachment bytes";
        let enc = cipher.encrypt_bytes(plain).expect("encrypt");
        assert!(is_encrypted_bytes(&enc));
        assert_ne!(enc, plain);
        assert_eq!(cipher.decrypt_bytes(&enc).as_deref(), Some(&plain[..]));

        let mut tampered = enc.clone();
        let last = tampered.len() - 1;
        tampered[last] ^= 0x01;
        assert!(cipher.decrypt_bytes(&tampered).is_none());
    }

    #[test]
    fn plaintext_bytes_are_passed_through() {
        let cipher = test_cipher();
        let plain = b"old unencrypted object";
        assert!(cipher.decrypt_bytes(plain).is_none());
        assert!(!is_encrypted_bytes(plain));
    }
}
