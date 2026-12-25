use lettre::message::{header::ContentType, MultiPart, SinglePart};
use lettre::transport::smtp::authentication::Credentials;
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};

use crate::config::Config;

fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

/// 发送拾穗邀请邮件
pub async fn send_invite_email(
    config: &Config,
    to: &str,
    inviter_name: &str,
    invite_url: &str,
    expires_at: &str,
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
    let inviter = html_escape(inviter_name);
    let url = html_escape(invite_url);
    let expires = html_escape(expires_at);
    let text = format!(
        "{inviter_name} 邀请你加入拾穗 GrainEver。\n\n打开下面的链接设置密码并完成注册：\n{invite_url}\n\n邀请链接有效期至 {expires_at}，仅可使用一次。\n如果这不是给你的邀请，请忽略这封邮件。"
    );
    let html = format!(
        "<!doctype html><html><body style=\"margin:0;background:#F3F4F0;padding:28px;font-family:-apple-system,'PingFang SC',sans-serif;\">\n<div style=\"max-width:520px;margin:0 auto;background:#FBF8F1;border:1px solid #E3E6DF;border-radius:14px;padding:28px;\">\n<div style=\"font-size:12px;color:#5C6B63;letter-spacing:1px;\">拾穗 · GrainEver</div>\n<h2 style=\"margin:10px 0 14px;font-size:20px;color:#26332D;\">{inviter} 邀请你加入拾穗</h2>\n<p style=\"font-size:13px;line-height:1.75;color:#5C6B63;margin:0 0 18px;\">拾穗是一个个人碎片沉淀与回顾工具，把随手记下的文字、语音、图片和链接交给 AI 整理，并在需要时再次看见。</p>\n<a href=\"{url}\" style=\"display:inline-block;background:#33604F;color:#fffdf9;text-decoration:none;padding:11px 20px;border-radius:9px;font-size:14px;font-weight:600;\">接受邀请并创建账号</a>\n<p style=\"font-size:12px;line-height:1.7;color:#88908A;margin:18px 0 0;word-break:break-all;\">{url}</p>\n<p style=\"font-size:12px;line-height:1.7;color:#88908A;margin:10px 0 0;\">有效期至 {expires}，只能使用一次。如果这不是给你的邀请，请忽略这封邮件。</p>\n</div>\n</body></html>"
    );
    let email = Message::builder()
        .from(from)
        .to(to_addr)
        .subject("拾穗 · 邀请你加入 GrainEver")
        .multipart(
            MultiPart::alternative()
                .singlepart(SinglePart::builder().header(ContentType::TEXT_PLAIN).body(text))
                .singlepart(SinglePart::builder().header(ContentType::TEXT_HTML).body(html)),
        )
        .map_err(|e| format!("构造邀请邮件失败: {e}"))?;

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
        .map_err(|e| format!("发送邀请邮件失败: {e}"))?;
    Ok(())
}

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
