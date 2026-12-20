use crate::ai::Classification;
use crate::models::Category;

/// 规则版 AI 理解：未配置云 LLM 时的通用降级方案（不含任何业务示例词）。
fn contains_any(text: &str, keys: &[&str]) -> bool {
    keys.iter().any(|k| text.contains(k))
}

pub fn classify(text: &str, kind: &str) -> Classification {
    let t = text;

    // 时限识别
    let due_keys = [
        "周五前", "周五", "明天前", "明天", "后天", "下周一", "下周二", "下周三", "下周四",
        "下周五", "今天内", "今晚", "本周内", "月底前", "截止",
    ];
    let due_hit = due_keys.iter().find(|k| t.contains(**k)).map(|s| s.to_string());
    let has_action = contains_any(t, &["前", "记得", "要", "把", "整理", "发", "提交", "完成", "准备", "联系", "确认"]);

    let cat = if due_hit.is_some() && has_action {
        Category::Todo
    } else if contains_any(
        t,
        &["项目", "会议", "需求", "方案", "进度", "客户", "上线", "发布", "报价", "汇报", "计划", "推进", "对接", "评审", "排期"],
    ) {
        Category::Proj
    } else if kind == "link"
        || contains_any(t, &["学习", "文章", "教程", "原理", "实践", "笔记", "知识", "课程", "复盘"])
    {
        Category::Know
    } else {
        Category::Think
    };

    let topic = match cat {
        Category::Proj => "工作",
        Category::Know => "学习",
        Category::Todo => "待办",
        Category::Think => "随想",
    }
    .to_string();

    let pool = [
        "项目", "会议", "需求", "方案", "计划", "进度", "学习", "复盘", "想法", "灵感", "生活", "阅读",
    ];
    let tags: Vec<String> = pool
        .iter()
        .filter(|k| t.contains(**k))
        .take(3)
        .map(|s| s.to_string())
        .collect();
    // 没有匹配到具体标签时留空，不再打 #随想 这类无信息标签

    let due_label = due_hit.map(|d| d.replace('前', ""));
    let summary = make_summary(t);

    Classification {
        cat,
        topic,
        tags,
        due_label,
        summary,
        entities: vec![],
    }
}

/// 规则版摘要：压缩空白并截断到 60 字
fn make_summary(text: &str) -> String {
    let t = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if t.chars().count() <= 60 {
        t
    } else {
        t.chars().take(60).collect::<String>() + "…"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deadline_plus_action_is_todo() {
        let c = classify("明天前把方案发出去", "text");
        assert_eq!(c.cat, Category::Todo);
        assert_eq!(c.due_label.as_deref(), Some("明天"));
    }

    #[test]
    fn work_keywords_are_project() {
        let c = classify("下午和客户对接一下需求", "text");
        assert_eq!(c.cat, Category::Proj);
        assert_eq!(c.topic, "工作");
    }

    #[test]
    fn link_defaults_to_knowledge() {
        let c = classify("一篇普通的文章标题", "link");
        assert_eq!(c.cat, Category::Know);
        assert_eq!(c.topic, "学习");
    }

    #[test]
    fn fallback_is_think_and_generic_topic() {
        let c = classify("今天天气不错", "text");
        assert_eq!(c.cat, Category::Think);
        assert_eq!(c.topic, "随想");
        // 不再打 #随想 这类无信息标签
        assert!(c.tags.is_empty());
        assert_eq!(c.summary, "今天天气不错");
    }

    #[test]
    fn long_text_summary_is_truncated() {
        let text = "很长的内容".repeat(30);
        let c = classify(&text, "text");
        assert!(c.summary.chars().count() <= 61);
        assert!(c.summary.ends_with('…'));
    }

    #[test]
    fn no_demo_business_topics_left() {
        let c = classify("外呼试点报价", "text");
        assert_ne!(c.topic, "外呼项目");
        assert_ne!(c.topic, "ASR选型");
    }
}
