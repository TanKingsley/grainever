use aws_credential_types::Credentials;
use aws_sdk_s3::config::{BehaviorVersion, Region};
use aws_sdk_s3::primitives::ByteStream;
use aws_sdk_s3::Client;

use crate::config::Config;
use crate::crypto::{is_encrypted_bytes, FieldCipher};

/// MinIO / S3 兼容对象存储封装：存音频、图片等原文件
/// 对象内容使用与私密字段相同的 AES-256-GCM 密钥加密存储，读取时透明解密
#[derive(Clone)]
pub struct Storage {
    client: Client,
    bucket: String,
    cipher: FieldCipher,
}

impl Storage {
    pub async fn new(cfg: &Config, cipher: FieldCipher) -> anyhow::Result<Self> {
        let creds = Credentials::new(
            cfg.s3_access_key.clone(),
            cfg.s3_secret_key.clone(),
            None,
            None,
            "grainever",
        );
        let s3_conf = aws_sdk_s3::Config::builder()
            .behavior_version(BehaviorVersion::latest())
            .region(Region::new("us-east-1"))
            .endpoint_url(cfg.s3_endpoint.clone())
            .credentials_provider(creds)
            .force_path_style(true)
            .build();
        let client = Client::from_conf(s3_conf);

        // 启动时确保 bucket 存在
        if client.head_bucket().bucket(&cfg.s3_bucket).send().await.is_err() {
            match client.create_bucket().bucket(&cfg.s3_bucket).send().await {
                Ok(_) => tracing::info!("已创建对象存储 bucket: {}", cfg.s3_bucket),
                Err(e) => tracing::warn!("创建 bucket 失败（稍后上传时会重试）: {e}"),
            }
        }

        Ok(Self {
            client,
            bucket: cfg.s3_bucket.clone(),
            cipher,
        })
    }

    async fn put_raw(&self, key: &str, bytes: Vec<u8>, content_type: &str) -> anyhow::Result<()> {
        self.client
            .put_object()
            .bucket(&self.bucket)
            .key(key)
            .content_type(content_type)
            .body(ByteStream::from(bytes))
            .send()
            .await
            .map_err(|e| anyhow::anyhow!("上传到对象存储失败: {e}"))?;
        Ok(())
    }

    async fn get_raw(&self, key: &str) -> anyhow::Result<(Vec<u8>, String)> {
        let out = self
            .client
            .get_object()
            .bucket(&self.bucket)
            .key(key)
            .send()
            .await
            .map_err(|e| anyhow::anyhow!("读取对象失败: {e}"))?;
        let content_type = out
            .content_type()
            .unwrap_or("application/octet-stream")
            .to_string();
        let data = out
            .body
            .collect()
            .await
            .map_err(|e| anyhow::anyhow!("读取对象内容失败: {e}"))?
            .into_bytes()
            .to_vec();
        Ok((data, content_type))
    }

    pub async fn put(&self, key: &str, bytes: Vec<u8>, content_type: &str) -> anyhow::Result<()> {
        let stored = self
            .cipher
            .encrypt_bytes(&bytes)
            .ok_or_else(|| anyhow::anyhow!("对象加密失败"))?;
        self.put_raw(key, stored, content_type).await
    }

    pub async fn get(&self, key: &str) -> anyhow::Result<(Vec<u8>, String)> {
        let (stored, content_type) = self.get_raw(key).await?;
        if is_encrypted_bytes(&stored) {
            let plain = self
                .cipher
                .decrypt_bytes(&stored)
                .ok_or_else(|| anyhow::anyhow!("对象解密失败（加密密钥可能已变更）"))?;
            Ok((plain, content_type))
        } else {
            Ok((stored, content_type))
        }
    }

    /// 启动时把历史未加密对象补加密（新上传对象已经直接加密）
    pub async fn encrypt_existing_objects(&self) -> anyhow::Result<u64> {
        let mut changed = 0u64;
        let mut continuation: Option<String> = None;
        loop {
            let mut req = self
                .client
                .list_objects_v2()
                .bucket(&self.bucket)
                .max_keys(200);
            if let Some(token) = &continuation {
                req = req.continuation_token(token);
            }
            let out = req
                .send()
                .await
                .map_err(|e| anyhow::anyhow!("列出对象存储失败: {e}"))?;
            for obj in out.contents() {
                let Some(key) = obj.key() else { continue };
                let (data, ct) = self.get_raw(key).await?;
                if is_encrypted_bytes(&data) {
                    continue;
                }
                let stored = self
                    .cipher
                    .encrypt_bytes(&data)
                    .ok_or_else(|| anyhow::anyhow!("对象加密失败: {key}"))?;
                self.put_raw(key, stored, &ct).await?;
                changed += 1;
            }
            if !out.is_truncated().unwrap_or(false) {
                break;
            }
            continuation = out.next_continuation_token().map(|s| s.to_string());
            if continuation.is_none() {
                break;
            }
        }
        Ok(changed)
    }
}
