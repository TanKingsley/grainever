use axum::extract::{DefaultBodyLimit, Multipart, Path, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::auth::CurrentUser;
use crate::error::{AppError, AppResult};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/uploads", post(upload_file))
        .route("/api/v1/files/{*key}", axum::routing::get(get_file))
        .route("/api/v1/links/fetch", post(fetch_link))
        .route("/api/v1/ocr", post(ocr_image))
        .route("/api/v1/transcribe", post(transcribe_audio))
        .layer(DefaultBodyLimit::max(30 * 1024 * 1024))
}

#[derive(Serialize)]
struct UploadResp {
    key: String,
    url: String,
}

async fn upload_file(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    mut multipart: Multipart,
) -> AppResult<Json<UploadResp>> {
    let storage = state
        .storage
        .as_ref()
        .ok_or_else(|| AppError::BadRequest("对象存储未连接，请确认 MinIO 已启动".into()))?;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(format!("解析上传表单失败: {e}")))?
    {
        let name = field.name().unwrap_or_default().to_string();
        if name != "file" {
            continue;
        }
        let file_name = field.file_name().unwrap_or("file").to_string();
        let field_ct = field.content_type().map(|s| s.to_string());
        let bytes = field
            .bytes()
            .await
            .map_err(|e| AppError::BadRequest(format!("读取上传内容失败: {e}")))?;
        if bytes.is_empty() {
            return Err(AppError::BadRequest("上传内容为空".into()));
        }
        if bytes.len() > 25 * 1024 * 1024 {
            return Err(AppError::BadRequest("文件超过 25MB 限制".into()));
        }

        let ext = file_name
            .rsplit_once('.')
            .map(|(_, e)| e.to_lowercase())
            .filter(|e| e.len() <= 5 && e.chars().all(|c| c.is_ascii_alphanumeric()))
            .unwrap_or_else(|| "bin".into());
        let ct = field_ct.unwrap_or_else(|| guess_content_type(&ext).to_string());
        let key = format!("{}/uploads/{}.{}", user_id, Uuid::new_v4(), ext);

        storage
            .put(&key, bytes.to_vec(), &ct)
            .await
            .map_err(AppError::Internal)?;

        return Ok(Json(UploadResp {
            url: format!("/api/v1/files/{key}"),
            key,
        }));
    }
    Err(AppError::BadRequest("缺少 file 字段".into()))
}

async fn get_file(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Path(key): Path<String>,
) -> AppResult<Response> {
    // 文件 key 格式为 {user_id}/uploads/...，只允许访问自己上传的文件
    let prefix = format!("{user_id}/");
    if !key.starts_with(&prefix) || key.contains("..") {
        return Err(AppError::Forbidden("无权访问该文件".into()));
    }
    let storage = state
        .storage
        .as_ref()
        .ok_or_else(|| AppError::BadRequest("对象存储未连接".into()))?;
    let (bytes, ct) = storage.get(&key).await.map_err(AppError::Internal)?;
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        ct.parse().unwrap_or_else(|_| "application/octet-stream".parse().unwrap()),
    );
    headers.insert(header::CACHE_CONTROL, "private, max-age=86400".parse().unwrap());
    Ok((StatusCode::OK, headers, bytes).into_response())
}

fn guess_content_type(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "m4a" => "audio/mp4",
        "mp4" => "audio/mp4",
        "webm" => "audio/webm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

#[derive(Deserialize)]
struct FetchLinkReq {
    url: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct LinkInfo {
    pub url: String,
    pub title: String,
    pub domain: String,
    /// AI 总结后的网页要点；未配置对话模型或总结失败时为 meta 描述 / 正文摘录
    pub summary: String,
    /// 正文摘录（前 ~300 字）
    pub excerpt: String,
    /// 是否由 AI 总结
    pub ai_summarized: bool,
    /// 是否走了无头浏览器渲染（JS 页面兜底）
    pub rendered: bool,
    /// 正文纯文本长度
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body_chars: Option<usize>,
}

fn find_chrome() -> Option<String> {
    let mut candidates: Vec<String> = Vec::new();
    if let Ok(p) = std::env::var("CHROME_BIN") {
        if !p.trim().is_empty() {
            candidates.push(p);
        }
    }
    for p in [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
        "/usr/bin/google-chrome",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
    ] {
        candidates.push(p.to_string());
    }
    candidates.into_iter().find(|p| std::path::Path::new(p).exists())
}

async fn render_with_chrome(url: &str) -> Result<String, String> {
    let bin = find_chrome()
        .ok_or_else(|| "未找到可用的 Chrome / Chromium（可用环境变量 CHROME_BIN 指定路径）".to_string())?;
    let mut cmd = tokio::process::Command::new(bin);
    cmd.args([
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--hide-scrollbars",
        "--mute-audio",
        "--no-first-run",
        "--disable-extensions",
        "--virtual-time-budget=8000",
        "--user-agent=Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
        "--dump-dom",
        url,
    ])
    .stdin(std::process::Stdio::null())
    .stderr(std::process::Stdio::null());
    let out = tokio::time::timeout(std::time::Duration::from_secs(25), cmd.output())
        .await
        .map_err(|_| "无头浏览器渲染超时".to_string())?
        .map_err(|e| format!("启动无头浏览器失败: {e}"))?;
    if !out.status.success() {
        return Err(format!("无头浏览器退出码 {:?}", out.status.code()));
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

fn looks_like_html(s: &str) -> bool {
    let head: String = s.chars().take(2048).collect::<String>().to_lowercase();
    head.contains("<html") || head.contains("<!doctype html") || head.contains("<body")
}

async fn fetch_link(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Json(req): Json<FetchLinkReq>,
) -> AppResult<Json<LinkInfo>> {
    let info = fetch_and_summarize(&state, user_id, &req.url).await?;
    Ok(Json(info))
}

/// 抓取网页正文并交给对话模型总结（同步接口与异步加工任务共用）
pub async fn fetch_and_summarize(
    state: &AppState,
    user_id: uuid::Uuid,
    raw_url: &str,
) -> AppResult<LinkInfo> {
    let url = raw_url.trim().to_string();
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err(AppError::BadRequest("链接需要以 http:// 或 https:// 开头".into()));
    }
    let domain = url
        .split("://")
        .nth(1)
        .unwrap_or(&url)
        .split('/')
        .next()
        .unwrap_or("")
        .to_string();

    let http = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .user_agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Grainever/0.1 Safari/537.36")
        .build()
        .map_err(|e| AppError::Internal(e.into()))?;

    // 1. 先用普通 HTTP 请求抓页面；失败时尝试无头浏览器兜底
    let fetched: Result<String, String> = match http.get(&url).send().await {
        Ok(resp) => {
            let status = resp.status();
            if status.is_success() {
                Ok(resp.text().await.unwrap_or_default())
            } else {
                Err(format!("链接返回 {status}"))
            }
        }
        Err(e) => Err(format!("抓取链接失败: {e}")),
    };
    let (mut html, mut rendered) = match fetched {
        Ok(h) => (h, false),
        Err(e) => match render_with_chrome(&url).await {
            Ok(h) => {
                tracing::info!("链接 {url} 普通抓取失败（{e}），改用无头浏览器渲染成功");
                (h, true)
            }
            Err(ce) => {
                return Err(AppError::BadRequest(format!("{e}；无头浏览器兜底也失败：{ce}")));
            }
        },
    };

    let mut title = extract_title(&html).unwrap_or_else(|| domain.clone());
    let mut meta_desc = extract_description(&html).unwrap_or_default();
    let mut body_text = extract_main_text(&html);

    // 2. 正文太短（SPA / 懒加载 / JS 渲染页面）→ 用无头浏览器渲染后重新提取
    if !rendered && looks_like_html(&html) && body_text.chars().count() < 150 {
        match render_with_chrome(&url).await {
            Ok(rendered_html) => {
                let t2 = extract_title(&rendered_html).filter(|t| !t.is_empty());
                let d2 = extract_description(&rendered_html).unwrap_or_default();
                let b2 = extract_main_text(&rendered_html);
                if b2.chars().count() > body_text.chars().count() || !t2.is_none() || !d2.is_empty() {
                    rendered = true;
                    if let Some(t) = t2 {
                        title = t;
                    }
                    if !d2.is_empty() {
                        meta_desc = d2;
                    }
                    if b2.chars().count() > body_text.chars().count() {
                        body_text = b2;
                    }
                }
            }
            Err(e) => {
                tracing::warn!("无头浏览器渲染失败（{url}）：{e}");
            }
        }
    }

    let body_chars = body_text.chars().count();
    let excerpt: String = body_text.chars().take(300).collect();

    // 优先用对话模型总结正文；未配置或失败时退回 meta 描述 / 正文摘录
    let mut summary = if !meta_desc.is_empty() {
        meta_desc.clone()
    } else if !excerpt.is_empty() {
        excerpt.clone()
    } else {
        String::new()
    };
    let mut ai_summarized = false;
    let has_text = body_chars >= 40 || meta_desc.chars().count() >= 20;
    if has_text {
        let llm_arc = state.llm_for(user_id).await;
        if let Some(llm) = llm_arc.as_deref().filter(|l| l.has_chat()) {
            let source_text = if body_chars >= 200 {
                body_text.clone()
            } else {
                format!("{meta_desc}\n{excerpt}")
            };
            match llm.summarize_link(&title, &source_text).await {
                Ok(text) if !text.trim().is_empty() => {
                    summary = text.trim().to_string();
                    ai_summarized = true;
                }
                Ok(_) => {}
                Err(e) => tracing::warn!("链接内容总结失败，使用原文摘要: {e}"),
            }
        }
    }

    tracing::info!(
        "[采集] 链接解析 url={} 标题=「{}」 正文={}字 无头渲染={} AI总结={} 摘要={}字",
        url,
        title,
        body_chars,
        rendered,
        ai_summarized,
        summary.chars().count()
    );
    Ok(LinkInfo {
        url,
        title,
        domain,
        summary,
        excerpt,
        ai_summarized,
        rendered,
        body_chars: Some(body_chars),
    })
}

fn remove_block_ci(html: &str, open: &str, close: &str) -> String {
    let mut out = html.to_string();
    loop {
        let lower = out.to_lowercase();
        let Some(start) = lower.find(open) else { break };
        let Some(rel_end) = lower[start..].find(close) else {
            out.truncate(start);
            break;
        };
        let end = start + rel_end + close.len();
        out.replace_range(start..end, " ");
    }
    out
}

fn slice_between_ci(html: &str, open: &str, close: &str) -> Option<String> {
    let lower = html.to_lowercase();
    let start = lower.find(open)?;
    let body_start = lower[start..].find('>')? + start + 1;
    let close_pos = lower[body_start..].find(close)? + body_start;
    if close_pos <= body_start {
        return None;
    }
    Some(html[body_start..close_pos].to_string())
}

/// 提取网页正文纯文本：优先 article / main，其次整个 body；去掉脚本样式与标签
pub fn extract_main_text(html: &str) -> String {
    let mut h = html.to_string();
    for (open, close) in [
        ("<script", "</script>"),
        ("<style", "</style>"),
        ("<noscript", "</noscript>"),
        ("<svg", "</svg>"),
        ("<!--", "-->"),
    ] {
        h = remove_block_ci(&h, open, close);
    }
    let region = slice_between_ci(&h, "<article", "</article>")
        .or_else(|| slice_between_ci(&h, "<main", "</main>"))
        .unwrap_or(h);
    // 去掉标签，保留文本
    let mut text = String::with_capacity(region.len() / 2);
    let mut in_tag = false;
    for ch in region.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
                text.push(' ');
            }
            c if !in_tag => text.push(c),
            _ => {}
        }
    }
    let decoded = decode_entities(&text);
    let collapsed = decoded.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed.chars().take(20000).collect()
}

fn extract_title(html: &str) -> Option<String> {
    let lower = html.to_lowercase();
    let start = lower.find("<title")?;
    let open_end = lower[start..].find('>')? + start + 1;
    let end = lower[open_end..].find("</title>")? + open_end;
    let t = decode_entities(html[open_end..end].trim());
    if t.is_empty() {
        None
    } else {
        Some(t.chars().take(120).collect())
    }
}

fn extract_description(html: &str) -> Option<String> {
    // 找 meta[name=description] 或 meta[property=og:description] 的 content
    let lower = html.to_lowercase();
    for key in ["og:description", "name=\"description\"", "name='description'"] {
        if let Some(pos) = lower.find(key) {
            let tag_start = lower[..pos].rfind("<meta").unwrap_or(0);
            let tag_end = lower[pos..].find('>').map(|i| i + pos + 1).unwrap_or(html.len());
            let tag = &html[tag_start..tag_end.min(html.len())];
            if let Some(c) = extract_attr(tag, "content") {
                let t = decode_entities(c.trim());
                if !t.is_empty() {
                    return Some(t.chars().take(300).collect());
                }
            }
        }
    }
    None
}

fn extract_attr(tag: &str, attr: &str) -> Option<String> {
    let lower = tag.to_lowercase();
    let idx = lower.find(&format!("{attr}=\""))? + attr.len() + 2;
    let rest = &tag[idx..];
    let end = rest.find('"')?;
    Some(rest[..end].to_string())
}

fn decode_entities(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ")
}

#[derive(Deserialize)]
struct KeyReq {
    key: String,
}

#[derive(Serialize)]
struct TextResp {
    text: Option<String>,
    configured: bool,
}

/// 图片 / 白板理解：提取文字与要点
async fn ocr_image(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Json(req): Json<KeyReq>,
) -> AppResult<Json<TextResp>> {
    let storage = state
        .storage
        .as_ref()
        .ok_or_else(|| AppError::BadRequest("对象存储未连接".into()))?;
    let llm_arc = state.llm_for(user_id).await;
    let llm = match llm_arc.as_deref().filter(|l| l.has_vision()) {
        Some(l) => l,
        None => {
            return Ok(Json(TextResp {
                text: None,
                configured: false,
            }))
        }
    };
    let (bytes, ct) = storage.get(&req.key).await.map_err(AppError::Internal)?;
    let mime = ct.split(';').next().unwrap_or(&ct).to_string();
    match llm.describe_image(&bytes, &mime).await {
        Ok(text) => Ok(Json(TextResp {
            text: Some(text),
            configured: true,
        })),
        Err(e) => {
            tracing::warn!("图片理解失败: {e}");
            Ok(Json(TextResp {
                text: None,
                configured: true,
            }))
        }
    }
}

/// 语音转写
async fn transcribe_audio(
    State(state): State<AppState>,
    CurrentUser(user_id): CurrentUser,
    Json(req): Json<KeyReq>,
) -> AppResult<Json<TextResp>> {
    let storage = state
        .storage
        .as_ref()
        .ok_or_else(|| AppError::BadRequest("对象存储未连接".into()))?;
    let llm_arc = state.llm_for(user_id).await;
    let llm = match llm_arc.as_deref().filter(|l| l.has_asr()) {
        Some(l) => l,
        None => {
            return Ok(Json(TextResp {
                text: None,
                configured: false,
            }))
        }
    };
    let (bytes, ct) = storage.get(&req.key).await.map_err(AppError::Internal)?;
    let filename = req.key.rsplit('/').next().unwrap_or("audio.webm").to_string();
    match llm.transcribe(bytes, &filename, &ct).await {
        Ok(text) if !text.trim().is_empty() => Ok(Json(TextResp {
            text: Some(text),
            configured: true,
        })),
        Ok(_) => Ok(Json(TextResp {
            text: None,
            configured: true,
        })),
        Err(e) => {
            tracing::warn!("语音转写失败: {e}");
            Ok(Json(TextResp {
                text: None,
                configured: true,
            }))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_title_and_entities() {
        let html = "<html><head><title> Hello &amp; World </title></head><body></body></html>";
        assert_eq!(extract_title(html).as_deref(), Some("Hello & World"));
    }

    #[test]
    fn extracts_meta_description() {
        let html = r#"<html><head><meta name="description" content="一段摘要 &quot;引号&quot;"><title>T</title></head></html>"#;
        assert_eq!(extract_description(html).as_deref(), Some("一段摘要 \"引号\""));
    }

    #[test]
    fn missing_title_returns_none() {
        assert!(extract_title("<html><body>no title</body></html>").is_none());
        assert!(extract_description("<html><body>no meta</body></html>").is_none());
    }

    #[test]
    fn extracts_main_text_from_article_and_strips_scripts() {
        let html = r#"<html><head><title>T</title><style>.a{color:red}</style></head>
        <body><nav>导航</nav><article><h1>标题</h1><script>alert(1)</script><p>第一段正文 &amp; 内容。</p><p>第二段。</p></article><footer>页脚</footer></body></html>"#;
        let text = extract_main_text(html);
        assert!(text.contains("标题"));
        assert!(text.contains("第一段正文 & 内容。"));
        assert!(text.contains("第二段。"));
        assert!(!text.contains("alert"));
        assert!(!text.contains("color:red"));
        assert!(!text.contains("导航"));
    }

    #[test]
    fn falls_back_to_body_when_no_article() {
        let text = extract_main_text("<html><body><div>纯 div 里的正文</div></body></html>");
        assert!(text.contains("纯 div 里的正文"));
    }

    #[test]
    fn content_type_guessing() {
        assert_eq!(guess_content_type("png"), "image/png");
        assert_eq!(guess_content_type("m4a"), "audio/mp4");
        assert_eq!(guess_content_type("weird"), "application/octet-stream");
    }
}
