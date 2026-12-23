use chrono::{DateTime, Datelike, Duration, Local, NaiveDate, NaiveDateTime, NaiveTime, TimeZone, Utc};

fn cn_digit(c: char) -> Option<u32> {
    match c {
        '零' | '〇' => Some(0),
        '一' => Some(1),
        '二' | '两' => Some(2),
        '三' => Some(3),
        '四' => Some(4),
        '五' => Some(5),
        '六' => Some(6),
        '七' => Some(7),
        '八' => Some(8),
        '九' => Some(9),
        _ => None,
    }
}

/// 解析 1-59 的中文/阿拉伯数字（支持 十 / 十二 / 二十三 / 30）
fn parse_number(chars: &[char]) -> Option<u32> {
    if chars.is_empty() {
        return None;
    }
    if chars.iter().all(|c| c.is_ascii_digit()) {
        let s: String = chars.iter().collect();
        return s.parse::<u32>().ok();
    }
    let ten = chars.iter().position(|c| *c == '十');
    if let Some(pos) = ten {
        if chars[pos + 1..].iter().any(|c| *c == '十') {
            return None;
        }
        let left = if pos == 0 {
            1
        } else if pos == 1 {
            cn_digit(chars[0])?
        } else {
            return None;
        };
        let right = if pos + 1 == chars.len() {
            0
        } else if pos + 2 == chars.len() {
            cn_digit(chars[pos + 1])?
        } else {
            return None;
        };
        return Some(left * 10 + right);
    }
    if chars.len() == 1 {
        return cn_digit(chars[0]);
    }
    None
}

fn period_before(chars: &[char], pos: usize) -> Option<&'static str> {
    let keywords = ["凌晨", "早上", "早晨", "上午", "中午", "下午", "傍晚", "晚上", "今晚", "明晚"];
    let mut end = pos;
    while end > 0 && chars[end - 1].is_whitespace() {
        end -= 1;
    }
    for kw in keywords {
        let k: Vec<char> = kw.chars().collect();
        if end >= k.len() && chars[end - k.len()..end] == k[..] {
            return Some(kw);
        }
    }
    None
}

fn adjust_hour(period: Option<&str>, h: u32) -> u32 {
    match period {
        Some("下午") | Some("傍晚") | Some("晚上") | Some("今晚") | Some("明晚") if h < 12 => h + 12,
        Some("中午") if h < 11 => h + 12,
        Some("上午") | Some("早上") | Some("早晨") if h == 12 => 0,
        _ => h,
    }
}

/// 从中文文本中解析时间（HH, MM）
pub fn parse_time(text: &str) -> Option<(u32, u32)> {
    let chars: Vec<char> = text.chars().collect();
    // 1) HH:MM 数字格式
    for i in 0..chars.len() {
        if chars[i] != ':' && chars[i] != '：' {
            continue;
        }
        let mut s = i;
        while s > 0 && chars[s - 1].is_ascii_digit() && i - s < 2 {
            s -= 1;
        }
        let mut e = i + 1;
        while e < chars.len() && chars[e].is_ascii_digit() && e - i < 3 {
            e += 1;
        }
        if s < i && e == i + 3 {
            let hs: String = chars[s..i].iter().collect();
            let ms: String = chars[i + 1..e].iter().collect();
            if let (Ok(h), Ok(m)) = (hs.parse::<u32>(), ms.parse::<u32>()) {
                if h < 24 && m < 60 {
                    let hh = adjust_hour(period_before(&chars, s), h);
                    if hh < 24 {
                        return Some((hh, m));
                    }
                }
            }
        }
    }
    // 2) X点 / X点半 / X点YY分
    for i in 0..chars.len() {
        if chars[i] != '点' {
            continue;
        }
        let mut s = i;
        while s > 0
            && (chars[s - 1].is_ascii_digit()
                || cn_digit(chars[s - 1]).is_some()
                || chars[s - 1] == '十')
            && i - s < 4
        {
            s -= 1;
        }
        if s == i {
            continue;
        }
        let Some(h) = parse_number(&chars[s..i]) else {
            continue;
        };
        let hh = adjust_hour(period_before(&chars, s), h);
        if hh >= 24 {
            continue;
        }
        let mut mm = 0u32;
        let mut j = i + 1;
        while j < chars.len() && chars[j].is_whitespace() {
            j += 1;
        }
        if j < chars.len() {
            if chars[j] == '半' {
                mm = 30;
            } else if chars[j] == '一' && j + 1 < chars.len() && chars[j + 1] == '刻' {
                mm = 15;
            } else if chars[j] == '三' && j + 1 < chars.len() && chars[j + 1] == '刻' {
                mm = 45;
            } else {
                let mut e = j;
                while e < chars.len()
                    && (chars[e].is_ascii_digit()
                        || cn_digit(chars[e]).is_some()
                        || chars[e] == '十')
                    && e - j < 3
                {
                    e += 1;
                }
                if e > j && e < chars.len() && chars[e] == '分' {
                    if let Some(m) = parse_number(&chars[j..e]) {
                        if m < 60 {
                            mm = m;
                        }
                    }
                }
            }
        }
        if mm < 60 {
            return Some((hh, mm));
        }
    }
    None
}

fn weekday_offset(c: char) -> Option<i64> {
    match c {
        '一' => Some(0),
        '二' => Some(1),
        '三' => Some(2),
        '四' => Some(3),
        '五' => Some(4),
        '六' => Some(5),
        '日' | '天' => Some(6),
        _ => None,
    }
}

/// 从文本中解析日期（按 base 计算相对日期）
pub fn parse_date(text: &str, base: NaiveDate) -> Option<NaiveDate> {
    // 明晚 / 今晚
    if text.contains("大后天") {
        return base.checked_add_signed(Duration::days(3));
    }
    if text.contains("后天") {
        return base.checked_add_signed(Duration::days(2));
    }
    if text.contains("明晚") || text.contains("明天") || text.contains("明日") {
        return base.checked_add_signed(Duration::days(1));
    }
    if text.contains("今晚") || text.contains("今天") || text.contains("今日") {
        return Some(base);
    }

    let chars: Vec<char> = text.chars().collect();
    // 下周X / 周X / 星期六 / 礼拜天
    for i in 0..chars.len() {
        let is_next = if i + 3 < chars.len()
            && chars[i] == '下'
            && (chars[i + 1] == '周' || chars[i + 1] == '星' || chars[i + 1] == '礼')
        {
            // 下周一 / 下星期一 / 下礼拜一
            let off_pos = if chars[i + 1] == '周' {
                i + 2
            } else if i + 3 < chars.len() && chars[i + 2] == '期' {
                i + 3
            } else {
                i + 3
            };
            if let Some(off) = chars.get(off_pos).and_then(|c| weekday_offset(*c)) {
                let cur = base.weekday().num_days_from_monday() as i64;
                let to_next_monday = 7 - cur;
                if let Some(d) = base.checked_add_signed(Duration::days(to_next_monday + off)) {
                    return Some(d);
                }
            }
            true
        } else {
            false
        };
        if is_next {
            continue;
        }
        let is_week_prefix = chars[i] == '周'
            || (chars[i] == '星' && i + 1 < chars.len() && chars[i + 1] == '期')
            || (chars[i] == '礼' && i + 1 < chars.len() && chars[i + 1] == '拜');
        if is_week_prefix {
            let off_pos = if chars[i] == '周' { i + 1 } else { i + 2 };
            if let Some(off) = chars.get(off_pos).and_then(|c| weekday_offset(*c)) {
                let cur = base.weekday().num_days_from_monday() as i64;
                let delta = (off - cur + 7) % 7;
                return base.checked_add_signed(Duration::days(delta));
            }
        }
    }

    // X月X日 / 号
    for i in 0..chars.len() {
        if chars[i] != '月' {
            continue;
        }
        let mut ms = i;
        while ms > 0 && chars[ms - 1].is_ascii_digit() && i - ms < 2 {
            ms -= 1;
        }
        if ms == i {
            continue;
        }
        let mut j = i + 1;
        let mut ds = j;
        while j < chars.len() && chars[j].is_ascii_digit() && j - ds < 2 {
            j += 1;
        }
        if j > ds && j < chars.len() && (chars[j] == '日' || chars[j] == '号') {
            let m: String = chars[ms..i].iter().collect();
            let d: String = chars[ds..j].iter().collect();
            if let (Ok(month), Ok(day)) = (m.parse::<u32>(), d.parse::<u32>()) {
                if (1..=12).contains(&month) && (1..=31).contains(&day) {
                    if let Some(mut date) = NaiveDate::from_ymd_opt(base.year(), month, day) {
                        if date < base {
                            if let Some(next_year) = NaiveDate::from_ymd_opt(base.year() + 1, month, day) {
                                date = next_year;
                            }
                        }
                        return Some(date);
                    }
                }
            }
        }
        let _ = &mut ds;
    }

    // 月底
    if text.contains("月底") {
        let (ny, nm) = if base.month() == 12 {
            (base.year() + 1, 1)
        } else {
            (base.year(), base.month() + 1)
        };
        if let Some(first_next) = NaiveDate::from_ymd_opt(ny, nm, 1) {
            return first_next.checked_sub_signed(Duration::days(1));
        }
    }
    None
}

/// 根据碎片正文与 due_label 推导结构化到期时间（按碎片创建时刻所在本地时区）
pub fn derive_due_at(
    content: &str,
    due_label: Option<&str>,
    created_at: DateTime<Utc>,
) -> Option<DateTime<Utc>> {
    let local_created = created_at.with_timezone(&Local);
    let base_date = local_created.date_naive();
    let mut text = String::new();
    if let Some(label) = due_label {
        text.push_str(label.trim());
        text.push(' ');
    }
    text.push_str(content);
    let date = parse_date(&text, base_date);
    let time = parse_time(&text);
    if date.is_none() && time.is_none() {
        return None;
    }
    let date = date.unwrap_or(base_date);
    let time = time
        .and_then(|(h, m)| NaiveTime::from_hms_opt(h, m, 0))
        .unwrap_or_else(|| NaiveTime::from_hms_opt(9, 0, 0).unwrap());
    let naive = NaiveDateTime::new(date, time);
    Local
        .from_local_datetime(&naive)
        .earliest()
        .map(|dt| dt.with_timezone(&Utc))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Timelike;

    fn utc_from_local(y: i32, m: u32, d: u32, h: u32, min: u32) -> DateTime<Utc> {
        Local
            .with_ymd_and_hms(y, m, d, h, min, 0)
            .single()
            .unwrap()
            .with_timezone(&Utc)
    }

    #[test]
    fn parses_afternoon_chinese_time() {
        assert_eq!(parse_time("下午五点部门周会"), Some((17, 0)));
        assert_eq!(parse_time("明天上午九点半记得打卡"), Some((9, 30)));
        assert_eq!(parse_time("17:00 开会"), Some((17, 0)));
        assert_eq!(parse_time("下午3点15分"), Some((15, 15)));
        assert_eq!(parse_time("今晚8点"), Some((20, 0)));
    }

    #[test]
    fn derives_due_at_from_content_and_label() {
        let created = utc_from_local(2026, 12, 23, 13, 0);
        let due = derive_due_at("下午五点部门周会", Some("今天"), created).unwrap();
        let local = due.with_timezone(&Local);
        assert_eq!((local.month(), local.day(), local.hour(), local.minute()), (12, 23, 17, 0));

        let created2 = utc_from_local(2026, 12, 21, 20, 41);
        let due2 = derive_due_at("明天上午九点半记得打卡", Some("明天"), created2).unwrap();
        let local2 = due2.with_timezone(&Local);
        assert_eq!(
            (local2.month(), local2.day(), local2.hour(), local2.minute()),
            (12, 22, 9, 30)
        );
    }

    #[test]
    fn weekday_and_no_time_defaults_to_morning() {
        // 2026-12-21 是周一
        let created = utc_from_local(2026, 12, 21, 10, 0);
        let due = derive_due_at("周五前把方案发出去", Some("周五"), created).unwrap();
        let local = due.with_timezone(&Local);
        assert_eq!((local.month(), local.day(), local.hour()), (12, 25, 9));
    }

    #[test]
    fn no_date_or_time_returns_none() {
        let created = utc_from_local(2026, 12, 23, 10, 0);
        assert!(derive_due_at("整理桌面", None, created).is_none());
    }
}
