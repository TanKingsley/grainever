use lettre::message::{header::ContentType, MultiPart, SinglePart};
use lettre::transport::smtp::authentication::Credentials;
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};

use crate::config::Config;

/// 发送登录/注册邮箱验证码
pub async fn send_otp_code(
    config: &Config,
    to: &str,
    code: &str,
    purpose: &str,
) -> Result<(), String> {
    if !config.email_otp_ready() {
        return Err("服务端未配置 SMTP 邮件发送".into());
    }
    let from = config
        .smtp_from
        .parse()
        .map_err(|e| format!("SMTP_FROM 地址无效: {e}"))?;
    let to_addr = to
        .parse()
        .map_err(|e| format!("收件人邮箱地址无效: {e}"))?;
    let is_reset = purpose == "reset";
    let action_text = if is_reset { "重置密码" } else { "登录" };
    let text = format!(
        "你的拾穗{action_text}验证码是：{code}\n\n验证码 10 分钟内有效，请勿转发给他人。\n如果这不是你本人操作，请忽略这封邮件。"
    );
    let html = format!(
        "<!doctype html><html><body style=\"margin:0;background:#F3F4F0;padding:28px;font-family:-apple-system,'PingFang SC',sans-serif;\">\n<div style=\"max-width:480px;margin:0 auto;background:#FBF8F1;border:1px solid #E3E6DF;border-radius:14px;padding:28px;\">\n<div style=\"font-size:12px;color:#5C6B63;letter-spacing:1px;\">拾穗 · GrainEver</div>\n<h2 style=\"margin:10px 0 16px;font-size:19px;color:#26332D;\">你的{action_text}验证码</h2>\n<div style=\"font-size:34px;font-weight:700;letter-spacing:8px;color:#33604F;font-family:ui-monospace,Menlo,monospace;padding:14px 0;\">{code}</div>\n<p style=\"font-size:13px;line-height:1.7;color:#5C6B63;margin:0;\">验证码 10 分钟内有效，请勿转发给他人。<br/>如果这不是你本人操作，请忽略这封邮件。</p>\n</div>\n</body></html>"
    );
    let email = Message::builder()
        .from(from)
        .to(to_addr)
        .subject(if is_reset { "拾穗 · 重置密码验证码" } else { "拾穗 · 验证码" })
        .multipart(
            MultiPart::alternative()
                .singlepart(SinglePart::builder().header(ContentType::TEXT_PLAIN).body(text))
                .singlepart(SinglePart::builder().header(ContentType::TEXT_HTML).body(html)),
        )
        .map_err(|e| format!("构造验证码邮件失败: {e}"))?;

    let mut builder = if config.smtp_port == 465 {
        AsyncSmtpTransport::<Tokio1Executor>::relay(&config.smtp_host)
            .map_err(|e| format!("SMTP 连接失败: {e}"))?
    } else {
        AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(&config.smtp_host)
            .map_err(|e| format!("SMTP 连接失败: {e}"))?
    }
    .port(config.smtp_port);
    if !config.smtp_user.is_empty() {
        builder = builder.credentials(Credentials::new(
            config.smtp_user.clone(),
            config.smtp_pass.clone(),
        ));
    }
    let mailer = builder.build();
    mailer
        .send(email)
        .await
        .map_err(|e| format!("发送验证码邮件失败: {e}"))?;
    Ok(())
}
