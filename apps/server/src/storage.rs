use aws_credential_types::Credentials;
use aws_sdk_s3::config::{BehaviorVersion, Region};
use aws_sdk_s3::primitives::ByteStream;
use aws_sdk_s3::Client;

use crate::config::Config;

/// MinIO / S3 兼容对象存储封装：存音频、图片等原文件
#[derive(Clone)]
pub struct Storage {
    client: Client,
    bucket: String,
}

impl Storage {
    pub async fn new(cfg: &Config) -> anyhow::Result<Self> {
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
        })
    }

    pub async fn put(&self, key: &str, bytes: Vec<u8>, content_type: &str) -> anyhow::Result<()> {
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

    pub async fn get(&self, key: &str) -> anyhow::Result<(Vec<u8>, String)> {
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
}
