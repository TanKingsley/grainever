//! 临时音频托管：阿里云 Fun-ASR 异步接口只接受公网可访问的音频 URL，
//! 这里把待转写音频暂存在内存里，通过带随机 token 的短时公开地址提供给服务商拉取。
//! token 仅 15 分钟有效，地址不可枚举；请求日志会隐藏 token。

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

struct TempAudio {
    bytes: Vec<u8>,
    mime: String,
    expires: Instant,
}

const TTL_SECONDS: u64 = 15 * 60;

static STORE: LazyLock<Mutex<HashMap<String, TempAudio>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

/// 暂存音频并返回随机 token
pub fn publish(bytes: Vec<u8>, mime: &str) -> String {
    let token = uuid::Uuid::new_v4().simple().to_string();
    let now = Instant::now();
    let mut map = STORE.lock().unwrap_or_else(|e| e.into_inner());
    map.retain(|_, v| v.expires > now);
    map.insert(
        token.clone(),
        TempAudio {
            bytes,
            mime: mime.split(';').next().unwrap_or(mime).trim().to_string(),
            expires: now + Duration::from_secs(TTL_SECONDS),
        },
    );
    token
}

/// 按 token 读取音频（有效期内可重复读取，过期返回 None）
pub fn get(token: &str) -> Option<(Vec<u8>, String)> {
    if token.is_empty() || token.len() > 64 {
        return None;
    }
    let now = Instant::now();
    let mut map = STORE.lock().unwrap_or_else(|e| e.into_inner());
    match map.get(token) {
        Some(item) if item.expires > now => Some((item.bytes.clone(), item.mime.clone())),
        Some(_) => {
            map.remove(token);
            None
        }
        None => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn publish_and_get_roundtrip() {
        let token = publish(b"hello".to_vec(), "audio/wav");
        let (bytes, mime) = get(&token).expect("temp audio");
        assert_eq!(bytes, b"hello");
        assert_eq!(mime, "audio/wav");
        assert!(get("not-exist").is_none());
    }
}
